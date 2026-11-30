/**
 * Room-access trigger state machine (PRD 14) — THE single place the room
 * admin / knock / capacity rules live (referenced from CLAUDE.md). Pure: plain
 * values in, plain values out; no io, no Redis, no timers. The manager shell
 * (room-admin-manager.ts) owns the side effects (knock-timeout timers, the
 * room-access grant write, room- and space-scoped broadcasts, Redis mirror) and
 * feeds events + a per-room capacity through {@link roomAdminTransition}.
 *
 * Rules (PRD 14):
 *   - The first player to knock at an EMPTY room walks straight in and becomes
 *     its admin (no password). Adminship is per-live-session only.
 *   - A later arrival's knock waits as a pending request; the admin approves or
 *     denies (Google-Meet model). A knock unanswered ~30s times out as denied.
 *   - When the admin leaves (or disconnects past grace), adminship passes to the
 *     longest-tenured remaining occupant — occupants[0] (Free-Fire succession).
 *     The last occupant leaving resets the room to a fresh empty session.
 *   - The admin can toggle "allow all": while on, knocks are admitted
 *     automatically (up to capacity) and the door visually disappears; at
 *     capacity the door reappears and entry is blocked until a slot frees.
 *   - A session replaced by a fresh login (a page reload) steps OUT at once —
 *     admin hands off to the next occupant so nobody is left knocking at a door
 *     no one can answer — but keeps a short reclaim: walking back to the door
 *     re-admits them without a knock (capacity still applies) at their old
 *     place in the tenure order, so a returning admin takes adminship back and
 *     an original admin outranks a temporary successor (overlapping reloads
 *     cannot reverse succession). The reclaim lapses at its `expiresAt` (checked
 *     against the caller's clock on use, so a missed expiry timer cannot extend
 *     it) or when the room empties (an empty room makes the first knocker admin
 *     anyway).
 *   - Capacity is enforced HERE regardless of the door visuals — a malicious
 *     client cannot exceed it, self-promote, forge an approval, or bypass a
 *     knock, because every decision is derived from this machine's state.
 *
 * Invariant: `admin === occupants[0] ?? null` after every transition.
 */

/** How adminship was conferred, for the promotion notification. */
export type AdminChangeReason = "initial" | "succession";

/** Terminal outcome of a pending knock, delivered to the knocker. */
export type KnockResult = "approved" | "denied" | "timeout" | "canceled";

export interface RoomAdminState {
  /** The room's admin, or null when the room is empty. Always occupants[0]. */
  readonly admin: string | null;
  /** Admitted occupants, ordered by admission (tenure); admin is the head. */
  readonly occupants: readonly string[];
  /** Pending knockers awaiting an admin decision, ordered by knock time. */
  readonly knocks: readonly string[];
  /** Allow-all (open door) toggle: knocks auto-admit up to capacity. */
  readonly allowAll: boolean;
  /** Members whose session was replaced (reload) and may walk back in unasked. */
  readonly returning: readonly ReturningMember[];
}

/** A replaced-session member holding a reclaim on their place in the room. */
export interface ReturningMember {
  readonly playerId: string;
  /**
   * Everyone who outranked them (longer tenure) when they stepped out: the
   * occupants ahead of them plus any senior reclaim holders. On return they
   * re-enter right after these, so seniority — and with it adminship — is
   * restored exactly, whatever order overlapping reloads come back in.
   */
  readonly seniors: readonly string[];
  /** Epoch ms after which the reclaim no longer admits (compared to `now`). */
  readonly expiresAt: number;
}

/** Per-transition configuration the rules depend on. */
export interface RoomAdminConfig {
  /** Server capacity for the room. */
  readonly capacity: number;
  /** The caller's clock (epoch ms) — the reducer never reads time itself. */
  readonly now: number;
  /** How long a replaced session's reclaim lasts. */
  readonly reclaimMs: number;
}

export type RoomAdminEvent =
  | { type: "knock"; playerId: string }
  | { type: "approve"; by: string; playerId: string }
  | { type: "deny"; by: string; playerId: string }
  | { type: "cancel-knock"; playerId: string }
  | { type: "knock-timeout"; playerId: string }
  | { type: "leave"; playerId: string }
  /** The member's session was replaced by a fresh login: step out, keep a reclaim. */
  | { type: "session-replaced"; playerId: string }
  /** A reclaim's window elapsed without the member walking back in. */
  | { type: "reclaim-expired"; playerId: string }
  /**
   * An admission's side effects failed (the knocking session was replaced
   * mid-way): take the player back out, and hand back the reclaim the admission
   * would have used (`claim`, as it stood before), so only a successful
   * admission consumes it.
   */
  | { type: "admission-failed"; playerId: string; claim: ReturningMember | null }
  | { type: "toggle-allow-all"; by: string; value: boolean };

export type RoomAdminEffect =
  /** Admit a player: write their room-access grant and let them in. */
  | { type: "admit"; playerId: string; asAdmin: boolean }
  /** Adminship changed (initial grant, succession, or null when room empties). */
  | { type: "admin-changed"; admin: string | null; reason: AdminChangeReason }
  /** The pending-knock list changed — re-broadcast it to the room's admin. */
  | { type: "knocks-changed"; knocks: readonly string[] }
  /** A knock registered — arm its ~30s timeout timer. */
  | { type: "knock-registered"; playerId: string }
  /** A reclaim was registered — arm its expiry timer for `expiresAt`. */
  | { type: "reclaim-registered"; playerId: string; expiresAt: number }
  /** A reclaim ended (used, expired, or the room emptied) — disarm its timer. */
  | { type: "reclaim-cleared"; playerId: string }
  /** A knock ended without admission — disarm its timer, notify the knocker. */
  | { type: "knock-resolved"; playerId: string; result: KnockResult }
  /** Door visibility changed (allow-all flipped or capacity crossed). */
  | { type: "room-open-state"; allowAll: boolean; atCapacity: boolean }
  /** A player was blocked by capacity (tried to enter/approve into a full room). */
  | { type: "capacity-alert"; playerId: string };

export interface RoomAdminTransitionResult {
  state: RoomAdminState;
  effects: RoomAdminEffect[];
}

export const EMPTY_ROOM: RoomAdminState = { admin: null, occupants: [], knocks: [], allowAll: false, returning: [] };

/** Whether the room's occupancy is at (or over) its capacity. */
export function atCapacity(state: RoomAdminState, config: RoomAdminConfig): boolean {
  return state.occupants.length >= config.capacity;
}

/** The door-visibility-relevant projection: door is hidden iff open ∧ not full. */
function openState(state: RoomAdminState, config: RoomAdminConfig): { allowAll: boolean; atCapacity: boolean } {
  return { allowAll: state.allowAll, atCapacity: atCapacity(state, config) };
}

const stay = (state: RoomAdminState): RoomAdminTransitionResult => ({ state, effects: [] });

/**
 * A fresh (non-reclaim) admission is junior to every reclaim holder, even one
 * it outranked in an earlier stint: drop it from each holder's seniors.
 */
function admittedJunior(returning: readonly ReturningMember[], admitted: readonly string[]): readonly ReturningMember[] {
  if (returning.length === 0 || admitted.length === 0) return returning;
  return returning.map((r) => ({ ...r, seniors: r.seniors.filter((s) => !admitted.includes(s)) }));
}

/**
 * Remove an occupant (an explicit leave, or a replaced session stepping out):
 * the longest-tenured remaining occupant inherits adminship; the last one out
 * resets the room, denying pending knocks (no admin remains to answer them) and
 * dropping every reclaim (an empty room admits its first knocker as admin).
 */
function removeOccupant(state: RoomAdminState, p: string): RoomAdminTransitionResult {
  const occupants = state.occupants.filter((o) => o !== p);
  const head = occupants[0];
  if (head === undefined) {
    const effects: RoomAdminEffect[] = [];
    for (const k of state.knocks) effects.push({ type: "knock-resolved", playerId: k, result: "denied" });
    if (state.knocks.length > 0) effects.push({ type: "knocks-changed", knocks: [] });
    for (const r of state.returning) effects.push({ type: "reclaim-cleared", playerId: r.playerId });
    effects.push({ type: "admin-changed", admin: null, reason: "succession" });
    return { state: EMPTY_ROOM, effects };
  }
  const effects: RoomAdminEffect[] = [];
  if (state.admin === p) effects.push({ type: "admin-changed", admin: head, reason: "succession" });
  return { state: { ...state, occupants, admin: head }, effects };
}

/**
 * Core reducer — every rule except the door-open-state diff, which is appended
 * uniformly by {@link roomAdminTransition} so no branch can forget it.
 */
function reduce(state: RoomAdminState, event: RoomAdminEvent, config: RoomAdminConfig): RoomAdminTransitionResult {
  const isOccupant = (id: string): boolean => state.occupants.includes(id);
  const isKnocking = (id: string): boolean => state.knocks.includes(id);
  const full = atCapacity(state, config);

  switch (event.type) {
    case "knock": {
      const p = event.playerId;
      if (isOccupant(p) || isKnocking(p)) return stay(state); // already inside / already knocking
      const reclaim = state.returning.find((r) => r.playerId === p);
      if (reclaim) {
        const returning = state.returning.filter((r) => r.playerId !== p);
        if (reclaim.expiresAt <= config.now) {
          // Lapsed (its expiry may not have been processed yet): drop it and
          // treat this as an ordinary knock.
          const ordinary = reduce({ ...state, returning }, event, config);
          return { state: ordinary.state, effects: [{ type: "reclaim-cleared", playerId: p }, ...ordinary.effects] };
        }
        // A reloaded member walking back in: no knock, whatever the door mode —
        // but capacity still binds (the reclaim survives a full room).
        if (full) return { state, effects: [{ type: "capacity-alert", playerId: p }] };
        // Re-enter right behind everyone who outranked them; occupants are in
        // tenure order, so those seniors form a prefix of the list.
        const behind = state.occupants.findIndex((o) => !reclaim.seniors.includes(o));
        const at = behind === -1 ? state.occupants.length : behind;
        const occupants = [...state.occupants.slice(0, at), p, ...state.occupants.slice(at)];
        const head = occupants[0] ?? p;
        const effects: RoomAdminEffect[] = [
          { type: "reclaim-cleared", playerId: p },
          { type: "admit", playerId: p, asAdmin: head === p },
        ];
        if (head !== state.admin) effects.push({ type: "admin-changed", admin: head, reason: "succession" });
        return { state: { ...state, returning, occupants, admin: head }, effects };
      }
      if (state.admin === null) {
        // Empty room: walk straight in as admin.
        return {
          state: { ...state, admin: p, occupants: [p] },
          effects: [
            { type: "admit", playerId: p, asAdmin: true },
            { type: "admin-changed", admin: p, reason: "initial" },
          ],
        };
      }
      if (full) {
        // Knock mode or allow-all, a full room turns everyone away.
        return { state, effects: [{ type: "capacity-alert", playerId: p }] };
      }
      if (state.allowAll) {
        // Open door: admit immediately, no admin action needed.
        return {
          state: { ...state, occupants: [...state.occupants, p], returning: admittedJunior(state.returning, [p]) },
          effects: [{ type: "admit", playerId: p, asAdmin: false }],
        };
      }
      // Knock mode: register a pending request for the admin to decide.
      const knocks = [...state.knocks, p];
      return {
        state: { ...state, knocks },
        effects: [
          { type: "knocks-changed", knocks },
          { type: "knock-registered", playerId: p },
        ],
      };
    }

    case "approve": {
      if (event.by !== state.admin) return stay(state); // only the admin may approve
      if (!isKnocking(event.playerId)) return stay(state); // unknown / stale knocker
      if (full) {
        // Room filled since the knock; keep it pending, tell the admin why.
        return { state, effects: [{ type: "capacity-alert", playerId: event.by }] };
      }
      const knocks = state.knocks.filter((k) => k !== event.playerId);
      return {
        state: {
          ...state,
          knocks,
          occupants: [...state.occupants, event.playerId],
          returning: admittedJunior(state.returning, [event.playerId]),
        },
        effects: [
          { type: "knocks-changed", knocks },
          { type: "admit", playerId: event.playerId, asAdmin: false },
        ],
      };
    }

    case "deny": {
      if (event.by !== state.admin) return stay(state);
      if (!isKnocking(event.playerId)) return stay(state);
      const knocks = state.knocks.filter((k) => k !== event.playerId);
      return {
        state: { ...state, knocks },
        effects: [
          { type: "knocks-changed", knocks },
          { type: "knock-resolved", playerId: event.playerId, result: "denied" },
        ],
      };
    }

    case "cancel-knock": {
      if (!isKnocking(event.playerId)) return stay(state);
      const knocks = state.knocks.filter((k) => k !== event.playerId);
      return {
        state: { ...state, knocks },
        effects: [
          { type: "knocks-changed", knocks },
          { type: "knock-resolved", playerId: event.playerId, result: "canceled" },
        ],
      };
    }

    case "knock-timeout": {
      if (!isKnocking(event.playerId)) return stay(state); // already resolved — timer race
      const knocks = state.knocks.filter((k) => k !== event.playerId);
      return {
        state: { ...state, knocks },
        effects: [
          { type: "knocks-changed", knocks },
          { type: "knock-resolved", playerId: event.playerId, result: "timeout" },
        ],
      };
    }

    case "leave": {
      const p = event.playerId;
      if (isKnocking(p)) {
        // A pending knocker walked away / disconnected: withdraw the knock.
        const knocks = state.knocks.filter((k) => k !== p);
        return {
          state: { ...state, knocks },
          effects: [
            { type: "knocks-changed", knocks },
            { type: "knock-resolved", playerId: p, result: "canceled" },
          ],
        };
      }
      if (!isOccupant(p)) return stay(state); // stray leave
      return removeOccupant(state, p);
    }

    case "session-replaced": {
      const p = event.playerId;
      // A replaced session that was only knocking just withdraws, like a leave.
      if (!isOccupant(p)) return reduce(state, { type: "leave", playerId: p }, config);
      const result = removeOccupant(state, p);
      // Nobody left to come back to: the reset already admits the first knocker.
      if (result.state.occupants.length === 0) return result;
      // Seniors: occupants ahead of p, plus reclaim holders who outrank p — a
      // holder q outranks p unless p was recorded among q's own seniors (anyone
      // admitted after q stepped out is junior to q).
      const seniors = [
        ...state.occupants.slice(0, state.occupants.indexOf(p)),
        ...state.returning.filter((q) => !q.seniors.includes(p)).map((q) => q.playerId),
      ];
      const expiresAt = config.now + config.reclaimMs;
      return {
        state: { ...result.state, returning: [...result.state.returning, { playerId: p, seniors, expiresAt }] },
        effects: [...result.effects, { type: "reclaim-registered", playerId: p, expiresAt }],
      };
    }

    case "admission-failed": {
      const p = event.playerId;
      const removed = isOccupant(p) ? removeOccupant(state, p) : stay(state);
      const { claim } = event;
      const restorable =
        claim !== null &&
        claim.expiresAt > config.now &&
        removed.state.occupants.length > 0 && // an emptied room admits its first knocker anyway
        !removed.state.returning.some((r) => r.playerId === p);
      if (!restorable) return removed;
      return {
        state: { ...removed.state, returning: [...removed.state.returning, claim] },
        effects: [...removed.effects, { type: "reclaim-registered", playerId: p, expiresAt: claim.expiresAt }],
      };
    }

    case "reclaim-expired": {
      if (!state.returning.some((r) => r.playerId === event.playerId)) return stay(state); // used / reset — timer race
      return {
        state: { ...state, returning: state.returning.filter((r) => r.playerId !== event.playerId) },
        effects: [{ type: "reclaim-cleared", playerId: event.playerId }],
      };
    }

    case "toggle-allow-all": {
      if (event.by !== state.admin) return stay(state); // only the admin may toggle
      if (event.value === state.allowAll) return stay(state); // idempotent
      if (!event.value) {
        return { state: { ...state, allowAll: false }, effects: [] };
      }
      // Turning allow-all ON resolves the pending queue: admit up to capacity in
      // tenure order, reject the overflow (they can just walk back to the now-open
      // door once a slot frees).
      const occupants = [...state.occupants];
      const effects: RoomAdminEffect[] = [];
      for (const k of state.knocks) {
        if (occupants.length < config.capacity) {
          occupants.push(k);
          effects.push({ type: "admit", playerId: k, asAdmin: false });
        } else {
          effects.push({ type: "knock-resolved", playerId: k, result: "denied" });
        }
      }
      if (state.knocks.length > 0) effects.push({ type: "knocks-changed", knocks: [] });
      const returning = admittedJunior(state.returning, occupants.slice(state.occupants.length));
      return { state: { ...state, allowAll: true, occupants, knocks: [], returning }, effects };
    }
  }
}

/**
 * Apply one event to a room's access state. Total: every (state, event) pair is
 * defined, and illegal events (a non-admin approving/toggling, approving an
 * unknown knocker, knocking while inside) are inert no-ops. Appends a single
 * `room-open-state` effect whenever the door's visibility projection changed, so
 * the manager never has to recompute it.
 */
export function roomAdminTransition(
  state: RoomAdminState,
  event: RoomAdminEvent,
  config: RoomAdminConfig,
): RoomAdminTransitionResult {
  const result = reduce(state, event, config);
  const before = openState(state, config);
  const after = openState(result.state, config);
  if (before.allowAll !== after.allowAll || before.atCapacity !== after.atCapacity) {
    result.effects.push({ type: "room-open-state", allowAll: after.allowAll, atCapacity: after.atCapacity });
  }
  return result;
}
