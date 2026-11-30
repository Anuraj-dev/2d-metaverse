/**
 * Pure client state for in-meeting signals (raised hands + reactions) and the
 * "who is talking" surfaces: plain values in, plain values out — no React,
 * LiveKit, DOM or net (scene-as-glue + pure modules).
 *
 * The server only relays signals (stateless, participant-gated); this module
 * decides what this client shows: the raise-order hand queue, short-lived
 * reaction bursts, the speaker-view spotlight and the top-bar "speaking" line.
 */
import { RATE_LIMITS, type MeetingReaction, type MeetingSignalMessage } from "@metaverse/shared";

export interface RaisedHand {
  id: string;
  name: string;
}

export interface ReactionBurst {
  /** Monotonic key (React key + expiry handle). */
  key: number;
  id: string;
  name: string;
  reaction: MeetingReaction;
}

export interface MeetingSignalsState {
  /** Raised hands, oldest first (the order they should be called on). */
  hands: readonly RaisedHand[];
  /** Live reaction bursts, oldest first; the renderer expires each one. */
  bursts: readonly ReactionBurst[];
  nextKey: number;
}

/** Cap on simultaneous bursts — a reaction storm can't flood the DOM. */
export const MAX_BURSTS = 24;
/** How long a reaction burst stays on screen (ms). */
export const BURST_MS = 2600;

export const EMPTY_SIGNALS: MeetingSignalsState = { hands: [], bursts: [], nextKey: 0 };

/** Fold one relayed signal into the state. Idempotent for repeated hand states. */
export function applySignal(state: MeetingSignalsState, msg: MeetingSignalMessage): MeetingSignalsState {
  const { signal } = msg;
  if (signal.kind === "hand") {
    const has = state.hands.some((h) => h.id === msg.id);
    if (signal.raised === has) return state;
    return {
      ...state,
      hands: signal.raised ? [...state.hands, { id: msg.id, name: msg.name }] : state.hands.filter((h) => h.id !== msg.id),
    };
  }
  const burst: ReactionBurst = { key: state.nextKey, id: msg.id, name: msg.name, reaction: signal.reaction };
  const bursts = [...state.bursts, burst];
  return {
    ...state,
    bursts: bursts.length > MAX_BURSTS ? bursts.slice(bursts.length - MAX_BURSTS) : bursts,
    nextKey: state.nextKey + 1,
  };
}

/** Remove one burst once its animation has finished. */
export function expireBurst(state: MeetingSignalsState, key: number): MeetingSignalsState {
  if (!state.bursts.some((b) => b.key === key)) return state;
  return { ...state, bursts: state.bursts.filter((b) => b.key !== key) };
}

/** Drop hands of anyone no longer in the meeting (they left mid-raise). */
export function pruneSignals(state: MeetingSignalsState, participantIds: Iterable<string>): MeetingSignalsState {
  const ids = new Set(participantIds);
  const hands = state.hands.filter((h) => ids.has(h.id));
  return hands.length === state.hands.length ? state : { ...state, hands };
}

/** 1-based position in the hand queue, or null when the hand is down. */
export function handPosition(state: MeetingSignalsState, id: string): number | null {
  const i = state.hands.findIndex((h) => h.id === id);
  return i < 0 ? null : i + 1;
}

/** The newest live burst per participant (what their tile shows). */
export function latestBurstById(state: MeetingSignalsState): Map<string, ReactionBurst> {
  const out = new Map<string, ReactionBurst>();
  for (const b of state.bursts) out.set(b.id, b);
  return out;
}

/**
 * Speaker-view spotlight: who holds the big tile. Sticky, Meet-style —
 *  - a remote who is speaking takes it (the current holder keeps it while
 *    they are still speaking, so two talkers don't flicker);
 *  - in silence the last speaker keeps it while present;
 *  - otherwise the first remote, else yourself (alone in the meeting).
 * Your own voice never steals the spotlight from someone else.
 */
export function nextSpotlight(
  prev: string | null,
  speaking: ReadonlySet<string>,
  participantIds: readonly string[],
  selfId: string,
): string | null {
  const remotes = participantIds.filter((id) => id !== selfId);
  const talking = remotes.filter((id) => speaking.has(id));
  if (talking.length > 0) return prev !== null && talking.includes(prev) ? prev : (talking[0] ?? null);
  if (prev !== null && participantIds.includes(prev) && (prev !== selfId || remotes.length === 0)) return prev;
  return remotes[0] ?? (participantIds.includes(selfId) ? selfId : null);
}

/** Top-bar line for who is talking right now; null in silence. */
export function speakingSummary(names: readonly string[]): string | null {
  if (names.length === 0) return null;
  if (names.length === 1) return `${names[0] ?? ""} is speaking`;
  if (names.length === 2) return `${names[0] ?? ""} and ${names[1] ?? ""} are speaking`;
  return `${names[0] ?? ""}, ${names[1] ?? ""} and ${names.length - 2} more are speaking`;
}

/**
 * Whether the server relays meeting signals at all. An older backend has no
 * `meeting-signal` handler and drops the emit silently. The hand button flips
 * only on the server's echo, so without this the controls look dead.
 *
 * A relaying server also drops signals silently once the player is over its
 * rate limit, so a missing echo counts only for a probe the limiter cannot
 * have dropped (see signalProbeConclusive). Even then the client's last-send
 * time does not survive a reload while the server's window does, so the UI
 * reports "unsupported" as "unconfirmed", never as a missing server feature.
 *
 *  - unknown:     nothing sent yet, or the last probe proved nothing;
 *  - pending:     sent, waiting for our own echo (the caller arms a deadline);
 *  - supported:   an echo of ours arrived, so the server relays (sticky);
 *  - unsupported: a conclusive probe's deadline passed with no echo. Sending
 *                 again retries.
 */
export type SignalSupport = "unknown" | "pending" | "supported" | "unsupported";

/** How long to wait for our own echo before calling the server unsupported. */
export const SIGNAL_ECHO_DEADLINE_MS = 5000;

/**
 * deadline:     no echo by the deadline, and the probe was conclusive;
 * inconclusive: no echo by the deadline, but the rate limiter may have
 *               dropped the probe, so nothing is learned.
 */
export type SignalSupportEvent = "sent" | "echo" | "deadline" | "inconclusive";

export function nextSignalSupport(state: SignalSupport, event: SignalSupportEvent): SignalSupport {
  if (state === "supported" || event === "echo") return "supported";
  if (event === "sent") return "pending";
  if (state !== "pending") return state;
  return event === "deadline" ? "unsupported" : "unknown";
}

/**
 * The quiet gap that guarantees a send is accepted by the server's
 * fixed-window limiter: a window opens on its first counted send and expires
 * `meetingSignalWindowSeconds` later, so a send after a longer silence always
 * lands in a fresh window. One extra second absorbs network jitter between the
 * two sends.
 */
export const SIGNAL_QUIET_MS = RATE_LIMITS.meetingSignalWindowSeconds * 1000 + 1000;

/**
 * Whether a send at `sentAt` can tell "no relay" from "rate-limited": only when
 * the player sent no signal in the previous SIGNAL_QUIET_MS. `lastSentAt` is the
 * player's previous send from ANY meeting overlay, since the server's window
 * is per player and outlives a leave and re-entry; null means none this session.
 */
export function signalProbeConclusive(lastSentAt: number | null, sentAt: number): boolean {
  return lastSentAt === null || sentAt - lastSentAt > SIGNAL_QUIET_MS;
}
