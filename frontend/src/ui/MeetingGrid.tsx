/**
 * The Discord/Meet-style meeting grid (PRD 23). Tiles derive from BOTH sources:
 *  - the server-sent meeting roster (participants + names) — always present, so
 *    the grid renders even when media is unavailable (roster fallback);
 *  - the meeting room's LiveKit connection (media/livekit.ts roomVideo) — its
 *    camera + screen-share tracks, read straight off the Room via `useTracks`.
 *
 * All layout/focus arithmetic lives in the pure, tested `game/meetingLayout`
 * view-model (scene-as-glue + pure modules): this component only maps LiveKit
 * track refs → plain tiles, feeds them to `arrangeMeeting`, and renders the
 * result. An active screen share (or a manually clicked tile) becomes the large
 * focus tile with everyone else in a filmstrip; otherwise an aspect-stable
 * symmetric grid. Enter/exit + focus changes animate (~200ms); a camera on/off
 * swaps in place within the same keyed tile, so neighbours never reflow.
 */
import { useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  RoomContext,
  VideoTrack,
  isTrackReference,
  useIsMuted,
  useTracks,
  type TrackReferenceOrPlaceholder,
} from "@livekit/components-react";
import { Track, type Participant } from "livekit-client";
import { Hand, MicOff, Monitor, Pin, PinOff, Star } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import type { MeetingParticipant } from "@metaverse/shared";
import { roomVideo } from "../media/livekit";
import { localModeration } from "../media/localModeration";
import {
  TILE_ASPECT,
  arrangeMeeting,
  bestGridDims,
  fitCells,
  type MeetingTile,
  type Size,
} from "../game/meetingLayout";
import { avatarScaleFor, tileTint } from "../game/meetingRoster";
import type { ReactionBurst } from "../game/meetingSignals";
import PixelAvatar from "./PixelAvatar";
import ReactionIcon from "./ReactionIcon";
import { useSpeakingIds } from "./useSpeakingIds";

/** A tile ready to render — plain data (connected path) or roster placeholder. */
interface RenderTile {
  key: string;
  participantId: string;
  name: string;
  self: boolean;
  source: "camera" | "screen";
  hasVideo: boolean;
  trackRef?: TrackReferenceOrPlaceholder;
  /** True for the room admin's tile (star on the nameplate). */
  admin: boolean;
}

/** Whether this viewer is hiding a participant's video (blocked; PRD 25.13). */
function useVideoHidden(playerId: string): boolean {
  return useSyncExternalStore(
    (cb) => localModeration.subscribe(() => cb()),
    () => localModeration.isVideoHidden(playerId),
    () => false,
  );
}

/**
 * Track the pixel size of an element (for aspect-preserving cell math). A
 * callback ref, so it re-attaches when the stage switches between grid and
 * focus mode and the measured element mounts later.
 */
function useElementSize(): [(el: HTMLDivElement | null) => void, Size] {
  const [el, setEl] = useState<HTMLDivElement | null>(null);
  const [size, setSize] = useState<Size>({ width: 0, height: 0 });
  useLayoutEffect(() => {
    if (!el) return;
    const update = () => setSize({ width: el.clientWidth, height: el.clientHeight });
    update();
    // jsdom (unit tests) has no ResizeObserver — the grid then falls back to
    // CSS sizing (fitCells returns 0, no inline size). Real browsers observe.
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);
  return [setEl, size];
}

export interface MeetingGridProps {
  participants: MeetingParticipant[];
  selfId: string;
  selfChar?: string | undefined;
  /** The room admin's player id, if known (star on their nameplate). */
  adminId?: string | null | undefined;
  /** Raised hands: player id → 1-based queue position. */
  hands?: ReadonlyMap<string, number> | undefined;
  /** Newest live reaction per player id (floats up on their tile). */
  bursts?: ReadonlyMap<string, ReactionBurst> | undefined;
  /** Speaker view: the player the spotlight sits on (null/undefined = grid). */
  speakerFocusId?: string | null | undefined;
  /**
   * Portal entrance: each tile present at reveal flies in from its player's
   * on-screen spot in the room (a tiny avatar-sized square) to its slot.
   * Omitted under reduced motion — tiles then simply appear.
   */
  intro?: { origins: Readonly<Record<string, { sx: number; sy: number }>>; delayMs: number } | undefined;
}

/** Per-tile decorations shared by both grid paths. */
interface StageExtras {
  speaking: ReadonlySet<string>;
  hands: ReadonlyMap<string, number>;
  bursts: ReadonlyMap<string, ReactionBurst>;
  speakerKey: string | null;
  intro: MeetingGridProps["intro"];
}

const NO_HANDS: ReadonlyMap<string, number> = new Map();
const NO_BURSTS: ReadonlyMap<string, ReactionBurst> = new Map();

export default function MeetingGrid({
  participants,
  selfId,
  selfChar,
  adminId = null,
  hands = NO_HANDS,
  bursts = NO_BURSTS,
  speakerFocusId = null,
  intro,
}: MeetingGridProps) {
  const speaking = useSpeakingIds();
  const extras: StageExtras = {
    speaking,
    hands,
    bursts,
    speakerKey: speakerFocusId ? `${speakerFocusId}:camera` : null,
    intro,
  };
  const room = useSyncExternalStore(
    roomVideo.onRoomChanged,
    () => roomVideo.lkRoom,
    () => null,
  );
  return (
    <div className="meet-grid" data-testid="meeting-grid">
      {room ? (
        <RoomContext.Provider value={room}>
          <ConnectedGrid participants={participants} selfId={selfId} selfChar={selfChar} adminId={adminId} extras={extras} />
        </RoomContext.Provider>
      ) : (
        <RosterGrid participants={participants} selfId={selfId} selfChar={selfChar} adminId={adminId} extras={extras} />
      )}
    </div>
  );
}

/** LiveKit-connected path: camera + screen-share tracks drive the tiles. */
function ConnectedGrid({
  participants,
  selfId,
  selfChar,
  adminId,
  extras,
}: MeetingGridProps & { extras: StageExtras }) {
  const tracks = useTracks(
    [
      { source: Track.Source.Camera, withPlaceholder: true },
      { source: Track.Source.ScreenShare, withPlaceholder: false },
    ],
    { onlySubscribed: false },
  );
  const names = useMemo(
    () => new Map(participants.map((p) => [p.id, p.name])),
    [participants],
  );
  const tiles: RenderTile[] = tracks.map((trackRef) => {
    const id = trackRef.participant.identity;
    const isScreen = trackRef.source === Track.Source.ScreenShare;
    const name = names.get(id) ?? trackRef.participant.name ?? id;
    return {
      key: `${id}:${isScreen ? "screen" : "camera"}`,
      participantId: id,
      name: isScreen ? `${name} · screen` : name,
      self: id === selfId,
      source: isScreen ? "screen" : "camera",
      hasVideo: isTrackReference(trackRef) && !trackRef.publication.isMuted,
      trackRef,
      admin: id === adminId,
    };
  });
  return <MeetingStage tiles={tiles} selfChar={selfChar} extras={extras} />;
}

/** Media-less path: one camera-off tile per roster entry. */
function RosterGrid({
  participants,
  selfId,
  selfChar,
  adminId,
  extras,
}: MeetingGridProps & { extras: StageExtras }) {
  const tiles: RenderTile[] = participants.map((p) => ({
    key: `${p.id}:camera`,
    participantId: p.id,
    name: p.name,
    self: p.id === selfId,
    source: "camera",
    hasVideo: false,
    admin: p.id === adminId,
  }));
  return <MeetingStage tiles={tiles} selfChar={selfChar} extras={extras} />;
}

/**
 * Shared stage: assigns each tile a stable arrival order, resolves the
 * arrangement via the pure view-model, and renders focus/filmstrip or grid.
 */
function MeetingStage({
  tiles,
  selfChar,
  extras,
}: {
  tiles: RenderTile[];
  selfChar?: string | undefined;
  extras: StageExtras;
}) {
  const [manualFocusKey, setManualFocusKey] = useState<string | null>(null);
  const byKey = new Map(tiles.map((t) => [t.key, t]));

  // Arrival order = position in the LiveKit track array (new tracks — incl. a
  // fresh screen share — are appended), so "most recent share wins focus" needs
  // no mutable counter. A stale manual focus key is simply ignored by the pure
  // view-model (resolveFocusKey guards presence), so no cleanup effect is needed.
  const layoutTiles: MeetingTile[] = tiles.map((t, index) => ({
    key: t.key,
    participantId: t.participantId,
    source: t.source,
    self: t.self,
    hasVideo: t.hasVideo,
    order: index,
  }));

  const arrangement = arrangeMeeting({ tiles: layoutTiles, manualFocusKey, speakerKey: extras.speakerKey });

  const toggleFocus = (key: string) => setManualFocusKey((prev) => (prev === key ? null : key));

  // Portal entrance: fly each FIRST-mounted tile in from its player's spot in
  // the room. Runs once per tile key, only within the intro window (latecomers
  // joining later just fade in). WAAPI on the tile element; jsdom lacks it.
  const flown = useRef(new Set<string>());
  const introStart = useRef<number | null>(null);
  const flyIn = (key: string, participantId: string, index: number) => (el: HTMLDivElement | null) => {
    const intro = extras.intro;
    if (!el || !intro || flown.current.has(key) || typeof el.animate !== "function") return;
    flown.current.add(key);
    const now = performance.now();
    introStart.current ??= now;
    if (now - introStart.current > 1500) return;
    // Hold the tile invisible until layout has settled (cell sizes arrive a
    // frame later from the ResizeObserver), then measure and fly.
    const hold = el.animate([{ opacity: 0 }, { opacity: 0 }], { duration: 5000 });
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        hold.cancel();
        const rect = el.getBoundingClientRect();
        const origin = intro.origins[participantId];
        const delay = intro.delayMs + index * 70;
        if (!origin || rect.width === 0) {
          el.animate([{ opacity: 0, transform: "scale(0.9)" }, { opacity: 1, transform: "none" }], {
            duration: 320,
            delay,
            easing: "ease-out",
            fill: "backwards",
          });
          return;
        }
        const dx = origin.sx - (rect.left + rect.width / 2);
        const dy = origin.sy - (rect.top + rect.height / 2);
        const s = Math.max(0.04, 56 / rect.width);
        el.animate(
          [
            { transform: `translate(${dx}px, ${dy}px) scale(${s})`, opacity: 0, borderRadius: "40%" },
            { opacity: 1, offset: 0.25 },
            { transform: "none", opacity: 1, borderRadius: "6px" },
          ],
          { duration: 640, delay, easing: "cubic-bezier(0.2, 0.9, 0.25, 1.12)", fill: "backwards" },
        );
      }),
    );
  };

  const [gridRef, gridSize] = useElementSize();
  // Grid shape: whichever rows×columns yields the biggest tiles for this
  // container (portrait phones stack; wide screens go side by side).
  const dims = arrangement.mode === "grid" ? bestGridDims(arrangement.grid.length, gridSize, TILE_ASPECT, 12) : arrangement.dims;
  const cell = fitCells(gridSize, dims, TILE_ASPECT, 12);
  const cellSize = cell.width > 0 ? { width: cell.width, height: cell.height } : null;

  const [focusRef, focusSize] = useElementSize();
  const avatarScale = (variant: "focus" | "filmstrip" | "grid") =>
    variant === "filmstrip"
      ? 2
      : variant === "focus"
        ? avatarScaleFor(focusSize.height)
        : avatarScaleFor(cellSize?.height ?? 0);

  const renderTile = (key: string, variant: "focus" | "filmstrip" | "grid", index = 0) => {
    const t = byKey.get(key);
    if (!t) return null;
    const sizeProps = variant === "grid" && cellSize ? { style: cellSize } : {};
    const focused = variant === "focus";
    const pinned = focused && manualFocusKey === key;
    const isCamera = t.source === "camera";
    const speaking = isCamera && extras.speaking.has(t.participantId);
    const hand = isCamera ? (extras.hands.get(t.participantId) ?? null) : null;
    const burst = isCamera ? extras.bursts.get(t.participantId) : undefined;
    // Semantic button behaviour without an actual <button> (motion.div keeps the
    // layout animation): the tile is a toggle that pins/unpins the focus view.
    const label = focused
      ? `Unfocus ${t.name}`
      : `Focus ${t.name}${t.self ? " (you)" : ""}`;
    const activate = () => toggleFocus(key);
    return (
      <motion.div
        key={key}
        ref={flyIn(key, t.participantId, index)}
        layout
        initial={{ opacity: 0, scale: 0.85 }}
        animate={{ opacity: 1, scale: 1 }}
        exit={{ opacity: 0, scale: 0.85 }}
        transition={{ duration: 0.2, ease: "easeOut" }}
        className={`meet-tile meet-tile-${variant}${speaking ? " is-speaking" : ""}${hand !== null ? " has-hand" : ""}`}
        {...sizeProps}
        role="button"
        tabIndex={0}
        aria-pressed={focused}
        aria-label={label}
        onClick={activate}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            activate();
          }
        }}
        data-testid="meet-tile"
        data-player={t.participantId}
        data-source={t.source}
        data-focused={focused}
        data-speaking={speaking}
      >
        <TileBody
          tile={t}
          selfChar={selfChar}
          screen={t.source === "screen"}
          scale={avatarScale(variant)}
          compact={variant === "filmstrip"}
          speaking={speaking}
        />
        {hand !== null && (
          <span className="meet-hand" title={`Hand raised (${ordinal(hand)})`}>
            <Hand size={variant === "filmstrip" ? 12 : 15} aria-hidden="true" />
            <span>{hand}</span>
            <span className="sr-only">hand raised, {ordinal(hand)} in line</span>
          </span>
        )}
        {burst && (
          <span key={burst.key} className="meet-burst" aria-hidden="true">
            <ReactionIcon reaction={burst.reaction} size={variant === "filmstrip" ? 22 : 40} />
          </span>
        )}
        {variant !== "filmstrip" && (
          <span className={`meet-pin${pinned ? " is-pinned" : ""}`} aria-hidden="true">
            {pinned ? <PinOff size={14} /> : <Pin size={14} />}
            <span>{pinned ? "Unpin" : focused ? "Pin" : "Spotlight"}</span>
          </span>
        )}
      </motion.div>
    );
  };

  if (arrangement.mode === "focus" && arrangement.focusKey) {
    return (
      <div className="meet-stage meet-stage-focus" data-testid="meeting-stage" data-mode="focus">
        <div className="meet-focus" ref={focusRef}>
          <AnimatePresence>{renderTile(arrangement.focusKey, "focus")}</AnimatePresence>
        </div>
        {arrangement.filmstrip.length > 0 && (
          <div className="meet-filmstrip" data-testid="meeting-filmstrip">
            <AnimatePresence>
              {arrangement.filmstrip.map((key, i) => renderTile(key, "filmstrip", i + 1))}
            </AnimatePresence>
          </div>
        )}
      </div>
    );
  }

  return (
    <div
      className="meet-stage meet-stage-grid"
      data-testid="meeting-stage"
      data-mode="grid"
      ref={gridRef}
    >
      <AnimatePresence>{arrangement.grid.map((key, i) => renderTile(key, "grid", i))}</AnimatePresence>
    </div>
  );
}

/** Live mic-muted state off the participant's microphone track (connected path). */
function MicMutedBadge({ participant }: { participant: Participant }) {
  const muted = useIsMuted({ participant, source: Track.Source.Microphone });
  if (!muted) return null;
  return (
    <span className="meet-mic-off" title="Microphone off" aria-label="Microphone off">
      <MicOff size={12} aria-hidden="true" />
    </span>
  );
}

/**
 * Tile content: the video track when present (screen shares are letterboxed so
 * content stays readable; cameras fill, your own mirrored like a mirror),
 * otherwise the participant's in-game pixel sprite on their tinted backdrop;
 * always a nameplate (you / admin tags, mic-off badge) + speaking ring.
 */
function ordinal(n: number): string {
  const s = n % 100 >= 11 && n % 100 <= 13 ? "th" : (["th", "st", "nd", "rd"][n % 10] ?? "th");
  return `${n}${s}`;
}

function TileBody({
  tile,
  selfChar,
  screen,
  scale,
  compact,
  speaking,
}: {
  tile: RenderTile;
  selfChar?: string | undefined;
  screen: boolean;
  scale: number;
  compact: boolean;
  speaking: boolean;
}) {
  // A blocked participant's video is hidden — they fall back to the pixel avatar so
  // presence stays visible while their communication is suppressed (PRD 25.13).
  const videoHidden = useVideoHidden(tile.participantId);
  const videoRef =
    !videoHidden && tile.hasVideo && tile.trackRef && isTrackReference(tile.trackRef)
      ? tile.trackRef
      : null;
  const participant = !screen && tile.trackRef ? tile.trackRef.participant : null;
  return (
    <div
      className={`meet-tile-inner ${speaking ? "speaking" : ""}`}
      data-speaking={speaking}
      style={{ "--tile-tint": tileTint(tile.participantId) } as React.CSSProperties}
    >
      {videoRef ? (
        <VideoTrack
          trackRef={videoRef}
          className={`meet-tile-video ${screen ? "screen" : ""} ${tile.self && !screen ? "mirror" : ""}`}
        />
      ) : (
        <div className="meet-tile-avatar" data-testid="meet-tile-avatar">
          <span className="meet-tile-spot" aria-hidden="true" />
          <PixelAvatar playerId={tile.participantId} char={tile.self ? selfChar : undefined} scale={scale} />
        </div>
      )}
      <span className={`meet-nameplate${compact ? " compact" : ""}`}>
        {screen && <Monitor size={12} aria-hidden="true" />}
        {tile.admin && !screen && (
          <Star className="meet-admin-star" size={11} fill="currentColor" aria-label="Room admin" />
        )}
        <span className="meet-name">
          {tile.name}
          {tile.self && !screen ? " (you)" : ""}
        </span>
        {speaking && <span className="sr-only">, speaking</span>}
        {speaking && (
          <span className="meet-talk-bars" aria-hidden="true">
            <i />
            <i />
            <i />
          </span>
        )}
        {participant && <MicMutedBadge participant={participant} />}
      </span>
    </div>
  );
}
