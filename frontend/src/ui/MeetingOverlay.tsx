/**
 * Phase B of the portal transition + the meeting surface shell (PRD 10).
 *
 * Mounted by App the moment a portal-in begins. Sequence:
 *  1. The warp-burst (motion) expands from the seat and covers the viewport;
 *     when its animation completes we signal `onBurstCovered` (the app shell
 *     feeds "b-ready" into the pure handoff machine, game/portalHandoff.ts).
 *  2. Phaser finishes Phase A (zoom + fade + frame snapshot + scene sleep).
 *  3. When BOTH are done App flips `revealed`: the grid cross-fades in over
 *     the frozen, blurred, darkened snapshot of the game world while the
 *     burst fades out — no gap, no double-flash.
 *
 * Lazy-loaded (motion + LiveKit components stay out of the entry chunk).
 */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  AnimatePresence,
  animate,
  motion,
  useMotionValue,
  usePresence,
  useTransform,
  type MotionValue,
} from "motion/react";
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
  speakingSummary,
  type SignalSupport,
} from "../game/meetingSignals";
import { adminPanelView } from "../game/roomAccess";
import {
  PORTAL_CHARGE_MS,
  PORTAL_CHARGE_RADIUS,
  PORTAL_CLOSE_MS,
  PORTAL_OPEN_EASE,
  PORTAL_OPEN_MS,
  clampOrigin,
  portalClipPath,
  portalCloseGeometry,
  portalCoverRadius,
  portalSparks,
} from "../game/portalReveal";
import { sharedNet } from "../net/shared";
import { roomAdminStore } from "./roomAdminStore";
import { DoorSwitch, KnockRequestList } from "./KnockRequests";
import MeetingGrid from "./MeetingGrid";
import MeetingChatPanel from "./MeetingChatPanel";
import PixelAvatar from "./PixelAvatar";
import { useReducedMotion } from "./reducedMotionBridge";
import ReactionIcon from "./ReactionIcon";
import { REACTIONS, REACTION_META } from "./reactionMeta";
import { useSpeakingIds } from "./useSpeakingIds";
import { roomVideo } from "../media/livekit";
import { meetingMediaBadge } from "../media/mediaStatus";

/** Which side panel tab is open (null = closed, grid takes the full width). */
type SidePanel = "chat" | "people" | null;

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

const SPARKS = portalSparks(18);

/**
 * The portal itself: the cyan → violet → magenta gradient ring (the original
 * portal look) with a counter-rotating inner ring and a glow; while it charges,
 * a swirling violet surface plus sparks spiralling in. Drawn at its charge size
 * and SCALED by the live radius with non-scaling strokes, so the ring stays
 * crisp while it sweeps across the screen riding the edge of the window that
 * opens onto the meeting.
 */
function PortalRing({
  x,
  y,
  radius,
  charging,
  fading,
}: {
  x: MotionValue<number>;
  y: MotionValue<number>;
  radius: MotionValue<number>;
  charging: boolean;
  fading: boolean;
}) {
  const scale = useTransform(radius, (r) => r / PORTAL_CHARGE_RADIUS);
  const size = PORTAL_CHARGE_RADIUS * 2;
  return (
    <motion.div
      className={`portal-ring-wrap${charging ? " charging" : ""}`}
      data-testid="portal-ring"
      style={{ x, y, scale, width: size, height: size, marginLeft: -size / 2, marginTop: -size / 2 }}
      initial={{ opacity: 0 }}
      animate={{ opacity: fading ? 0 : 1 }}
      transition={{ duration: fading ? 0.4 : 0.18 }}
      aria-hidden="true"
    >
      {charging && (
        <>
          <span className="portal-surface" />
          {SPARKS.map((sp, i) => (
            <span
              key={i}
              className="portal-spark"
              style={
                {
                  "--a": `${sp.angle}deg`,
                  "--d": `${sp.distance * PORTAL_CHARGE_RADIUS}px`,
                  width: sp.size,
                  height: sp.size,
                  animationDelay: `${sp.delay}ms`,
                } as React.CSSProperties
              }
            />
          ))}
        </>
      )}
      <svg className="portal-ring" viewBox="0 0 100 100" width={size} height={size}>
        <defs>
          <linearGradient id="portal-trace" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor="#38d0ff" />
            <stop offset="45%" stopColor="#7c5cff" />
            <stop offset="100%" stopColor="#f0b4ff" />
          </linearGradient>
        </defs>
        <circle
          cx="50"
          cy="50"
          r="48"
          fill="none"
          stroke="url(#portal-trace)"
          strokeWidth="12"
          opacity="0.3"
          vectorEffect="non-scaling-stroke"
        />
        <motion.g
          style={{ transformOrigin: "50px 50px" }}
          animate={{ rotate: 360 }}
          transition={{ duration: 1.1, ease: "linear", repeat: Infinity }}
        >
          <motion.circle
            cx="50"
            cy="50"
            r="48"
            fill="none"
            stroke="url(#portal-trace)"
            strokeWidth="4"
            strokeLinecap="round"
            vectorEffect="non-scaling-stroke"
            pathLength={1}
            strokeDasharray="0.62 0.38"
            initial={{ strokeDashoffset: 1, opacity: 0 }}
            animate={{ strokeDashoffset: 0, opacity: 1 }}
            transition={{ duration: 0.45, ease: "easeOut" }}
          />
        </motion.g>
        <motion.g
          style={{ transformOrigin: "50px 50px" }}
          animate={{ rotate: -360 }}
          transition={{ duration: 1.7, ease: "linear", repeat: Infinity }}
        >
          <circle
            cx="50"
            cy="50"
            r="41"
            fill="none"
            stroke="url(#portal-trace)"
            strokeWidth="2"
            vectorEffect="non-scaling-stroke"
            pathLength={1}
            strokeDasharray="0.16 0.09"
            opacity="0.85"
          />
        </motion.g>
      </svg>
    </motion.div>
  );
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
  backdrop: string | null;
  revealed: boolean;
  participants: MeetingParticipant[];
  selfId: string;
  /** Self screen position at portal start — where the portal opens. */
  seat: { sx: number; sy: number } | null;
  /** Every player's screen position at portal start: tiles fly in from there. */
  origins?: Readonly<Record<string, { sx: number; sy: number }>>;
  onBurstCovered: () => void;
}

export default function MeetingOverlay({
  roomId,
  backdrop,
  revealed,
  participants,
  selfId,
  seat,
  origins,
  onBurstCovered,
}: MeetingOverlayProps) {
  const selfChar = readSelfChar();
  const reduced = useReducedMotion();

  // Portal choreography (Phase B), after Phaser's zoom into the table:
  //  charge — the gradient ring spins up at your seat, sparks spiral in, the
  //           room dims around it (Phase B reports ready after PORTAL_CHARGE_MS);
  //  open   — on reveal a circular window onto the meeting grows from the seat
  //           until it covers the screen, the ring riding its edge, tiles flying
  //           out from where everyone sat;
  //  close  — on Leave the window shrinks back down into you (centre screen,
  //           where the waking camera puts you) and the room returns around it.
  // One radius + centre drive both the clip window and the ring.
  const [viewport] = useState(() => ({ w: window.innerWidth, h: window.innerHeight }));
  const start = clampOrigin(
    seat ? { x: seat.sx, y: seat.sy } : { x: viewport.w / 2, y: viewport.h / 2 },
    viewport.w,
    viewport.h,
  );
  const cover = portalCoverRadius(start, viewport.w, viewport.h);
  // Mounted already revealed (no portal-in to play): start fully open.
  const radius = useMotionValue(revealed ? cover : PORTAL_CHARGE_RADIUS);
  const ox = useMotionValue(start.x);
  const oy = useMotionValue(start.y);
  const [openDone, setOpenDone] = useState(revealed);
  // Reduced motion: the portal is simply open the moment the grid reveals.
  const opened = openDone || (revealed && reduced);
  const [isPresent, safeToRemove] = usePresence();
  const closing = !isPresent && opened && !reduced;
  const ringVisible = !opened || closing;
  // The window onto the meeting is a clip-path circle written straight to the
  // DOM from the motion values: an exiting motion subtree stops applying style
  // updates, which would freeze the close. Fully open, the clip is removed so a
  // resize/rotation can never cut off the controls.
  const fullyOpen = opened && isPresent;
  const portalView = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const apply = () => {
      const el = portalView.current;
      if (el) el.style.clipPath = portalClipPath({ radius: radius.get(), x: ox.get(), y: oy.get() }, fullyOpen);
    };
    apply();
    const offs = [radius.on("change", apply), ox.on("change", apply), oy.on("change", apply)];
    return () => offs.forEach((off) => off());
  }, [radius, ox, oy, revealed, fullyOpen]);

  // Charge, then hand Phase B to the shell (reduced motion: immediately).
  useEffect(() => {
    if (revealed) return;
    const id = window.setTimeout(onBurstCovered, reduced ? 0 : PORTAL_CHARGE_MS);
    return () => window.clearTimeout(id);
    // Runs once per mount: the charge is the portal-in, not a reaction to props.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Open on reveal.
  useEffect(() => {
    if (!revealed || openDone) return;
    if (reduced) {
      radius.set(cover);
      return;
    }
    const controls = animate(radius, cover, {
      duration: PORTAL_OPEN_MS / 1000,
      ease: PORTAL_OPEN_EASE,
      onComplete: () => setOpenDone(true),
    });
    return () => controls.stop();
  }, [revealed, openDone, reduced, radius, cover]);

  // Close on the way out (AnimatePresence keeps us mounted until safeToRemove).
  // Started exactly once: `safeToRemove` changes identity across renders, and
  // restarting the tween each render would stall it.
  const removeRef = useRef(safeToRemove);
  useEffect(() => {
    removeRef.current = safeToRemove;
  }, [safeToRemove]);
  const closeStarted = useRef(false);
  const canAnimateClose = !reduced && opened;
  useEffect(() => {
    if (isPresent || closeStarted.current) return;
    closeStarted.current = true;
    if (!canAnimateClose) {
      removeRef.current?.();
      return;
    }
    // Close from the viewport as it is now (it may have been resized or
    // rotated since the portal opened), not the mount-time size.
    const close = portalCloseGeometry({ x: ox.get(), y: oy.get() }, window.innerWidth, window.innerHeight);
    ox.set(close.from.x);
    oy.set(close.from.y);
    radius.set(close.from.radius);
    const opts = { duration: PORTAL_CLOSE_MS / 1000, ease: [0.6, 0, 0.3, 1] as [number, number, number, number] };
    animate(radius, 0, { ...opts, onComplete: () => removeRef.current?.() });
    animate(ox, close.to.x, opts);
    animate(oy, close.to.y, opts);
    // No cleanup: the close must run to completion; the component unmounts
    // right after it (safeToRemove), which also ends the motion values.
  }, [isPresent, canAnimateClose, radius, ox, oy]);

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
  const [signalSupport, setSignalSupport] = useState<SignalSupport>("unknown");
  useEffect(() => {
    if (signalSupport !== "pending") return;
    const id = window.setTimeout(() => {
      setSignalSupport((s) => nextSignalSupport(s, "deadline"));
      setToast({ id: Date.now(), text: "Hands and reactions aren't available on this server yet" });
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
    <motion.div
      className={`meeting-overlay${closing ? " is-closing" : ""}`}
      data-testid="meeting-overlay"
      data-revealed={revealed}
    >
      {/* The frozen room, SHARP, outside the portal: Phaser sleeps right after
          capturing it, so this stands in for the zoomed room seamlessly while
          the portal charges and opens. Gone on the way out, so the live
          (waking, pulling-back) room shows around the closing portal. */}
      {backdrop && !closing && (
        <div className="portal-world" style={{ backgroundImage: `url(${backdrop})` }} />
      )}
      {!revealed && !reduced && (
        <div
          className="portal-vignette"
          style={{ "--px": `${start.x}px`, "--py": `${start.y}px` } as React.CSSProperties}
        />
      )}
      {revealed && (
        <div className="meeting-portal-view" ref={portalView}>
          <div
            className="meeting-backdrop"
            style={backdrop ? { backgroundImage: `url(${backdrop})` } : undefined}
          />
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
                    ? "Raising a hand isn't available on this server yet"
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
                  title={signalSupport === "unsupported" ? "Reactions aren't available on this server yet" : "React (R)"}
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
                intro={reduced ? undefined : { origins: origins ?? {}, delayMs: 240 }}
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
      {/* The ring rides the edge of the opening window, then fades once open;
          on the way out it rides the closing edge back down into you. */}
      {!reduced && ringVisible && (
        <PortalRing x={ox} y={oy} radius={radius} charging={!revealed && !closing} fading={opened && !closing} />
      )}
    </motion.div>
  );
}
