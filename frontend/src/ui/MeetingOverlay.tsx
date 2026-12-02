/**
 * Phase B of the portal transition + the meeting surface shell (PRD 10).
 *
 * Mounted by App the moment a portal-in begins. Sequence:
 *  1. The portal ring charges at your seat; after PORTAL_CHARGE_MS we signal
 *     `onBurstCovered` (the app shell feeds "b-ready" into the pure handoff
 *     machine, game/portalHandoff.ts).
 *  2. Phaser finishes Phase A (zoom + frame copy + scene sleep).
 *  3. When BOTH are done App flips `revealed`: a round window onto the
 *     meeting opens from the seat (a compositor-only scale) over the frozen
 *     frame, then drops all window styling once fully open.
 * Leaving is instant: App unmounts this on the Leave frame (no exit animation).
 *
 * Lazy-loaded (motion + LiveKit components stay out of the entry chunk).
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { AnimatePresence, motion } from "motion/react";
import {
  AlertTriangle,
  DoorOpen,
  Loader2,
  RotateCw,
  Hand,
  LayoutGrid,
  LogOut,
  MessageSquare,
  Smile,
  Star,
  UserSquare2,
  Users,
  X,
} from "lucide-react";
import "@livekit/components-styles";
import {
  SERVER_EVENTS,
  roomDisplayName,
  type ChatCooldownPayload,
  type MeetingChatMessage,
  type MeetingParticipant,
  type MeetingReaction,
  type MeetingSignalMessage,
  type MeetingSignalPayload,
} from "@metaverse/shared";
import { bus } from "../game/eventBus";
import { chatCooldownNotice } from "../game/chatCooldown";
import {
  emptyMeetingChat,
  appendMeetingChat,
  appendMeetingSystem,
  setMeetingChatOpen,
} from "../game/meetingChat";
import { peopleOrder, rosterChangeText, rosterChanges } from "../game/meetingRoster";
import {
  BURST_MS,
  EMPTY_SIGNALS,
  SIGNAL_ECHO_DEADLINE_MS,
  applySignal,
  expireBurst,
  handPosition,
  latestBurstById,
  nextSignalSupport,
  nextSpotlight,
  pruneSignals,
  signalProbeConclusive,
  speakingSummary,
  type SignalSupport,
} from "../game/meetingSignals";
import { adminPanelView } from "../game/roomAccess";
import { PORTAL_CHARGE_MS, PORTAL_OPEN_EASING, PORTAL_OPEN_MS, clampOrigin, portalWindow } from "../game/portalReveal";
import { sharedNet } from "../net/shared";
import { roomAdminStore } from "./roomAdminStore";
import { DoorSwitch, KnockRequestList } from "./KnockRequests";
import MeetingGrid from "./MeetingGrid";
import MeetingChatPanel from "./MeetingChatPanel";
import PixelAvatar from "./PixelAvatar";
import { CanvasSlot, PortalRing } from "./PortalStage";
import { blurredBackdrop } from "./portalBackdrop";
import { useReducedMotion } from "./reducedMotionBridge";
import ReactionIcon from "./ReactionIcon";
import { REACTIONS, REACTION_META } from "./reactionMeta";
import { useSpeakingIds } from "./useSpeakingIds";
import { roomVideo } from "../media/livekit";
import { meetingMediaBadge } from "../media/mediaStatus";

/** Which side panel tab is open (null = closed, grid takes the full width). */
type SidePanel = "chat" | "people" | null;

/**
 * When this player last sent a meeting signal, from any overlay. Module-level
 * on purpose: the server's per-player rate window survives a leave and a quick
 * re-entry, which mounts a fresh overlay (see signalProbeConclusive).
 */
let lastSignalSentAt: number | null = null;

/**
 * What a missing echo is reported as. Deliberately not "this server has no
 * hands or reactions": a reload resets lastSignalSentAt while the server's
 * rate window lives on, so even a "conclusive" probe may have been throttled.
 * Without a server ack the honest claim is only that the signal went
 * unconfirmed.
 */
const SIGNAL_UNCONFIRMED = "Couldn't confirm your hand or reaction reached the room";

/**
 * Session-remembered side-panel preference. Defaults to Chat open on wide
 * screens and closed on narrow ones (the grid needs the room on a phone).
 * Legacy "meeting-chat-open" = "0" (closed chat) is still honoured.
 */
const PANEL_KEY = "meeting-side-panel";
const LEGACY_CHAT_OPEN_KEY = "meeting-chat-open";
function readPanelPref(): SidePanel {
  try {
    const saved = sessionStorage.getItem(PANEL_KEY);
    if (saved === "chat" || saved === "people") return saved;
    if (saved === "none" || sessionStorage.getItem(LEGACY_CHAT_OPEN_KEY) === "0") return null;
  } catch {
    // Session storage unavailable (private mode): fall through to the default.
  }
  const narrow = typeof window.matchMedia === "function" && window.matchMedia("(max-width: 720px)").matches;
  return narrow ? null : "chat";
}
function writePanelPref(panel: SidePanel): void {
  try {
    sessionStorage.setItem(PANEL_KEY, panel ?? "none");
  } catch {
    // Session storage unavailable (private mode) — the state still tracks it.
  }
}

/** Grid (everyone equal) or Speaker (the talker gets the big tile). */
type LayoutMode = "grid" | "speaker";
const LAYOUT_KEY = "meeting-layout";
function readLayoutPref(): LayoutMode {
  try {
    return sessionStorage.getItem(LAYOUT_KEY) === "speaker" ? "speaker" : "grid";
  } catch {
    return "grid";
  }
}

/** Keyboard shortcuts are ignored while typing in a field. */
function isTypingTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  return target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(target.tagName);
}

function readSelfChar(): string | undefined {
  try {
    return localStorage.getItem("avatar") ?? undefined;
  } catch {
    return undefined;
  }
}

/** mm:ss elapsed clock for the top bar. */
function formatElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${s.toString().padStart(2, "0")}`;
}

export interface MeetingOverlayProps {
  /** The meeting's room (names the top bar; scopes the docked admin controls). */
  roomId?: string;
  /** Phase A's peak frame (a canvas copy), once captured. */
  backdrop: HTMLCanvasElement | null;
  revealed: boolean;
  participants: MeetingParticipant[];
  selfId: string;
  /** Self screen position at portal start — where the portal opens. */
  seat: { sx: number; sy: number } | null;
  onBurstCovered: () => void;
}

export default function MeetingOverlay({
  roomId,
  backdrop,
  revealed,
  participants,
  selfId,
  seat,
  onBurstCovered,
}: MeetingOverlayProps) {
  const selfChar = readSelfChar();
  const reduced = useReducedMotion();

  // Portal choreography (Phase B), after Phaser's zoom into the table:
  //  charge — the ring spins up at your seat over the frozen frame, sparks
  //           spiral in, the room dims around it (Phase B reports ready after
  //           PORTAL_CHARGE_MS);
  //  open   — on reveal a round window onto the meeting scales up from the
  //           ring's size until it covers the screen while the ring bursts.
  //           Only transform/opacity animate (compositor), nothing repaints
  //           per frame; once open the window styling (and its clip) is gone,
  //           so a resize/rotation can never cut off the controls.
  //  leave  — none here: App unmounts the overlay on the Leave frame.
  const [viewport] = useState(() => ({ w: window.innerWidth, h: window.innerHeight }));
  const seatPoint = seat ? { x: seat.sx, y: seat.sy } : { x: viewport.w / 2, y: viewport.h / 2 };
  const start = clampOrigin(seatPoint, viewport.w, viewport.h);
  const win = portalWindow(seatPoint, viewport.w, viewport.h);
  // Mounted already revealed (no portal-in to play): start fully open.
  const [openDone, setOpenDone] = useState(revealed);
  // Reduced motion: the portal is simply open the moment the grid reveals.
  const opened = openDone || (revealed && reduced);
  const portalView = useRef<HTMLDivElement | null>(null);
  // Blur + dim the frozen frame once, at 1/8 size (no per-frame CSS filter).
  const backdropBlur = useMemo(() => (backdrop ? blurredBackdrop(backdrop) : null), [backdrop]);

  // Charge, then hand Phase B to the shell (reduced motion: immediately).
  useEffect(() => {
    if (revealed) return;
    const id = window.setTimeout(onBurstCovered, reduced ? 0 : PORTAL_CHARGE_MS);
    return () => window.clearTimeout(id);
    // Runs once per mount: the charge is the portal-in, not a reaction to props.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Open on reveal: one WAAPI transform animation, started before first paint
  // so the window never flashes open. Without WAAPI (old engines, jsdom) it
  // simply lands open.
  useLayoutEffect(() => {
    if (!revealed || opened) return;
    const el = portalView.current;
    if (!el || typeof el.animate !== "function") {
      setOpenDone(true);
      return;
    }
    const anim = el.animate([{ transform: `scale(${win.fromScale})` }, { transform: "none" }], {
      duration: PORTAL_OPEN_MS,
      easing: PORTAL_OPEN_EASING,
      fill: "forwards",
    });
    anim.onfinish = () => setOpenDone(true);
    return () => {
      anim.onfinish = null;
      anim.cancel();
    };
  }, [revealed, opened, win.fromScale]);

  // Room admin state, shared with the in-world card (which steps aside while the
  // grid is up): the admin's door switch + approve/deny dock in here instead of
  // floating over the tiles.
  const admin = useSyncExternalStore(roomAdminStore.subscribe, roomAdminStore.getSnapshot);
  const adminView = adminPanelView(admin);
  const adminRoom = admin.roomId !== null && (roomId === undefined || admin.roomId === roomId) ? admin.roomId : null;
  const adminId = admin.admin?.id ?? null;
  const knocks = adminRoom ? adminView.requests : [];

  // Side panel (Chat / People). Chat's open/unread state is owned by the pure
  // meeting-chat reducer; "open" means the Chat tab is showing.
  const [panel, setPanelState] = useState<SidePanel>(readPanelPref);
  const [focusChat, setFocusChat] = useState(false);

  // In-meeting chat (PRD 10). Owned here because the overlay is mounted only for
  // the meeting's lifetime: the transcript starts empty and is discarded on
  // unmount, so it's ephemeral and a latecomer gets no backlog — no manual reset.
  // The server owns scoping (per-participant relay), so a line only arrives when
  // we're a participant; we mirror it on the bus for e2e/HUD observability.
  const [chat, setChat] = useState(() => emptyMeetingChat(panel === "chat"));
  useEffect(() => {
    const net = sharedNet();
    return net.on(SERVER_EVENTS.meetingChat, (message: MeetingChatMessage) => {
      bus.emit(SERVER_EVENTS.meetingChat, message);
      setChat((prev) => appendMeetingChat(prev, message, selfId));
    });
  }, [selfId]);

  const setPanel = (next: SidePanel) => {
    setPanelState(next);
    writePanelPref(next);
    setChat((prev) => setMeetingChatOpen(prev, next === "chat"));
    setFocusChat(next === "chat");
  };
  const togglePanel = (tab: Exclude<SidePanel, null>) => setPanel(panel === tab ? null : tab);

  // Anti-spam cooldown (PRD 25.11): a refused meeting-chat send surfaces a
  // transient notice in the panel (never a silent drop). Auto-clears so it does
  // not linger once the window has passed.
  const [cooldownNotice, setCooldownNotice] = useState<string | null>(null);
  useEffect(() => {
    const net = sharedNet();
    return net.on(SERVER_EVENTS.chatCooldown, (p: ChatCooldownPayload) => {
      if (p.scope !== "meeting") return;
      setCooldownNotice(chatCooldownNotice(p.retryAfterMs));
      // Make sure the notice is visible: reveal the Chat tab (without stealing focus).
      setPanelState("chat");
      setChat((prev) => setMeetingChatOpen(prev, true));
    });
  }, []);
  useEffect(() => {
    if (cooldownNotice === null) return;
    const id = window.setTimeout(() => setCooldownNotice(null), 4000);
    return () => window.clearTimeout(id);
  }, [cooldownNotice]);

  // Transient toast over the grid (joins/leaves, raised hands).
  const [toast, setToast] = useState<{ id: number; text: string } | null>(null);

  // Raised hands + reactions (relayed by the server, folded by the pure
  // meetingSignals module). Ephemeral like the chat: owned for the meeting's life.
  const [rawSignals, setSignals] = useState(EMPTY_SIGNALS);
  const [reactOpen, setReactOpen] = useState(false);
  // Does this server relay signals? An older backend drops them silently, so
  // the first send arms a deadline for our own echo (pure nextSignalSupport).
  // The rate limiter drops silently too: a probe sent soon after another send
  // (possibly from the previous overlay, before a re-entry) proves nothing.
  const [signalSupport, setSignalSupport] = useState<SignalSupport>("unknown");
  const probeConclusive = useRef(true);
  useEffect(() => {
    if (signalSupport !== "pending") return;
    const id = window.setTimeout(() => {
      if (!probeConclusive.current) {
        setSignalSupport((s) => nextSignalSupport(s, "inconclusive"));
        return;
      }
      setSignalSupport((s) => nextSignalSupport(s, "deadline"));
      setToast({ id: Date.now(), text: SIGNAL_UNCONFIRMED });
    }, SIGNAL_ECHO_DEADLINE_MS);
    return () => window.clearTimeout(id);
  }, [signalSupport]);
  useEffect(() => {
    const net = sharedNet();
    const timers = new Set<number>();
    const off = net.on(SERVER_EVENTS.meetingSignal, (msg: MeetingSignalMessage) => {
      bus.emit(SERVER_EVENTS.meetingSignal, msg);
      if (msg.id === selfId) setSignalSupport((s) => nextSignalSupport(s, "echo"));
      setSignals((prev) => applySignal(prev, msg));
      if (msg.signal.kind === "reaction") {
        // Expire after the float-up animation. Every burst lives BURST_MS and
        // they are appended in arrival order, so the due one is the oldest.
        const t = window.setTimeout(() => {
          timers.delete(t);
          setSignals((prev) => (prev.bursts[0] ? expireBurst(prev, prev.bursts[0].key) : prev));
        }, BURST_MS);
        timers.add(t);
      } else if (msg.signal.raised && msg.id !== selfId) {
        bus.emit("meeting-hand-raised", { id: msg.id, name: msg.name });
        setToast({ id: Date.now(), text: `${msg.name} raised a hand` });
      }
    });
    return () => {
      off();
      timers.forEach((t) => window.clearTimeout(t));
    };
  }, [selfId]);
  // Hands of people who already left are dropped at read time (pure; returns
  // the same state when nothing changed).
  const live = pruneSignals(rawSignals, participants.map((p) => p.id));
  const myHand = handPosition(live, selfId);
  const sendSignal = (signal: MeetingSignalPayload) => {
    const now = Date.now();
    // Only the send that opens a probe decides it; later sends while pending
    // are within its deadline and so never quieter than it.
    if (signalSupport !== "pending") probeConclusive.current = signalProbeConclusive(lastSignalSentAt, now);
    lastSignalSentAt = now;
    sharedNet().meetingSignal(signal);
    setSignalSupport((s) => nextSignalSupport(s, "sent"));
  };
  const toggleHand = () => sendSignal({ kind: "hand", raised: myHand === null });
  const sendReaction = (reaction: MeetingReaction) => {
    sendSignal({ kind: "reaction", reaction });
    setReactOpen(false);
  };

  // Media connection health of the meeting room (audio/video), from the transport.
  const mediaStatus = useSyncExternalStore(roomVideo.onStatusChanged, roomVideo.getStatus, () => "idle" as const);
  const mediaBadge = meetingMediaBadge(mediaStatus);
  const [retrying, setRetrying] = useState(false);
  const retryMedia = () => {
    setRetrying(true);
    // Routed through App's media queue (never straight to the transport) so a
    // retry cannot overtake a stand/leave and reconnect after the player left.
    bus.emit("meeting-media-retry", { done: () => setRetrying(false) });
  };

  // Who is talking (muted/blocked filtered out for this viewer).
  const speaking = useSpeakingIds();
  const nameOf = new Map(participants.map((p) => [p.id, p.id === selfId ? "You" : p.name]));
  const talkers = participants.filter((p) => speaking.has(p.id)).map((p) => nameOf.get(p.id) ?? p.name);
  const speakingLine = speakingSummary(talkers);

  // Layout: Grid, or Speaker view with a sticky spotlight on the active talker.
  const [layout, setLayoutState] = useState<LayoutMode>(readLayoutPref);
  const setLayout = (next: LayoutMode) => {
    setLayoutState(next);
    try {
      sessionStorage.setItem(LAYOUT_KEY, next);
    } catch {
      // Private mode: the state still tracks it for this meeting.
    }
  };
  // The spotlight is sticky, so it is derived from its previous value; storing
  // it during render (guarded) is React's sanctioned derived-state pattern.
  const [spot, setSpot] = useState<string | null>(null);
  const spotlight =
    layout === "speaker" ? nextSpotlight(spot, speaking, participants.map((p) => p.id), selfId) : null;
  if (layout === "speaker" && spotlight !== spot) setSpot(spotlight);

  // Meeting shortcuts (never while typing): H hand, R reactions, L layout,
  // C chat, P people, Escape closes the reaction tray.
  // Re-bound every render (no deps) so the handler always sees current state.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!revealed || e.ctrlKey || e.metaKey || e.altKey || isTypingTarget(e.target)) return;
      const k = e.key.toLowerCase();
      if (k === "h") toggleHand();
      else if (k === "r") setReactOpen((o) => !o);
      else if (k === "l") setLayout(layout === "grid" ? "speaker" : "grid");
      else if (k === "c") togglePanel("chat");
      else if (k === "p") togglePanel("people");
      else if (e.key === "Escape" && reactOpen) setReactOpen(false);
      else if (reactOpen && /^[1-5]$/.test(e.key)) {
        const r = REACTIONS[Number(e.key) - 1];
        if (r) sendReaction(r);
      } else return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  });

  // Join/leave feedback: a transient toast over the grid + a system line in the
  // chat transcript. Diffed against the roster we last rendered (pure helper).
  const lastRoster = useRef<readonly MeetingParticipant[] | null>(null);
  useEffect(() => {
    const prev = lastRoster.current;
    lastRoster.current = participants;
    if (prev === null || !revealed) return;
    const text = rosterChangeText(rosterChanges(prev, participants, selfId));
    if (!text) return;
    setChat((c) => appendMeetingSystem(c, text));
    setToast({ id: Date.now(), text });
  }, [participants, revealed, selfId]);
  useEffect(() => {
    if (!toast) return;
    const id = window.setTimeout(() => setToast(null), 3200);
    return () => window.clearTimeout(id);
  }, [toast]);

  // Elapsed timer: starts ticking when the grid reveals; mm:ss in the top bar.
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    if (!revealed) return;
    const start = Date.now();
    const id = window.setInterval(() => setElapsed(Date.now() - start), 1000);
    return () => window.clearInterval(id);
  }, [revealed]);

  const title = roomId ? roomDisplayName(roomId) : "Meeting room";
  const faces = participants.slice(0, 4);
  const extra = participants.length - faces.length;
  const people = peopleOrder(participants, selfId, adminId, live.hands.map((h) => h.id));
  const latestBursts = latestBurstById(live);
  const handMap = new Map(live.hands.map((h, i) => [h.id, i + 1]));

  return (
    <div className="meeting-overlay" data-testid="meeting-overlay" data-revealed={revealed} data-open={opened}>
      {/* The frozen room, SHARP, outside the portal: Phaser sleeps right after
          copying it, so this stands in for the zoomed room seamlessly while
          the portal charges and opens. Hidden by the window once open. */}
      {backdrop && !opened && <CanvasSlot className="portal-world" canvas={backdrop} />}
      {!opened && !reduced && (
        <div
          className="portal-vignette"
          style={{ "--px": `${start.x}px`, "--py": `${start.y}px` } as React.CSSProperties}
        />
      )}
      {revealed && (
        <div
          className={`meeting-portal-view${opened ? " is-open" : ""}`}
          ref={portalView}
          style={
            opened
              ? undefined
              : ({
                  left: win.left,
                  top: win.top,
                  width: win.size,
                  height: win.size,
                  transform: `scale(${win.fromScale})`,
                  "--pw-x": `${win.innerX}px`,
                  "--pw-y": `${win.innerY}px`,
                  "--pw-w": `${viewport.w}px`,
                  "--pw-h": `${viewport.h}px`,
                } as React.CSSProperties)
          }
        >
          <CanvasSlot className="meeting-backdrop" canvas={backdropBlur} />
        <motion.div
          className="meeting-stage"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          transition={{ duration: 0.2, ease: "easeOut" }}
        >
          {/* One pixel-paper bar: where you are + how long, who's here, the
              admin's door controls, panel toggles, Leave. Mic/cam/share live on
              the single global control bar (PRD 20) — no duplicates here. */}
          <motion.header
            className="meeting-topbar"
            initial={{ y: -28, opacity: 0 }}
            animate={{ y: 0, opacity: 1 }}
            transition={{ type: "spring", stiffness: 380, damping: 30, delay: 0.5 }}
          >
            <div className="meeting-where">
              <span className="meeting-where-icon" aria-hidden="true">
                <DoorOpen size={18} />
              </span>
              <span className="meeting-where-text">
                <span className="meeting-title" title={title}>
                  <span className="meeting-title-full">{title}</span>
                  <span className="meeting-title-short" aria-hidden="true">
                    {roomId ? `Room ${roomId}` : "Meeting"}
                  </span>
                </span>
                <span className={`meeting-sub${speakingLine ? " is-speaking" : ""}`}>
                  {speakingLine ? (
                    <span className="meeting-talk-bars" aria-hidden="true">
                      <i />
                      <i />
                      <i />
                    </span>
                  ) : (
                    <span className="meeting-live-dot" aria-hidden="true" />
                  )}
                  <span className="meeting-speaking-line" data-testid="meeting-speaking" aria-live="polite">
                    {speakingLine ?? "In meeting"}
                  </span>
                  <span className="meeting-sep" aria-hidden="true">·</span>
                  <span
                    className="meeting-timer"
                    data-testid="meeting-timer"
                    role="timer"
                    aria-label="Meeting elapsed time"
                  >
                    {formatElapsed(elapsed)}
                  </span>
                </span>
              </span>
            </div>

            <button
              type="button"
              className="meeting-faces"
              onClick={() => togglePanel("people")}
              aria-label={`${participants.length} in this meeting. Show people`}
              data-testid="meeting-count"
            >
              <span className="meeting-faces-stack" aria-hidden="true">
                {faces.map((p) => (
                  <span key={p.id} className={`meeting-face${speaking.has(p.id) ? " is-speaking" : ""}`}>
                    <PixelAvatar playerId={p.id} char={p.id === selfId ? selfChar : undefined} scale={1} />
                  </span>
                ))}
                {extra > 0 && <span className="meeting-face meeting-face-more">+{extra}</span>}
              </span>
              <span className="meeting-count-num">
                <Users size={14} aria-hidden="true" />
                <span>{participants.length}</span>
              </span>
            </button>

            <div className="meeting-actions">
              <button
                type="button"
                className={`meeting-tab-btn meeting-hand-btn${myHand !== null ? " raised" : ""}`}
                onClick={toggleHand}
                aria-pressed={myHand !== null}
                aria-label={myHand !== null ? "Lower hand" : "Raise hand"}
                title={
                  signalSupport === "unsupported"
                    ? SIGNAL_UNCONFIRMED
                    : myHand !== null
                      ? "Lower hand (H)"
                      : "Raise hand (H)"
                }
                data-signals={signalSupport}
                data-testid="meeting-hand-toggle"
              >
                <Hand size={18} aria-hidden="true" />
              </button>
              <div className="meeting-react">
                <button
                  type="button"
                  className={`meeting-tab-btn${reactOpen ? " active" : ""}`}
                  onClick={() => setReactOpen((o) => !o)}
                  aria-expanded={reactOpen}
                  aria-label="Send a reaction"
                  title={signalSupport === "unsupported" ? SIGNAL_UNCONFIRMED : "React (R)"}
                  data-testid="meeting-react-toggle"
                >
                  <Smile size={18} aria-hidden="true" />
                </button>
                {reactOpen && (
                  <div className="meeting-react-tray" role="menu" aria-label="Reactions">
                    {REACTIONS.map((r, i) => (
                      <button
                        key={r}
                        type="button"
                        role="menuitem"
                        className="meeting-react-btn"
                        onClick={() => sendReaction(r)}
                        aria-label={REACTION_META[r].label}
                        title={`${REACTION_META[r].label} (${i + 1})`}
                      >
                        <ReactionIcon reaction={r} size={22} />
                      </button>
                    ))}
                  </div>
                )}
              </div>
              <button
                type="button"
                className="meeting-tab-btn meeting-layout-btn"
                onClick={() => setLayout(layout === "grid" ? "speaker" : "grid")}
                aria-label={layout === "grid" ? "Switch to speaker view" : "Switch to grid view"}
                title={layout === "grid" ? "Speaker view (L)" : "Grid view (L)"}
                data-testid="meeting-layout-toggle"
              >
                {layout === "grid" ? <UserSquare2 size={18} aria-hidden="true" /> : <LayoutGrid size={18} aria-hidden="true" />}
              </button>
              <span className="meeting-actions-sep" aria-hidden="true" />
              {adminRoom && adminView.badge && (
                <span
                  className={`meeting-admin-chip${adminView.isAdmin ? " is-you" : ""}`}
                  title={adminView.isAdmin ? "You decide who can come in" : adminView.badge}
                >
                  <Star size={12} fill="currentColor" aria-hidden="true" />
                  <span className="meeting-admin-chip-text">
                    {adminView.isAdmin ? "Admin" : admin.admin?.name}
                  </span>
                </span>
              )}
              {adminRoom && adminView.showToggle && <DoorSwitch roomId={adminRoom} allowAll={adminView.allowAll} />}
              <span className="meeting-actions-sep" aria-hidden="true" />
              <button
                type="button"
                className={`meeting-tab-btn${panel === "people" ? " active" : ""}`}
                onClick={() => togglePanel("people")}
                aria-pressed={panel === "people"}
                aria-label={
                  knocks.length > 0
                    ? `People, ${knocks.length} waiting to join`
                    : live.hands.length > 0
                      ? `People, ${live.hands.length} hands raised`
                      : "People"
                }
                title="People (P)"
                data-testid="meeting-people-toggle"
              >
                <Users size={18} aria-hidden="true" />
                {knocks.length > 0 ? (
                  <span className="meeting-badge meeting-badge-alert">{knocks.length}</span>
                ) : (
                  live.hands.length > 0 && (
                    <span className="meeting-badge meeting-badge-hand">
                      <Hand size={10} aria-hidden="true" />
                      {live.hands.length}
                    </span>
                  )
                )}
              </button>
              <button
                type="button"
                className={`meeting-tab-btn${panel === "chat" ? " active" : ""}`}
                onClick={() => togglePanel("chat")}
                aria-pressed={panel === "chat"}
                aria-label={chat.unread > 0 ? `Chat, ${chat.unread} unread` : "Chat"}
                title="Chat (C)"
                data-testid="meeting-chat-toggle"
              >
                <MessageSquare size={18} aria-hidden="true" />
                {chat.unread > 0 && (
                  <span className="meeting-badge">{chat.unread > 99 ? "99+" : chat.unread}</span>
                )}
              </button>
              <button className="leave" onClick={() => bus.emit("do-stand")} title="Leave meeting">
                <LogOut size={16} aria-hidden="true" />
                <span className="leave-text">Leave</span>
              </button>
            </div>
          </motion.header>

          <div className="meeting-body" data-panel={panel ?? "none"}>
            <div className="meeting-grid-wrap">
              <MeetingGrid
                participants={participants}
                selfId={selfId}
                selfChar={selfChar}
                adminId={adminId}
                hands={handMap}
                bursts={latestBursts}
                speakerFocusId={spotlight}
              />
              {/* Meet-style reaction stream: who reacted, rising from the corner,
                  so a reaction reads even when its tile is off-screen. */}
              <div className="meeting-reaction-stream" aria-live="polite">
                {live.bursts.map((b) => (
                  <span key={b.key} className="meeting-reaction-chip">
                    <ReactionIcon reaction={b.reaction} size={18} />
                    <span>{b.id === selfId ? "You" : b.name}</span>
                  </span>
                ))}
              </div>
              {mediaBadge && (
                <div className={`meeting-media-banner tone-${mediaBadge.tone}`} role="status" data-testid="meeting-media-status">
                  {mediaBadge.tone === "error" ? (
                    <AlertTriangle size={15} aria-hidden="true" />
                  ) : (
                    <Loader2 size={15} className="spin" aria-hidden="true" />
                  )}
                  <span>{mediaBadge.text}</span>
                  {mediaBadge.retry && (
                    <button type="button" onClick={retryMedia} disabled={retrying}>
                      <RotateCw size={13} aria-hidden="true" /> {retrying ? "Retrying…" : "Retry"}
                    </button>
                  )}
                </div>
              )}
              {participants.length <= 1 && (
                <div className="meeting-solo" role="status">
                  <strong>You're the only one here</strong>
                  <span>Others join by taking a seat in this room. Stand up or press Leave to head back.</span>
                </div>
              )}
              <AnimatePresence>
                {toast && (
                  <motion.div
                    key={toast.id}
                    className="meeting-toast"
                    role="status"
                    initial={{ opacity: 0, y: -8 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -8 }}
                    transition={{ duration: 0.2 }}
                  >
                    {toast.text}
                  </motion.div>
                )}
              </AnimatePresence>
              {/* Admin: knockers surface as toasts over the grid until the
                  People panel (which lists them too) is open. */}
              {adminRoom && panel !== "people" && knocks.length > 0 && (
                <div className="meeting-knock-toasts" data-dialog-keep-live>
                  <KnockRequestList roomId={adminRoom} requests={knocks} variant="toast" />
                </div>
              )}
            </div>

            {panel !== null && (
              <motion.aside
                className="meeting-side"
                aria-label={panel === "chat" ? "Chat" : "People"}
                initial={{ x: 28, opacity: 0 }}
                animate={{ x: 0, opacity: 1 }}
                transition={{ type: "spring", stiffness: 360, damping: 32, delay: 0.56 }}
              >
                <header className="meeting-side-head">
                  <div className="meeting-side-tabs" role="tablist">
                    <button
                      type="button"
                      role="tab"
                      aria-selected={panel === "chat"}
                      className={panel === "chat" ? "active" : ""}
                      onClick={() => setPanel("chat")}
                    >
                      Chat
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={panel === "people"}
                      className={panel === "people" ? "active" : ""}
                      onClick={() => setPanel("people")}
                    >
                      People <span className="meeting-side-count">{participants.length}</span>
                      {knocks.length > 0 && <span className="meeting-badge meeting-badge-alert">{knocks.length}</span>}
                    </button>
                  </div>
                  <button
                    type="button"
                    className="meeting-side-close"
                    onClick={() => setPanel(null)}
                    aria-label="Close panel"
                    data-testid="meeting-chat-close"
                  >
                    <X size={16} aria-hidden="true" />
                  </button>
                </header>
                {panel === "chat" ? (
                  <MeetingChatPanel
                    lines={chat.lines}
                    onSend={(text) => sharedNet().meetingChat(text)}
                    notice={cooldownNotice}
                    autoFocus={focusChat}
                    selfChar={selfChar}
                  />
                ) : (
                  <section className="meeting-people" data-testid="meeting-people">
                    {adminRoom && adminView.isAdmin && (
                      <div className="meeting-people-section">
                        <h3>Door</h3>
                        <div className="meeting-people-door">
                          <DoorSwitch roomId={adminRoom} allowAll={adminView.allowAll} />
                          <p>
                            {adminView.allowAll
                              ? adminView.atCapacity
                                ? "Room is full. The door stays shut until a seat frees up."
                                : "Anyone can walk in without knocking."
                              : "Visitors knock and wait for you to let them in."}
                          </p>
                        </div>
                      </div>
                    )}
                    {adminRoom && knocks.length > 0 && (
                      <div className="meeting-people-section">
                        <h3>Waiting to join ({knocks.length})</h3>
                        <KnockRequestList roomId={adminRoom} requests={knocks} variant="row" />
                      </div>
                    )}
                    {live.hands.length > 0 && (
                      <div className="meeting-people-section">
                        <h3>Raised hands ({live.hands.length})</h3>
                        <ol className="meeting-hand-queue">
                          {live.hands.map((h) => (
                            <li key={h.id}>
                              <Hand size={12} aria-hidden="true" />
                              <span>{h.id === selfId ? "You" : h.name}</span>
                              {h.id === selfId && (
                                <button type="button" className="meeting-hand-lower" onClick={toggleHand}>
                                  Lower
                                </button>
                              )}
                            </li>
                          ))}
                        </ol>
                      </div>
                    )}
                    <div className="meeting-people-section">
                      <h3>In this meeting ({participants.length})</h3>
                      <ul className="meeting-people-list">
                        {people.map((p) => (
                          <li key={p.id} className="meeting-person">
                            <span className="meeting-person-face" aria-hidden="true">
                              <PixelAvatar playerId={p.id} char={p.id === selfId ? selfChar : undefined} scale={1} />
                            </span>
                            <span className="meeting-person-name">{p.name}</span>
                            {speaking.has(p.id) && (
                              <span className="meeting-talk-bars" aria-label="speaking">
                                <i />
                                <i />
                                <i />
                              </span>
                            )}
                            {handMap.has(p.id) && (
                              <span className="meeting-tag meeting-tag-hand" title="Hand raised">
                                <Hand size={10} aria-hidden="true" /> {handMap.get(p.id)}
                              </span>
                            )}
                            {p.id === selfId && <span className="meeting-tag">You</span>}
                            {p.id === adminId && (
                              <span className="meeting-tag meeting-tag-admin">
                                <Star size={10} fill="currentColor" aria-hidden="true" /> Admin
                              </span>
                            )}
                          </li>
                        ))}
                      </ul>
                      {!adminView.isAdmin && adminRoom && (
                        <p className="meeting-people-hint">
                          {admin.admin ? `${admin.admin.name} decides who can come in.` : "No admin right now."}
                        </p>
                      )}
                    </div>
                  </section>
                )}
              </motion.aside>
            )}
          </div>
          </motion.div>
        </div>
      )}
      {/* The ring charges at the seat, then bursts as the window opens. */}
      {!reduced && !opened && <PortalRing x={start.x} y={start.y} bursting={revealed} />}
    </div>
  );
}
