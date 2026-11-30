import { useEffect, useRef, useState, lazy, Suspense } from "react";
import { MotionConfig } from "motion/react";
import { TriangleAlert } from "lucide-react";
import Minimap from "./ui/Minimap";
import ControlBar from "./ui/ControlBar";
import TouchControls from "./ui/TouchControls";
import HelpOverlay from "./ui/HelpOverlay";
import SfxBridge from "./ui/SfxBridge";
import SpeakingBridge from "./ui/SpeakingBridge";
import InteractionHint from "./ui/InteractionHint";
import InteractableModal from "./ui/InteractableModal";
import ChatBox from "./ui/ChatBox";
import ChatToast from "./ui/ChatToast";
import RoomToast from "./ui/RoomToast";
import Landing from "./ui/Landing";
import MeetingCountdown from "./ui/MeetingCountdown";
import MeetingReadiness from "./ui/MeetingReadiness";
import DeviceCheckHost from "./ui/DeviceCheckHost";
import AttentionBridge from "./ui/AttentionBridge";
import { ARCADE_GAMES, SERVER_EVENTS, type ArcadeGame, type BoardUpdatePayload } from "@metaverse/shared";
import { USE_MOCK } from "./net/auth";
import { MISCONFIGURED } from "./net/config";
import { sharedNet } from "./net/shared";
import { bus } from "./game/eventBus";
import { boardSoundEvents } from "./game/boardSound";
import { worldAudio, roomVideo, stageVideo } from "./media/livekit";
import { setMic } from "./media/mediaControls";
import { getMediaPrefs } from "./media/mediaPrefs";
import { outcomeNeedsAttention } from "./media/publicationState";
import {
  MEETING_NONE,
  meetingUiReduce,
  meetingUiRoomExit,
  type MeetingUiEvent,
  type MeetingUiState,
} from "./game/meetingUi";
import { HANDOFF_IDLE, handoffReduce, type HandoffState } from "./game/portalHandoff";
import { useReducedMotionConfig } from "./ui/reducedMotionBridge";
import { warmLazy } from "./ui/warmLazy";
import {
  CONNECTION_INITIAL,
  RECOVERED_NOTICE_MS,
  connectionReduce,
  isLive,
  type ConnectionEvent,
  type ConnectionStatus,
} from "./game/connectionState";
import { getOperationalReporter } from "./operationalReport";
import { getAnalyticsEmitter } from "./analytics";
import { speakingState } from "./media/speakingState";
import { reconnectOutcome, reconnectEvent, worldLoadEvent, sessionStartEvent } from "./game/reliability";
import "./App.css";

// Phaser (and the whole game scene) is heavy — load it only after entering.
const GameCanvas = lazy(() => import("./game/GameCanvas"));
// The meeting surface (motion + LiveKit React components) loads only when a
// portal actually fires, keeping the entry chunk inside the bundle budget.
// Warmed on sit / countdown, it then mounts in the SAME commit as portal-in:
// a plain lazy() would suspend once and React 19 throttles that reveal by
// ~300 ms, so the ring would only start charging after the camera punch-in.
const { load: loadMeetingOverlay, Component: MeetingOverlay } = warmLazy(() => import("./ui/MeetingOverlay"));

/** LiveKit transports used by the media sequencer (only the methods App calls). */
interface MediaTransports {
  worldAudio: Pick<typeof worldAudio, "start" | "stop">;
  roomVideo: Pick<typeof roomVideo, "join" | "leave" | "retry" | "abandon">;
  stageVideo: Pick<typeof stageVideo, "joinAsAudience" | "leave" | "goLive" | "goOffAir">;
}
const LIVE_MEDIA: MediaTransports = { worldAudio, roomVideo, stageVideo };
/** Dev mock sandbox: same surface, no transport (there is no LiveKit server).
 *  Stage on/off-air handlers return early in mock, so goLive never runs. */
const noop = async (): Promise<void> => {};
const MOCK_MEDIA: MediaTransports = {
  worldAudio: { start: noop, stop: noop },
  roomVideo: { join: noop, leave: noop, retry: noop, abandon: () => {} },
  stageVideo: {
    joinAsAudience: noop,
    leave: noop,
    goLive: () => Promise.reject(new Error("stage is unavailable in the mock sandbox")),
    goOffAir: () => Promise.reject(new Error("stage is unavailable in the mock sandbox")),
  },
};
// The arcade overlay + its game modules load only when a cabinet is opened,
// keeping snake/flappy out of the entry chunk (bundle budget).
const ArcadeOverlay = lazy(() => import("./ui/arcade/ArcadeOverlay"));
// The board-table panel + its board renderer load only when a player sits at (or
// walks up to an active) board table, keeping it out of the entry chunk.
const BoardTablePanel = lazy(() => import("./ui/BoardTablePanel"));
// Room knock/admin HUD (PRD 14): lazy so its code stays out of the entry bundle.
const RoomAccessLayer = lazy(() => import("./ui/RoomAccessLayer"));
// Room name/admin card + approve/deny (PRD 14): its own chunk, shared with the
// meeting overlay's docked admin controls through ui/roomAdminStore.
const RoomAdminPanel = lazy(() => import("./ui/RoomAdminPanel"));
// The stage broadcast HUD (on-air prompt/indicator + video grid, PRD 17) is not
// first-paint critical — lazy-load it so it stays out of the entry chunk.
const StageScreen = lazy(() => import("./ui/StageScreen"));
// Social-arrival HUD (PRD 25.26): who's online + active spaces on arrival. Lazy
// so its chrome/icons stay out of the entry bundle (bundle-budget gate).
const ArrivalPanel = lazy(() => import("./ui/ArrivalPanel"));

function isArcadeGame(value: string): value is ArcadeGame {
  return (ARCADE_GAMES as readonly string[]).includes(value);
}

/** A board snapshot worth showing a passing spectator (an occupied table). */
function boardIsLive(snap: BoardUpdatePayload | undefined): boolean {
  return !!snap && (snap.phase !== "waiting" || snap.seats.some((s) => s !== null));
}

/** Server→client meeting lifecycle events (PRD 10), mirrored onto the bus. */
const MEETING_EVENTS = [
  "meeting-countdown",
  "meeting-countdown-canceled",
  "meeting-started",
  "meeting-ended",
  "meeting-participant-joined",
  "meeting-participant-left",
] as const;

interface PortalState {
  /** Phase A's peak frame (a canvas copy, never re-encoded), once it landed. */
  backdrop: HTMLCanvasElement | null;
  revealed: boolean;
  seat: { sx: number; sy: number } | null;
  /**
   * Portal attempt id: fresh per portal-in. It keys the overlay so a re-entry
   * always mounts a NEW overlay (its mount-only charge timer runs again) and
   * binds its Phase B callback — never a stale one from the previous attempt.
   */
  attempt: number;
}

const SPACE_ID = "1";

/** User-facing copy for each connection status (PRD 25.5). */
const CONNECTION_LABELS: Record<ConnectionStatus, string> = {
  connecting: "connecting…",
  connected: "connected",
  reconnecting: "reconnecting…",
  recovered: "reconnected",
  gone: "disconnected",
};

export default function App() {
  const [entered, setEntered] = useState(false);
  const [connStatus, setConnStatus] = useState<ConnectionStatus>(CONNECTION_INITIAL);
  // Truthful current status kept in a ref so the reducer always folds onto the
  // latest value (React state is async; the socket fires bursts of lifecycle
  // events). The single source of truth is `connectionReduce`.
  const connStatusRef = useRef<ConnectionStatus>(CONNECTION_INITIAL);
  // Pilot reliability analytics (PRD 25.10): the world-load stopwatch (set the
  // instant the player enters) and a per-attempt guard so the world-load
  // outcome is emitted exactly once between enter and the authoritative `init`
  // or a fatal connect error.
  const loadStartRef = useRef<number | null>(null);
  const worldLoadDoneRef = useRef(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [selfId, setSelfId] = useState("");
  // Meeting lifecycle (PRD 10): reducer output for the HUD. (In-meeting chat is
  // owned by MeetingOverlay itself — mounted only for the meeting's lifetime —
  // so its transcript is naturally ephemeral and its code stays in the lazy chunk.)
  const [meeting, setMeeting] = useState<MeetingUiState>(MEETING_NONE);
  // …and the portal/handoff visuals (backdrop snapshot, reveal flag, morph seat).
  const [portal, setPortal] = useState<PortalState | null>(null);
  // Arcade cabinet overlay (PRD 11): opened by a cabinet interact, null = closed.
  const [arcade, setArcade] = useState<{ game: ArcadeGame; label: string } | null>(null);
  // Board tables (PRD 11 phase 2): authoritative snapshots per table, the table
  // the panel currently shows (seated at, or standing beside a live match), and
  // the last rejection message.
  const [boardSnapshots, setBoardSnapshots] = useState<Record<string, BoardUpdatePayload>>({});
  const [boardSeatedTable, setBoardSeatedTable] = useState<string | null>(null);
  const [boardNearTable, setBoardNearTable] = useState<string | null>(null);
  const [boardError, setBoardError] = useState<string | null>(null);
  // The media effect below rebinds this to feed "b-ready" into the handoff,
  // for the portal attempt that is still current only.
  const burstCovered = useRef<(attempt: number) => void>(() => {});

  // Connection lifecycle (PRD 25.5): drive a truthful status surface from the raw
  // socket.io events through the pure connectionReduce machine — connected /
  // reconnecting / recovered / gone. A connect_error (e.g. rejected JWT) is the
  // separate fatal path: it clears the session and returns the player to sign-in.
  useEffect(() => {
    if (!entered) return;
    const net = sharedNet();
    let settleTimer: number | undefined;
    const apply = (event: ConnectionEvent) => {
      const prev = connStatusRef.current;
      const next = connectionReduce(prev, event);
      connStatusRef.current = next;
      setConnStatus(next);
      // Report notable reconnect outcomes (reportReconnect filters healthy states).
      getOperationalReporter().reportReconnect(next);
      // Product analytics: a reconnect start/outcome record on notable transitions
      // (reconnectOutcome returns null for healthy/no-op moves).
      const outcome = reconnectOutcome(prev, next);
      if (outcome !== null) getAnalyticsEmitter().emit(reconnectEvent(outcome));
      // The "recovered" acknowledgement is transient: hold it briefly so the
      // convergence is visible, then settle to plain connected.
      if (next === "recovered") {
        window.clearTimeout(settleTimer);
        settleTimer = window.setTimeout(() => apply({ type: "settle" }), RECOVERED_NOTICE_MS);
      }
    };
    // World-load outcome + duration, emitted exactly once per entry attempt.
    const emitWorldLoad = (outcome: "success" | "failure") => {
      if (worldLoadDoneRef.current) return;
      worldLoadDoneRef.current = true;
      const start = loadStartRef.current;
      const durationMs = start === null ? 0 : performance.now() - start;
      getAnalyticsEmitter().emit(worldLoadEvent(outcome, durationMs));
    };
    const offInit = net.on("init", (p: { selfId: string }) => {
      setSelfId(p.selfId);
      // The authoritative snapshot means the world is ready — a successful load.
      emitWorldLoad("success");
      apply({ type: "init" });
    });
    const offConnect = net.on<{ recovered: boolean }>("socket-connect", (p) =>
      apply({ type: "connect", recovered: p.recovered }),
    );
    const offDisconnect = net.on<{ reason: string }>("socket-disconnect", (p) =>
      apply({ type: "disconnect", reason: p.reason }),
    );
    const offReconnecting = net.on("socket-reconnecting", () => apply({ type: "reconnecting" }));
    const offErr = net.on("connect_error", (p: { message: string }) => {
      // A rejected handshake is a failed world load for this attempt.
      emitWorldLoad("failure");
      localStorage.removeItem("token");
      connStatusRef.current = CONNECTION_INITIAL;
      setConnStatus(CONNECTION_INITIAL);
      setEntered(false);
      setNotice(`Couldn't connect: ${p.message}. Please sign in again.`);
    });
    return () => {
      window.clearTimeout(settleTimer);
      offInit();
      offConnect();
      offDisconnect();
      offReconnecting();
      offErr();
    };
  }, [entered]);

  // Arcade cabinets: the scene emits open-arcade with a game id; mount the lazy
  // overlay (which loads the game modules on first open). The world scene sleeps
  // itself on open and wakes on close-arcade (emitted below).
  useEffect(() => {
    if (!entered) return;
    return bus.on<{ game: string; label: string }>("open-arcade", (p) => {
      if (isArcadeGame(p.game)) setArcade({ game: p.game, label: p.label });
    });
  }, [entered]);

  // Board tables (PRD 11 phase 2): keep authoritative snapshots, drive the sound
  // cues off state transitions, and track which table the panel should show.
  useEffect(() => {
    if (!entered) return;
    const net = sharedNet();
    const prev = new Map<string, BoardUpdatePayload>();
    // Interest refs (not React state) so the board-update handler always sees
    // the current table without re-subscribing. Space-scoped snapshots would
    // otherwise play place/outcome foley on every campus client.
    const seatedRef = { current: null as string | null };
    const nearRef = { current: null as string | null };
    // Clear any in-flight error toast on a new rejection or effect teardown so
    // a second error is not dismissed by the first timer.
    // DOM timer id is a number under the browser lib (same pattern as ControlBar).
    let boardErrorTimer: number | null = null;

    const offUpdate = net.on(SERVER_EVENTS.boardUpdate, (snap: BoardUpdatePayload) => {
      const before = prev.get(snap.tableId);
      prev.set(snap.tableId, snap);
      const nearby =
        seatedRef.current === snap.tableId || nearRef.current === snap.tableId;
      // Which cues this transition earns is a per-viewer decision (own move vs
      // opponent's, win vs lose vs draw; campus bystander vs table-side).
      for (const ev of boardSoundEvents(before, snap, selfId, { nearby })) {
        bus.emit(ev);
      }
      setBoardSnapshots((current) => ({ ...current, [snap.tableId]: snap }));
    });
    const offError = net.on(SERVER_EVENTS.boardError, (err: { tableId: string; reason: string }) => {
      const messages: Record<string, string> = {
        "not-your-turn": "Not your turn",
        "illegal-move": "Illegal move",
        "seat-taken": "Seat taken",
        "not-seated": "Sit down to play",
        "no-match": "No match in progress",
      };
      setBoardError(messages[err.reason] ?? "Move rejected");
      bus.emit("board-invalid");
      if (boardErrorTimer !== null) window.clearTimeout(boardErrorTimer);
      boardErrorTimer = window.setTimeout(() => {
        boardErrorTimer = null;
        setBoardError(null);
      }, 1800);
    });
    const offSat = bus.on<{ tableId: string }>("board-sat", (p) => {
      seatedRef.current = p.tableId;
      setBoardSeatedTable(p.tableId);
      setBoardError(null);
    });
    const offStood = bus.on("board-stood", () => {
      seatedRef.current = null;
      setBoardSeatedTable(null);
    });
    const offNear = bus.on<{ tableId: string }>("near-board-seat", (p) => {
      nearRef.current = p.tableId;
      setBoardNearTable(p.tableId);
    });
    const offLeaveNear = bus.on("leave-board-seat", () => {
      nearRef.current = null;
      setBoardNearTable(null);
    });
    return () => {
      if (boardErrorTimer !== null) window.clearTimeout(boardErrorTimer);
      offUpdate();
      offError();
      offSat();
      offStood();
      offNear();
      offLeaveNear();
    };
  }, [entered, selfId]);

  // World proximity audio + per-room video, driven by net + seat events, plus the
  // meeting lifecycle. The dev mock sandbox has no LiveKit, so media calls become
  // no-ops there while the meeting/portal choreography still runs end-to-end.
  useEffect(() => {
    if (!entered) return;
    const net = sharedNet();
    const { worldAudio, roomVideo, stageVideo } = USE_MOCK ? MOCK_MEDIA : LIVE_MEDIA;
    let selfId = net.selfId;
    let inPrivateRoom = false;
    let disposed = false;
    let mediaTransition = Promise.resolve();

    const transition = (operation: () => Promise<void>) => {
      mediaTransition = mediaTransition
        .catch((error) => console.warn("Previous media transition failed:", error))
        .then(async () => {
          if (!disposed) await operation();
        });
    };
    const startWorldAudio = () => {
      if (selfId && !inPrivateRoom) transition(() => worldAudio.start(SPACE_ID, selfId));
    };
    // Stage broadcast (PRD 17): every non-private-room client subscribes to the
    // stage room as audience (fixed volume, server-wide). Private-room players
    // detach entirely — no stage audio inside a meeting. `stage-audience` mirrors
    // the intended subscription state onto the bus for the E2E hook.
    const startStageAudience = () => {
      if (selfId && !inPrivateRoom) {
        transition(() => stageVideo.joinAsAudience(SPACE_ID, selfId));
        bus.emit("stage-audience", { active: true });
      }
    };
    const offInit = net.on("init", (p: { selfId: string }) => {
      selfId = p.selfId;
      startWorldAudio();
      startStageAudience();
    });
    const offRoomEntered = bus.on("room-entered", () => {
      inPrivateRoom = true;
      transition(async () => {
        await worldAudio.stop();
        await roomVideo.leave();
        await stageVideo.leave();
      });
      bus.emit("stage-audience", { active: false });
    });
    // Seat intent: bumped by every sit and every local stand. A seat job that
    // was still waiting (queued, or on worldAudio.stop()) when the player stood
    // finds its intent stale and never starts the room join.
    let seatIntent = 0;
    const offSeat = net.on(
      "seat-update",
      (p: { roomId: string; playerId: string | null }) => {
        if (p.playerId && p.playerId === selfId) {
          const intent = ++seatIntent;
          transition(async () => {
            await worldAudio.stop();
            if (intent !== seatIntent) return;
            await roomVideo.join(p.roomId);
          });
        }
      }
    );
    // A local stand cuts room media NOW (abandon: no in-flight join, such as a
    // pending Retry, may publish after Leave) and then leaves in order on the
    // queue, so the disconnect still lands before any later join.
    const offStood = bus.on("stood", () => {
      seatIntent += 1;
      roomVideo.abandon();
      transition(() => roomVideo.leave());
    });
    // The meeting bar's Retry runs on the same queue as seat/stand/room
    // transitions, so it can never race a leave: once the player stood up or
    // left, the queued retry finds no wanted room and does nothing.
    const offMediaRetry = bus.on("meeting-media-retry", (p?: { done?: () => void }) =>
      transition(async () => {
        try {
          await roomVideo.retry();
        } finally {
          p?.done?.();
        }
      }),
    );
    const offRoomLeft = bus.on("room-left", () => {
      inPrivateRoom = false;
      // A countdown never outlives the room (its cancel/start no longer reach us).
      meetingState = meetingUiRoomExit(meetingState);
      setMeeting(meetingState);
      transition(async () => {
        await roomVideo.leave();
        if (selfId) await worldAudio.start(SPACE_ID, selfId);
      });
      startStageAudience();
    });
    // Stage-live lifecycle (PRD 17): one explicit Go Live action enables audio,
    // reconnects with the position-validated publish token, and applies the
    // current camera preference. The global camera control can add/remove video
    // afterward without creating a second stage action.
    //
    // Mic consent: Go Live unmutes via the shared fan-out (world + room + stage).
    // Capture the pre-live pref so failure and stop both restore consent-safe
    // silence when the player had not already unmuted for proximity voice.
    // Walking off the presenter platform also emits stage-off-air — that path
    // must re-mute too, or the world publisher stays hot with no further gesture.
    let stageMicWasOnBeforeLive = false;
    const offOnAir = bus.on("stage-on-air", () => {
      if (!selfId || USE_MOCK) return;
      transition(async () => {
        const micWasOn = getMediaPrefs().micOn;
        stageMicWasOnBeforeLive = micWasOn;
        const mic = await setMic(true);
        if (outcomeNeedsAttention(mic.status)) {
          if (!micWasOn) await setMic(false);
          bus.emit("stage-live-failed");
          return;
        }
        const live = await stageVideo.goLive(SPACE_ID, selfId);
        if (outcomeNeedsAttention(live.status)) {
          if (!micWasOn) await setMic(false);
          bus.emit("stage-live-failed");
        }
      });
    });
    const offOffAir = bus.on("stage-off-air", () => {
      if (!selfId || USE_MOCK) return;
      transition(async () => {
        // Consent restore must not depend on transport teardown succeeding —
        // a rejecting disconnect would otherwise leave the world mic hot.
        try {
          await stageVideo.goOffAir(SPACE_ID, selfId);
        } finally {
          if (!stageMicWasOnBeforeLive) await setMic(false);
        }
      });
    });

    // ---- Meeting lifecycle + portal handoff (PRD 10) ----------------------
    // The pure rules live in game/meetingUi.ts (what this client shows/does)
    // and game/portalHandoff.ts (aligning Phaser's Phase A with React's
    // Phase B); this block is glue on the same media sequencer.
    let meetingState: MeetingUiState = MEETING_NONE;
    let handoff: HandoffState = HANDOFF_IDLE;
    let lastSelfScreen: { sx: number; sy: number } | null = null;
    // Bumped on every portal-in (see PortalState.attempt). The queued enter
    // op, its Phase A completion and its cancellation all carry this id.
    let portalAttempt = 0;
    // The in-flight Phase A: the attempt whose enter op emitted portal-enter
    // and now holds the media queue, plus its release. Non-null exactly while
    // that op is pending; released on Phase A completion, on cancellation
    // (portal-out) and on unmount, so the held queue op can never hang.
    let phaseA: { attempt: number; settle: () => void } | null = null;
    // Every attempt up to this id has been settled (completed or canceled). An
    // enter op that only starts after its attempt was settled, or after a newer
    // attempt superseded it, resolves at once and never emits portal-enter: no
    // cinematic into a world we already left, and no stale entry standing in
    // for a re-sit's real one.
    let settledThrough = 0;
    const offMeetingPositions = bus.on(
      "positions",
      (p: { players: { self: boolean; sx?: number; sy?: number }[] }) => {
        for (const player of p.players) {
          if (typeof player.sx !== "number" || typeof player.sy !== "number") continue;
          if (player.self) lastSelfScreen = { sx: player.sx, sy: player.sy };
        }
      },
    );
    const reveal = () => {
      setPortal((prev) => (prev ? { ...prev, revealed: true } : prev));
      bus.emit("meeting-grid-visible");
    };
    // Arm Phase A: serialized on the media queue so the cinematic starts only
    // after the pending seat-media transition (world stop → room join) settled,
    // and the op HOLDS the queue until Phase A COMPLETES (portal-phase-a-done)
    // or is CANCELED. Resolving early would let a queued portal-exit overtake
    // the still-running zoom, whose late snapshot/sleep would freeze the world.
    // If its attempt was settled or superseded before this op runs, it resolves
    // at once and never emits portal-enter — no cinematic into a world we left.
    const armPortalEnter = () => {
      portalAttempt += 1;
      const attempt = portalAttempt;
      setPortal({
        backdrop: null,
        revealed: false,
        seat: lastSelfScreen,
        attempt,
      });
      transition(
        () =>
          new Promise<void>((resolve) => {
            if (attempt !== portalAttempt || attempt <= settledThrough) {
              resolve();
              return;
            }
            phaseA = {
              attempt,
              settle: () => {
                phaseA = null;
                resolve();
              },
            };
            bus.emit("portal-enter");
          }),
      );
    };
    // Enact one pure handoff decision. `settle` both marks the entry canceled
    // (so a not-yet-started enter op will skip) and releases a pending one.
    const applyHandoff = (event: "portal-in" | "portal-out" | "a-done" | "b-ready" | "teardown") => {
      const d = handoffReduce(handoff, event);
      handoff = d.state;
      if (d.enter) armPortalEnter();
      if (d.settle) {
        settledThrough = portalAttempt;
        phaseA?.settle();
      }
      if (d.reveal) reveal();
      if (d.exit) {
        // Instant leave: the overlay unmounts in this same commit and the world
        // wakes NOW. portal-exit is deliberately NOT queued on the media
        // sequencer — it used to wait behind the server round trip and the
        // LiveKit disconnect. Safe out of order: the scene's portal-generation
        // guard makes an abandoned cinematic's late callbacks inert, and a
        // not-yet-started enter op sees `settledThrough` (settled above).
        setPortal(null);
        bus.emit("meeting-grid-hidden");
        bus.emit("portal-exit");
      }
    };
    // A late burst from an overlay of an earlier attempt (still dissolving out)
    // must not stand in for the current attempt's Phase B.
    burstCovered.current = (attempt) => {
      if (attempt === portalAttempt) applyHandoff("b-ready");
    };
    // Phase A completion belongs to the attempt whose op holds the queue (a
    // new attempt arms only from idle, after the previous one was settled, so
    // that is always the current one). With no op holding, there is no
    // in-flight entry to complete: a late or stray completion never reveals
    // an overlay whose own entry has not run yet.
    const offPhaseADone = bus.on("portal-phase-a-done", (p: { image: HTMLCanvasElement | null }) => {
      if (!phaseA) return;
      setPortal((prev) => (prev ? { ...prev, backdrop: p.image } : prev));
      applyHandoff("a-done");
    });
    // Our own stand (the meeting's Leave, or the seat key) is a LOCAL
    // portal-out: leave on this frame instead of waiting for the server's
    // participant-left echo, which then lands on an idle handoff and is inert.
    // A stand outside a meeting (countdown, plain seat) is inert on idle too.
    const offLocalLeave = bus.on("stood", () => applyHandoff("portal-out"));
    const applyMeetingEvent = (event: MeetingUiEvent) => {
      // Mirror onto the bus first: HUD/e2e observability regardless of outcome.
      bus.emit(event.type, event.payload);
      const { state, action } = meetingUiReduce(meetingState, selfId, event);
      meetingState = state;
      setMeeting(state);
      if (action === "portal-in") applyHandoff("portal-in");
      else if (action === "portal-out") applyHandoff("portal-out");
    };
    const offMeetingEvents = MEETING_EVENTS.map((type) =>
      net.on(type, (payload) =>
        applyMeetingEvent({ type, payload } as MeetingUiEvent),
      ),
    );

    startWorldAudio();
    return () => {
      disposed = true;
      offInit();
      offRoomEntered();
      offSeat();
      offStood();
      offMediaRetry();
      offRoomLeft();
      offOnAir();
      offOffAir();
      offMeetingPositions();
      offPhaseADone();
      offLocalLeave();
      offMeetingEvents.forEach((off) => off());
      // Never let teardown wait on an abandoned cinematic (releases the held
      // Phase A op via the machine's `settle`).
      applyHandoff("teardown");
      phaseA?.settle();
      burstCovered.current = () => {};
      void mediaTransition.finally(async () => {
        await roomVideo.leave();
        await stageVideo.leave();
        await worldAudio.stop();
      });
    };
  }, [entered]);

  // Warm the meeting chunk while seated / counting down, so the portal's
  // portal ring starts on the first frame instead of after a network fetch.
  useEffect(() => {
    if (meeting.status === "countdown") void loadMeetingOverlay();
  }, [meeting.status]);
  useEffect(() => bus.on("sat", () => void loadMeetingOverlay()), []);

  // Dev mock sandbox only: there is no LiveKit, so fake a conversation in the
  // meeting (a remote participant "talks" for a few seconds at a time) so the
  // speaking indicators and speaker view are visible with `npm run dev`.
  const mockMeetingIds = meeting.status === "in-meeting" ? meeting.participants.map((p) => p.id).join(",") : "";
  useEffect(() => {
    if (!USE_MOCK || !mockMeetingIds) return;
    const others = mockMeetingIds.split(",").filter((id) => id !== selfId);
    if (others.length === 0) return;
    let turn = 0;
    const id = window.setInterval(() => {
      turn += 1;
      const talker = others[turn % others.length];
      // Every third beat is a pause, so silence is visible too.
      speakingState.setSpeakers("room", turn % 3 === 0 || !talker ? [] : [talker]);
    }, 2200);
    return () => {
      window.clearInterval(id);
      speakingState.clear("room");
    };
  }, [mockMeetingIds, selfId]);

  // PRD 25.19: drives the Motion tree's reduced-motion mode. Read before any
  // early return so hook order stays stable across the Landing/error branches.
  const reducedMotionConfig = useReducedMotionConfig();

  // Production build with no backend URL: fail clearly, never simulate a world.
  if (MISCONFIGURED) {
    return (
      <div className="login">
        <div className="login-card">
          <h1 className="login-title-icon">
            <TriangleAlert size={26} aria-hidden="true" /> Misconfigured
          </h1>
          <p className="login-sub">
            This build has no <code>VITE_SERVER_URL</code>. Set it (and
            <code> VITE_USE_MOCK=0</code>) in your hosting environment.
          </p>
        </div>
      </div>
    );
  }

  if (!entered) {
    return (
      <Landing
        notice={notice}
        onEntered={() => {
          setNotice(null);
          // Start the world-load stopwatch and arm a fresh per-attempt guard, then
          // record the crash-free-session denominator (one per world session).
          loadStartRef.current = performance.now();
          worldLoadDoneRef.current = false;
          getAnalyticsEmitter().emit(sessionStartEvent());
          setEntered(true);
        }}
      />
    );
  }

  return (
    <MotionConfig reducedMotion={reducedMotionConfig}>
    <div className="app">
      <Suspense fallback={<div className="loading-space">Loading space…</div>}>
        <GameCanvas />
      </Suspense>
      <div className="hud">
        <InteractionHint />
        <Suspense fallback={null}>
          <ArrivalPanel />
        </Suspense>
        <Minimap />
        <HelpOverlay />
        <TouchControls />
        <SfxBridge />
        <SpeakingBridge />
        <Suspense fallback={null}>
          <RoomAccessLayer />
        </Suspense>
        {/* Top-centre HUD stack: room/admin card, room-entry toast and meeting
            countdown flow in one column so they can never overlap. */}
        <div className={`hud-top-stack${portal ? " is-hidden" : ""}`}>
          <Suspense fallback={null}>
            <RoomAdminPanel />
          </Suspense>
          <RoomToast />
          {meeting.status === "countdown" && (
            <MeetingCountdown durationMs={meeting.durationMs} participants={meeting.participants} selfId={selfId} />
          )}
          <MeetingReadiness enabled={meeting.status === "none" && !portal} />
        </div>
        <InteractableModal />
        <Suspense fallback={null}>
          <StageScreen />
        </Suspense>
        <ChatBox />
        <ChatToast />
        <DeviceCheckHost />
        <AttentionBridge />
        {arcade && (
          <Suspense fallback={null}>
            <ArcadeOverlay
              game={arcade.game}
              label={arcade.label}
              onClose={() => {
                setArcade(null);
                bus.emit("close-arcade");
              }}
            />
          </Suspense>
        )}
        {(() => {
          const tableId =
            boardSeatedTable ?? (boardIsLive(boardNearTable ? boardSnapshots[boardNearTable] : undefined) ? boardNearTable : null);
          const snapshot = tableId ? boardSnapshots[tableId] : undefined;
          if (!snapshot) return null;
          const net = sharedNet();
          return (
            <Suspense fallback={null}>
              <BoardTablePanel
                snapshot={snapshot}
                selfId={selfId}
                error={boardError}
                onMove={(index) => net.boardMove(snapshot.tableId, index)}
                onAccept={() => net.boardAccept(snapshot.tableId)}
                onLeave={() => bus.emit("do-stand")}
              />
            </Suspense>
          );
        })()}
        {/* No exit animation: Leave unmounts the overlay on the same frame and
            the world (already awake) takes over — the leave is instant. */}
        {portal && meeting.status === "in-meeting" && (
          <Suspense key={`meeting-${portal.attempt}`} fallback={null}>
            <MeetingOverlay
              backdrop={portal.backdrop}
              revealed={portal.revealed}
              roomId={meeting.roomId}
              participants={meeting.participants}
              selfId={selfId}
              seat={portal.seat}
              onBurstCovered={() => burstCovered.current(portal.attempt)}
            />
          </Suspense>
        )}
        {!arcade && (
          <div
            className={`presence presence-${connStatus}${isLive(connStatus) ? "" : " pending"}`}
            role="status"
            aria-live="polite"
          >
            <span className="presence-dot" aria-hidden="true" />
            {CONNECTION_LABELS[connStatus]}
          </div>
        )}
        {/* The global media controls stay above meeting surfaces, but the arcade
            owns its full viewport and must not inherit world HUD chrome. */}
        {!arcade && <ControlBar />}
      </div>
    </div>
    </MotionConfig>
  );
}
