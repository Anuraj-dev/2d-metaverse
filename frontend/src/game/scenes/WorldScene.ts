import Phaser from "phaser";
import type { BoardUpdatePayload, BoardErrorPayload, Dir, MoveCorrectionPayload, PlayerState } from "@metaverse/shared";
import { SERVER_EVENTS, AREA_NAMES, roomDisplayName, areaNameForId } from "@metaverse/shared";
import { speakingRingIds } from "../speakingRings";
import {
  boardSeatOccupants,
  canTakeBoardSeat,
  type BoardSeatOccupants,
} from "../boardTable";
import type { Net } from "../../net/net";
import { authToken } from "../../net/auth";
import { bus } from "../eventBus";
import { createCharAnims, idleFrame, walkAnim } from "../avatar";
import { CHARS, charForPlayer, resolveCharKey } from "../chars";
import { activeMap } from "../maps";
import { parseInteractables, findNear, arcadeOpenPayload, type InteractableDef } from "../interactables";
import { movementIntent, BASE_SPEED } from "../movement";
import { findDoor, findSeat, findRoomArea, hasExitedRoom, inZone, rectContains, type RoomArea } from "../zones";
import { zoneAt, roomAreasFromObjects } from "../audioZones";
import {
  areaDimAt,
  dimBands,
  dimTintColor,
  focusAreaId,
  floorNameHidden,
  DIM_BRIGHTNESS,
  DIM_FADE_MS,
  type DimArea,
} from "../areaDim";
import { seatTransition } from "../seatDoor";
import { buildPresenterSeat, canPresenterSit, presenterSit, presenterStandFrom, type PresenterSeatSpec } from "../presenterSeat";
import { doorPassable, shouldAnnounceKnock, type RoomOpenState } from "../roomAccess";
import { CINEMATIC_IDLE, cancelPortal, runPortalCinematic, startPortalZoom } from "../portalCinematic";
import { portalExitFlourish } from "../portalReveal";
import { interpolateStep } from "../interpolation";
import { reconcilePresence } from "../connectionState";
import { interactAction } from "../interaction";
import { initOnAir, stepOnAir, type OnAirEffect, type OnAirInput, type OnAirState } from "../onAir";
import { positionsEmitDue, moveSendDue } from "../throttle";
import { tintForHour } from "../dayNight";
import { CANVAS_FONT_FAMILY } from "../uiFont";
import { DOOR_PLATE_COLORS, doorPlateAnchor, doorPlateView } from "../doorPlate";
import { layoutLabels, type LabelBox } from "../labelLayout";
import { terrainFromTiledMap, type TiledMapLike } from "../../ui/minimapTerrain";
import { ListenerScope } from "../listenerScope";
import { isReducedMotion } from "../../ui/reducedMotionBridge";

const ZOOM = 2.2;
// Portal Phase A (PRD 10): camera punch-in toward the table over ~300ms. The
// factor multiplies the base zoom (the spec's "zoomTo ~2.4" would be a barely
// visible 9% step from the base 2.2 as an absolute value). It overlaps the
// React ring's charge (game/portalReveal.ts PORTAL_CHARGE_MS).
const PORTAL_ZOOM_FACTOR = 2.4;
const PORTAL_MS = 300;
// The peak frame is copied on the next post-render; if that never comes (a
// lost context, a hidden tab), the portal must still hand off (with no
// backdrop) rather than hang the sequencer.
const SNAPSHOT_TIMEOUT_MS = 400;

// Wayfinding signage (PRD 24). Ground labels paint flat on the paving below
// everything that moves (players/furniture depth = y); the dim overlay sits just
// under the camera-locked day/night tint (depth 6000) so both multiplies compose.
const SIGN_GROUND_DEPTH = 2;
const AREA_DIM_DEPTH = 5999;
const ARROW_GLYPHS: Record<string, string> = {
  up: "↑",
  down: "↓",
  left: "←",
  right: "→",
};

interface Remote {
  sprite: Phaser.GameObjects.Sprite;
  label: Phaser.GameObjects.Text;
  tx: number;
  ty: number;
  dir: Dir;
  name: string;
  /** Avatar spritesheet key, resolved once at join (was an O(n) per-frame lookup). */
  char: string;
}

interface DoorZone {
  roomId: string;
  name: string;
  rect: Phaser.Geom.Rectangle;
}
interface Seat {
  roomId: string;
  seatId: number;
  facing: Dir;
  rect: Phaser.Geom.Rectangle;
  cx: number;
  cy: number;
}

/** A board-table seat: a public plaza seat that opens a two-player board match.
 * Independent of private-room seats (no room entry / meeting trigger). */
interface BoardSeat {
  tableId: string;
  seat: number;
  game: string;
  label: string;
  facing: Dir;
  rect: Phaser.Geom.Rectangle;
  cx: number;
  cy: number;
}

export default class WorldScene extends Phaser.Scene {
  /** Global/process listener ownership; renewed for each scene create cycle. */
  private listeners = new ListenerScope();
  private devTools: { sitAt: (roomId: string, seatId: number) => boolean } | null = null;
  private net!: Net;
  private player!: Phaser.Physics.Arcade.Sprite;
  private playerLabel!: Phaser.GameObjects.Text;
  private cursors!: Phaser.Types.Input.Keyboard.CursorKeys;
  private wasd!: Record<"W" | "A" | "S" | "D", Phaser.Input.Keyboard.Key>;
  private keyE!: Phaser.Input.Keyboard.Key;
  private keyShift!: Phaser.Input.Keyboard.Key;
  private touchAxis = { x: 0, y: 0 };
  private interactQueued = false;
  private remotes = new Map<string, Remote>();
  private chatBubbles = new Map<
    string,
    {
      container: Phaser.GameObjects.Container;
      sprite: Phaser.GameObjects.Sprite;
      offsetY: number;
      expires: number;
    }
  >();

  private doors: DoorZone[] = [];
  /** Live floor plates outside each private-room door (number + status). */
  private doorPlates = new Map<
    string,
    {
      gfx: Phaser.GameObjects.Graphics;
      num: Phaser.GameObjects.Text;
      text: Phaser.GameObjects.Text;
      x: number;
      y: number;
      align: "center" | "right";
    }
  >();
  /** Presence snapshot per room: occupants + meeting running (door plates). */
  private roomPresence = new Map<string, { count: number; meeting: boolean }>();
  private doorSprites = new Map<string, Phaser.GameObjects.Sprite>();
  private openDoors = new Set<string>();
  /** Latest broadcast allow-all/capacity per room (PRD 14 door visibility). */
  private roomOpenState = new Map<string, RoomOpenState>();
  private seats: Seat[] = [];
  private interactables: InteractableDef[] = [];
  private currentInteractable: InteractableDef | null = null;
  private stageZone: Phaser.Geom.Rectangle | null = null;
  private arcadeZone: Phaser.Geom.Rectangle | null = null;
  private presenterZone: Phaser.Geom.Rectangle | null = null;
  private presenterSeat: PresenterSeatSpec | null = null;
  private nearPresenterSeat = false;
  private presenterSeated = false;
  private inStage = false;
  private inPresenterSlot = false;
  // Stage broadcast on-air machine (PRD 17): pure rules in game/onAir.ts.
  private onAir: OnAirState = initOnAir();
  private furniture: { key: string; x: number; y: number; solid: boolean }[] = [];
  private roomAreas: RoomArea[] = [];
  // Area focus dim (PRD 24): the named areas whose interior spotlights (rooms +
  // stage + arcade hall), a world-space multiply overlay that darkens everything
  // outside the current area, and the id of the area currently in focus.
  private dimAreas: DimArea[] = [];
  private dimGfx: Phaser.GameObjects.Graphics | null = null;
  private dimAreaId: string | null = null;
  private dimTween: Phaser.Tweens.Tween | null = null;
  // Floor-painted area names (PRD 24.1): a large label inside each named area,
  // depth below players/furniture, faded out while the local player is inside
  // that same area (visibility decided by game/areaDim.floorNameHidden).
  private floorNames: { areaId: string; text: Phaser.GameObjects.Text }[] = [];
  private mapPixels = { width: 0, height: 0 };
  private enteredRooms = new Set<string>();
  private currentDoor: string | null = null;
  private currentSeat: Seat | null = null;
  private seated = false;
  // Speaking rings (PRD 20): ids from the shared active-speaker seam, drawn as a
  // green foot glow under whichever of those players is currently on screen.
  private speakingIds = new Set<string>();
  private speakingGfx!: Phaser.GameObjects.Graphics;
  /** Above-nameplate "talking" badges (drawn over labels, depth 10000). */
  private speakingBadgeGfx!: Phaser.GameObjects.Graphics;
  // Fullscreen map open (PRD 20): movement keys are captured while it is up.
  private mapOpen = false;
  private boardSeats: BoardSeat[] = [];
  private currentBoardSeat: BoardSeat | null = null;
  private boardSeated = false;
  /** Authoritative seat occupancy per board table, mirrored from `board-update`.
   *  Drives client-side seat-taken prevention + optimistic-sit reconciliation. */
  private boardOccupants = new Map<string, BoardSeatOccupants>();
  private currentRoom: string | null = null;
  private lastPublicPosition = new Phaser.Math.Vector2();
  private avatar = "char1";

  private dir: Dir = "down";
  private lastSent = 0;
  private lastTick = 0;
  /**
   * Generation guard for the portal cinematic's async callbacks. All the
   * DECISIONS live in the pure module game/portalCinematic.ts (unit-tested,
   * incl. the exit-mid-cinematic interleavings); this field is just the
   * scene's copy of its state.
   */
  private cinematic = CINEMATIC_IDLE;

  constructor() {
    super("world");
  }

  create() {
    // A scene restart reuses this instance. Release any prior ownership scope,
    // then bind both terminal lifecycle events to the same idempotent teardown.
    this.releaseListeners();
    this.listeners = new ListenerScope();
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, this.releaseListeners);
    this.events.once(Phaser.Scenes.Events.DESTROY, this.releaseListeners);

    this.net = this.registry.get("net") as Net;
    CHARS.forEach((c) => createCharAnims(this, c));

    // Door open/close: closed(0) → ajar(1) → open door frame(2). The frame
    // stays visible when open — it dresses the doorway (see gen_door.py).
    this.anims.create({
      key: "door-open",
      frames: this.anims.generateFrameNumbers("door", { start: 0, end: 2 }),
      frameRate: 8,
      repeat: 0,
    });
    this.anims.create({
      key: "door-close",
      frames: [
        { key: "door", frame: 2 },
        { key: "door", frame: 1 },
        { key: "door", frame: 0 },
      ],
      frameRate: 8,
      repeat: 0,
    });

    const saved = localStorage.getItem("avatar");
    this.avatar = saved ? (resolveCharKey(saved) ?? "char1") : "char1";

    const mapKey = activeMap().key;
    const map = this.make.tilemap({ key: mapKey });
    // A map may reference multiple tilesets; add each by its Tiled name (which
    // equals the loaded image key per the maps registry convention). Every
    // declared tileset is REQUIRED: dropping one would silently render broken
    // tiles, so a missing texture is map corruption — refuse to build the world.
    const tiles = map.tilesets.map((ts) => {
      const tileset = map.addTilesetImage(ts.name, ts.name);
      if (!tileset) {
        throw new Error(
          `Map "${mapKey}": tileset "${ts.name}" has no loaded texture — check the maps registry and /assets/tilesets/`
        );
      }
      return tileset;
    });
    // ground and walls are REQUIRED layers — a world without them is invalid
    // (no floor to stand on / no collision), so fail loudly instead of limping.
    const ground = map.createLayer("ground", tiles, 0, 0);
    if (!ground) {
      throw new Error(`Map "${mapKey}": required tile layer "ground" is missing`);
    }
    // Optional decorative layers below the player (no collision) — soft guards.
    if (map.getLayer("ground_decor")) map.createLayer("ground_decor", tiles, 0, 0);
    if (map.getLayer("decor_below"))  map.createLayer("decor_below",  tiles, 0, 0);
    const walls = map.createLayer("walls", tiles, 0, 0);
    if (!walls) {
      throw new Error(`Map "${mapKey}": required tile layer "walls" is missing`);
    }
    walls.setCollisionByExclusion([-1]);
    // decor_above renders over the player so tree canopies/awnings overlap
    // correctly — optional, soft guard.
    if (map.getLayer("decor_above")) {
      map.createLayer("decor_above", tiles, 0, 0)?.setDepth(3000);
    }

    this.physics.world.setBounds(0, 0, map.widthInPixels, map.heightInPixels);
    this.cameras.main.setBounds(0, 0, map.widthInPixels, map.heightInPixels);
    this.cameras.main.setZoom(ZOOM);
    this.cameras.main.roundPixels = true;

    // object layers -> doors + seats
    this.parseObjects(map);

    // spawn point
    const spawn = map.findObject("spawn", (o) => o.name === "spawn");
    const sx = (spawn?.x as number) ?? 960;
    const sy = (spawn?.y as number) ?? 704;

    this.player = this.physics.add.sprite(sx, sy, this.avatar, idleFrame("down"));
    this.player.setSize(18, 14).setOffset(7, 16);
    this.lastPublicPosition.set(sx, sy);
    this.physics.add.collider(this.player, walls);
    this.cameras.main.startFollow(this.player, true, 0.12, 0.12);

    this.buildFurniture();
    this.buildSigns(map);
    this.buildDoorPlates();
    this.setupAmbience(map);
    this.setupAreaDim(map);
    this.emitWorldInfo(map);

    this.playerLabel = this.makeLabel("You");
    // Below sprites (which depth-sort by y) so a speaking ring reads as a floor glow.
    this.speakingGfx = this.add.graphics().setDepth(1);
    this.speakingBadgeGfx = this.add.graphics().setDepth(10000);

    // Phaser enables the keyboard plugin by default (game config `input.keyboard`),
    // so it is present once the scene boots in a browser; guard rather than assert
    // so a headless/keyboard-disabled config degrades instead of throwing.
    const keyboard = this.input.keyboard;
    if (keyboard) {
      this.cursors = keyboard.createCursorKeys();
      this.wasd = keyboard.addKeys("W,A,S,D") as Record<
        "W" | "A" | "S" | "D",
        Phaser.Input.Keyboard.Key
      >;
      this.keyE = keyboard.addKey("E");
      this.keyShift = keyboard.addKey("SHIFT");
      // Phaser captures WASD/E/arrows on window and preventDefaults them, which
      // stops those characters reaching DOM inputs (chat). Drop the capture so
      // typing works; movement still reads key state. isTyping() gates the game.
      keyboard.clearCaptures();
    }

    this.wireNet();
    this.wireUi();
    this.wireChat();
    this.net.connect(authToken(), "1");

    if (import.meta.env.DEV) {
      const devTools = {
        sitAt: (roomId: string, seatId: number) => {
          const seat = this.seats.find(
            (s) => s.roomId === roomId && s.seatId === seatId
          );
          if (!seat) return false;
          this.enteredRooms.add(roomId);
          this.player.setPosition(seat.cx, seat.cy);
          this.currentSeat = seat;
          this.trySit();
          return true;
        },
      };
      this.devTools = devTools;
      (window as unknown as { __mv: unknown }).__mv = devTools;
    }
  }

  /** Release sources that outlive the scene; safe for shutdown + destroy races. */
  private releaseListeners = () => {
    try {
      this.events.off(Phaser.Scenes.Events.SHUTDOWN, this.releaseListeners);
      this.events.off(Phaser.Scenes.Events.DESTROY, this.releaseListeners);
      this.listeners.dispose();
    } finally {
      if (import.meta.env.DEV && this.devTools) {
        const target = window as unknown as { __mv?: unknown };
        if (target.__mv === this.devTools) delete target.__mv;
        this.devTools = null;
      }
    }
  };

  private parseObjects(map: Phaser.Tilemaps.Tilemap) {
    const doorObjs = map.getObjectLayer("doorZones")?.objects ?? [];
    for (const o of doorObjs) {
      const roomId = prop(o, "roomId") ?? "";
      const rect = rectOf(o);
      // Registry-driven display name (e.g. "Cauvery Hostel · Room 4") so the
      // knock UI names the actual room, not the raw `room_4_door` object name.
      this.doors.push({ roomId, name: roomDisplayName(roomId), rect });

      // Animated door sprite, bottom-anchored IN the doorway gap so the leaf
      // fills the opening and the lintel rises above the wall row (PRD 12
      // bug: the old 48×96 cell centered on the gap floated beside it).
      // Depth = the doorway's bottom edge: the player y-sorts against it and
      // walks visually *through* the open frame.
      const sprite = this.add
        .sprite(rect.centerX, rect.bottom, "door", 0)
        .setOrigin(0.5, 1)
        .setScale(rect.width / 32)
        .setDepth(rect.bottom);
      this.doorSprites.set(roomId, sprite);
    }
    const seatObjs = map.getObjectLayer("seats")?.objects ?? [];
    for (const o of seatObjs) {
      const cx = (o.x ?? 0) + (o.width || 16) / 2;
      const cy = (o.y ?? 0) + (o.height || 16) / 2;
      this.seats.push({
        roomId: prop(o, "roomId") ?? "",
        seatId: Number(prop(o, "seatId") ?? 0),
        facing: (prop(o, "facing") as Dir) ?? "down",
        rect: rectOf(o, 16, 16),
        cx,
        cy,
      });
    }
    // Board tables (PRD 11 phase 2): plaza seats keyed by tableId, NOT room
    // seats — their own array so they skip the room/meeting/minimap machinery.
    const boardSeatObjs = map.getObjectLayer("board_seats")?.objects ?? [];
    for (const o of boardSeatObjs) {
      const cx = (o.x ?? 0) + (o.width || 16) / 2;
      const cy = (o.y ?? 0) + (o.height || 16) / 2;
      this.boardSeats.push({
        tableId: prop(o, "tableId") ?? "",
        seat: Number(prop(o, "seat") ?? 0),
        game: prop(o, "game") ?? "",
        label: prop(o, "label") ?? "",
        facing: (prop(o, "facing") as Dir) ?? "down",
        rect: rectOf(o, 16, 16),
        cx,
        cy,
      });
    }

    const furnObjs = map.getObjectLayer("furniture")?.objects ?? [];
    for (const o of furnObjs) {
      const key = prop(o, "key");
      if (!key) continue;
      this.furniture.push({
        key,
        x: o.x ?? 0,
        y: o.y ?? 0,
        solid: prop(o, "solid") === "true",
      });
    }
    // Audio zones derive from the same `roomBounds` objects via the shared pure
    // derivation, so the runtime zones can't drift from the on-disk map data.
    const roomObjs = map.getObjectLayer("roomBounds")?.objects ?? [];
    this.roomAreas = roomAreasFromObjects(roomObjs);

    const iaObjs = map.getObjectLayer("interactables")?.objects ?? [];
    this.interactables = parseInteractables(
      iaObjs as Parameters<typeof parseInteractables>[0]
    );

    const stageObjs = map.getObjectLayer("stage")?.objects ?? [];
    for (const o of stageObjs) {
      const zoneType = prop(o, "zoneType");
      if (zoneType === "stage") this.stageZone = rectOf(o);
      else if (zoneType === "presenter") this.presenterZone = rectOf(o);
      else if (zoneType === "presenterSeat") {
        const rect = rectOf(o, 16, 16);
        this.presenterSeat = buildPresenterSeat(rect, prop(o, "facing"));
      }
      else if (zoneType === "arcade") this.arcadeZone = rectOf(o);
    }
  }

  /** Tables (room centres), chairs (every seat, facing the table), and decor. */
  private buildFurniture() {
    const solids = this.physics.add.staticGroup();

    // group seats by room → table at the centroid, a chair on each seat
    const byRoom = new Map<string, Seat[]>();
    for (const s of this.seats) {
      const group = byRoom.get(s.roomId) ?? [];
      if (group.length === 0) byRoom.set(s.roomId, group);
      group.push(s);
    }
    for (const seats of byRoom.values()) {
      const cx = seats.reduce((a, s) => a + s.cx, 0) / seats.length;
      const cy = seats.reduce((a, s) => a + s.cy, 0) / seats.length;
      // The generic round table is a fallback for a bare room. Once a district
      // art pass authors its own table on the centroid tile, drawing this one
      // too stacks a second table over the authored one (and over continuous
      // desk runs), so let the map win.
      if (!this.hasAuthoredFurnitureAt(cx, cy - 4)) {
        this.addSolid(solids, "f_table_round", cx, cy - 4);
      }
      for (const s of seats) this.addChair(s, "armchair");
    }

    // Board-table chairs (the solid table itself is authored in the map's
    // furniture layer) use the same padded LimeZu family as the hostel rooms.
    for (const s of this.boardSeats) this.addChair(s, "armchair");

    // zone decor authored in the map's `furniture` object layer (data-driven)
    for (const f of this.furniture) {
      if (f.solid) {
        this.addSolid(solids, f.key, f.x, f.y);
      } else {
        const img = this.add.image(f.x, f.y, f.key).setDepth(f.y);
        // Foliage sways gently so the world feels alive even when empty.
        if (f.key.includes("plant") || f.key.includes("tree")) this.addSway(img);
      }
    }

    this.physics.add.collider(this.player, solids);
  }

  /**
   * Zep-style wayfinding signage (PRD 24 / 24.1): no floating sprites, nothing
   * that occludes an avatar. Two flat, crisp, text-only forms authored in the
   * map's `signs` object layer, both drawn BELOW players/furniture (walkable):
   *  - `groundLabel` — directional text + arrow glyph painted FLAT on the paving
   *    at junctions;
   *  - `floorName` — the area's name painted compactly + bold on the floor inside the
   *    area, faded out while the local player stands in that same area.
   * The label text comes from the shared AREA_NAMES registry (`area` id →
   * `areaNameForId`), with a literal `text` fallback for non-area sub-labels,
   * so renaming an area never touches art. Signs are decorative — no collision.
   */
  private buildSigns(map: Phaser.Tilemaps.Tilemap) {
    const signObjs = map.getObjectLayer("signs")?.objects ?? [];
    for (const o of signObjs) {
      const area = prop(o, "area");
      const label = (area ? areaNameForId(area) : undefined) ?? prop(o, "text");
      if (!label) continue;
      const x = o.x ?? 0;
      const y = o.y ?? 0;
      if (prop(o, "kind") === "floorName" && area) {
        this.buildFloorName(x, y, label, area);
      } else {
        this.buildGroundLabel(x, y, label, prop(o, "dir"));
      }
    }
  }

  /** One floor plate per private room, outside its door: a coloured number
   *  badge + a short live status ("Knock · 3/8", "Meeting · 5/5"). Painted at
   *  ground depth like the other signage, so avatars always walk over it and it
   *  never covers anyone; it sits beside the doorway, never on it. Content is
   *  the pure `doorPlateView`; this only paints. */
  private buildDoorPlates() {
    const seen = new Set<string>();
    for (const door of this.doors) {
      if (seen.has(door.roomId)) continue;
      seen.add(door.roomId);
      const room = this.roomAreas.find((a) => a.roomId === door.roomId)?.rect;
      const { x, y, align } = doorPlateAnchor(door.rect, room);
      const gfx = this.add.graphics().setDepth(SIGN_GROUND_DEPTH);
      const style = { fontFamily: CANVAS_FONT_FAMILY, resolution: 3 } as const;
      const num = this.add
        .text(0, y, "", { ...style, fontSize: "8px", fontStyle: "bold", color: "#fff8df" })
        .setOrigin(0.5, 0.5)
        .setDepth(SIGN_GROUND_DEPTH + 0.1);
      const text = this.add
        .text(0, y, "", { ...style, fontSize: "7px", fontStyle: "bold", color: "#382718" })
        .setOrigin(0, 0.5)
        .setDepth(SIGN_GROUND_DEPTH + 0.1);
      this.doorPlates.set(door.roomId, { gfx, num, text, x, y, align });
      this.refreshDoorPlate(door.roomId);
    }
  }

  private refreshDoorPlate(roomId: string) {
    const plate = this.doorPlates.get(roomId);
    if (!plate) return;
    const presence = this.roomPresence.get(roomId);
    const view = doorPlateView({
      roomId,
      capacity: this.seats.filter((s) => s.roomId === roomId).length,
      count: presence?.count ?? 0,
      meeting: presence?.meeting ?? false,
      open: this.roomOpenState.get(roomId),
    });
    plate.num.setText(view.number);
    plate.text.setText(view.text);
    const badge = 11;
    const pad = 3;
    const width = badge + pad + Math.ceil(plate.text.width) + pad + 2;
    const left = Math.round(plate.align === "right" ? plate.x - width : plate.x - width / 2);
    const top = Math.round(plate.y - 6.5);
    const g = plate.gfx;
    g.clear();
    g.fillStyle(0x4c2e1e, 0.55); // hard pixel shadow
    g.fillRect(left + 1, top + 1, width, 13);
    g.fillStyle(0xf3e6b2, 1);
    g.fillRect(left, top, width, 13);
    g.lineStyle(1, 0x754525, 1);
    g.strokeRect(left + 0.5, top + 0.5, width - 1, 12);
    g.fillStyle(DOOR_PLATE_COLORS[view.tone], 1);
    g.fillRect(left + 1, top + 1, badge, 11);
    plate.num.setPosition(left + 1 + badge / 2, plate.y);
    plate.text.setPosition(left + 1 + badge + pad, plate.y);
  }

  /** Directional ground text: dark label + arrow glyph painted flat on the
   *  paving, with a light halo so it reads on both paving and grass. Drawn at a
   *  low depth so players and furniture (depth = y) always render over it. */
  private buildGroundLabel(x: number, y: number, label: string, dir: string | undefined) {
    const arrow = ARROW_GLYPHS[dir ?? ""] ?? "";
    const text = arrow ? `${label}  ${arrow}` : label;
    this.add
      .text(x, y, text, {
        fontFamily: CANVAS_FONT_FAMILY,
        fontSize: "11px",
        color: "#3a352c",
        align: "center",
        resolution: 2,
      })
      .setStroke("#f2ecdd", 3)
      .setOrigin(0.5, 0.5)
      .setDepth(SIGN_GROUND_DEPTH);
  }

  /** The area's name painted clearly but compactly on the floor, with a light
   *  halo so it reads on any floor tile. Drawn at a low depth so players and
   *  furniture (depth = y) always walk OVER it — it never occludes anyone. Kept
   *  in `this.floorNames` so `updateAreaDim` can fade it out while the player is
   *  inside this same area. */
  private buildFloorName(x: number, y: number, label: string, areaId: string) {
    const text = this.add
      .text(x, y, label, {
        fontFamily: CANVAS_FONT_FAMILY,
        fontSize: "16px",
        fontStyle: "bold",
        color: "#37322a",
        align: "center",
        resolution: 2,
      })
      .setStroke("#f5eeda", 3)
      .setOrigin(0.5, 0.5)
      .setDepth(SIGN_GROUND_DEPTH);
    this.floorNames.push({ areaId, text });
  }

  /** A slow, subtle pivot from the base so plants/trees sway in a breeze. */
  private addSway(img: Phaser.GameObjects.Image) {
    img.setOrigin(0.5, 1);
    img.y += img.height / 2; // keep the base anchored where it was drawn
    // Reduced motion (PRD 25.19): the sway is a purely decorative infinite
    // loop — leave the sprite upright and skip the tween entirely.
    if (isReducedMotion()) return;
    this.tweens.add({
      targets: img,
      angle: { from: -2.2, to: 2.2 },
      duration: 2600 + Math.random() * 1200,
      delay: Math.random() * 1500,
      yoyo: true,
      repeat: -1,
      ease: "Sine.easeInOut",
    });
  }

  /**
   * Engine-side atmosphere (no assets): a camera-locked day/night tint driven by
   * the local clock, plus a slow drift of ambient motes over the world. Cheap
   * wins layered on the tiles. Pure tint math lives in dayNight.ts.
   */
  private setupAmbience(map: Phaser.Tilemaps.Tilemap) {
    // Day/night overlay: fixed to the camera, multiply blend so it darkens.
    const tintRect = this.add
      .rectangle(0, 0, this.scale.width, this.scale.height, 0xffffff, 0)
      .setOrigin(0, 0)
      .setScrollFactor(0)
      .setDepth(6000)
      .setBlendMode(Phaser.BlendModes.MULTIPLY);
    const applyTint = () => {
      const hour = new Date().getHours() + new Date().getMinutes() / 60;
      const { color, alpha } = tintForHour(hour);
      tintRect.setFillStyle(color, alpha);
      tintRect.setSize(this.scale.width, this.scale.height);
    };
    applyTint();
    this.time.addEvent({ delay: 30_000, loop: true, callback: applyTint });
    this.scale.on("resize", applyTint);
    this.listeners.own(() => this.scale.off("resize", applyTint));

    // Ambient motes: a soft 3px dot texture drifting slowly across the world.
    // Reduced motion (PRD 25.19): this is a nonessential infinite particle
    // drift — skip it. The day/night tint above is a slow static-looking color
    // wash (no perceptible movement), so it stays.
    if (isReducedMotion()) return;
    const dotKey = "ambient-mote";
    if (!this.textures.exists(dotKey)) {
      const g = this.make.graphics({ x: 0, y: 0 }, false);
      g.fillStyle(0xffffff, 1).fillCircle(3, 3, 3);
      g.generateTexture(dotKey, 6, 6);
      g.destroy();
    }
    this.add
      .particles(0, 0, dotKey, {
        x: { min: 0, max: map.widthInPixels },
        y: { min: 0, max: map.heightInPixels },
        lifespan: 9000,
        speedX: { min: -6, max: 10 },
        speedY: { min: -4, max: 6 },
        scale: { min: 0.15, max: 0.5 },
        alpha: { start: 0.35, end: 0 },
        frequency: 900,
        quantity: 1,
        blendMode: Phaser.BlendModes.ADD,
      })
      .setDepth(2500);
  }

  /**
   * Area focus dim (PRD 24): collect the named focus areas (room interiors +
   * stage + arcade hall — the same rects that drive audio zones, no second
   * registry) and create the world-space multiply overlay used to darken
   * everything outside the current area. The overlay starts clear; per-frame
   * membership is sampled in `updateAreaDim`. Decisions live in `game/areaDim.ts`.
   */
  private setupAreaDim(map: Phaser.Tilemaps.Tilemap) {
    this.mapPixels = { width: map.widthInPixels, height: map.heightInPixels };
    this.dimAreas = this.roomAreas.map((a) => ({ id: a.roomId, rect: a.rect }));
    if (this.stageZone) {
      this.dimAreas.push({
        id: "stage",
        rect: {
          x: this.stageZone.x,
          y: this.stageZone.y,
          width: this.stageZone.width,
          height: this.stageZone.height,
        },
      });
    }
    if (this.arcadeZone) {
      this.dimAreas.push({
        id: "arcade",
        rect: {
          x: this.arcadeZone.x,
          y: this.arcadeZone.y,
          width: this.arcadeZone.width,
          height: this.arcadeZone.height,
        },
      });
    }

    this.dimGfx = this.add
      .graphics()
      .setDepth(AREA_DIM_DEPTH)
      .setBlendMode(Phaser.BlendModes.MULTIPLY)
      .setAlpha(0);
  }

  /**
   * Per-frame: when the focus area under the player's feet changes, redraw the
   * dim bands around it and cross-fade the overlay in (entering an area) or out
   * (stepping outdoors). Only the transition does work — a stationary player
   * costs a cheap id comparison.
   */
  private updateAreaDim(fx: number, fy: number) {
    const state = areaDimAt(this.dimAreas, fx, fy);
    if (state.areaId === this.dimAreaId) return;
    this.dimAreaId = state.areaId;
    this.updateFloorNames(state.areaId);
    const gfx = this.dimGfx;
    if (!gfx) return;
    if (state.active && state.areaRect) {
      gfx.clear();
      gfx.fillStyle(dimTintColor(DIM_BRIGHTNESS), 1);
      const { width, height } = this.mapPixels;
      for (const b of dimBands(state.areaRect, width, height)) {
        gfx.fillRect(b.x, b.y, b.width, b.height);
      }
      this.fadeDim(1);
    } else {
      this.fadeDim(0);
    }
  }

  /**
   * Cross-fade the floor-painted area names as the player's containing area
   * changes: a name fades OUT (~300ms) while the player is inside that same area
   * and back IN when they leave. The visible/hidden decision is the pure
   * `floorNameHidden` (keyed off the SAME containment the dim computed) — this is
   * only the alpha tween.
   */
  private updateFloorNames(dimAreaId: string | null) {
    const focusId = focusAreaId(dimAreaId);
    for (const fn of this.floorNames) {
      const target = floorNameHidden(fn.areaId, focusId) ? 0 : 1;
      if (fn.text.alpha === target) continue;
      this.tweens.add({
        targets: fn.text,
        alpha: target,
        duration: DIM_FADE_MS,
        ease: "Sine.easeInOut",
      });
    }
  }

  /** Cross-fade the dim overlay's alpha (0 clear .. 1 full dim) over ~300ms. */
  private fadeDim(target: number) {
    const gfx = this.dimGfx;
    if (!gfx) return;
    this.dimTween?.stop();
    this.dimTween = this.tweens.add({
      targets: gfx,
      alpha: target,
      duration: DIM_FADE_MS,
      ease: "Sine.easeInOut",
    });
  }

  /** True if the map's furniture layer already places a solid on this spot
   *  (within one tile), meaning an authored prop occupies the space. */
  private hasAuthoredFurnitureAt(x: number, y: number): boolean {
    return this.furniture.some(
      (f) => f.solid && Math.abs(f.x - x) < 16 && Math.abs(f.y - y) < 16
    );
  }

  private addSolid(
    group: Phaser.Physics.Arcade.StaticGroup,
    key: string,
    x: number,
    y: number
  ) {
    const img = group.create(x, y, key) as Phaser.Physics.Arcade.Sprite;
    img.setDepth(y);
    // tighten body to the sprite footprint so movement feels fair
    const bw = img.width * 0.8;
    const bh = img.height * 0.55;
    if (img.body) {
      img.body.setSize(bw, bh);
      img.body.setOffset((img.width - bw) / 2, img.height - bh);
    }
    img.refreshBody();
  }

  private addChair(
    seat: { facing: Dir; cx: number; cy: number },
    family: "legacy" | "armchair"
  ) {
    // Private rooms use the padded LimeZu armchair family; public board tables
    // retain the compact legacy chairs. Both are visual-only and therefore
    // remain passable. Both side-profile source images face left.
    const depth = seat.cy - 2;
    const frontKey = family === "armchair" ? "f_lz_armchair" : "f_chair";
    const sideKey = family === "armchair" ? "f_lz_armchair_side" : "f_chair_side";
    let chair: Phaser.GameObjects.Image;
    if (seat.facing === "left") {
      chair = this.add.image(seat.cx, seat.cy, sideKey);
    } else if (seat.facing === "right") {
      chair = this.add.image(seat.cx, seat.cy, sideKey).setFlipX(true);
    } else if (seat.facing === "up") {
      chair = this.add.image(seat.cx, seat.cy, frontKey).setAngle(180);
    } else {
      chair = this.add.image(seat.cx, seat.cy, frontKey);
    }
    chair.setDepth(depth);
  }

  private wireNet() {
    this.listeners.own(
      this.net.on("init", (p: { selfId: string; players: PlayerState[] }) => {
        const self = p.players.find((pl) => pl.id === this.net.selfId);
        if (self) {
          this.player.setPosition(self.x, self.y);
          this.playerLabel.setText(self.name);
        }
        // Reconcile fully against the authoritative snapshot: a re-emitted init
        // after a socket recovery (#139) must not just add — it must also drop
        // remotes that left while we were disconnected and re-snap survivors.
        const diff = reconcilePresence(this.remotes.keys(), p.players, this.net.selfId);
        for (const id of diff.remove) this.removeRemote(id);
        for (const pl of diff.add) this.addRemote(pl);
        for (const pl of diff.update) this.resnapRemote(pl);
      }),
    );
    this.listeners.own(this.net.on("player-joined", (p: PlayerState) => this.addRemote(p)));
    this.listeners.own(
      this.net.on(
        "player-moved",
        (p: { id: string; x: number; y: number; dir: Dir }) => {
          const r = this.remotes.get(p.id);
          if (!r) return;
          r.tx = p.x;
          r.ty = p.y;
          r.dir = p.dir;
        },
      ),
    );
    this.listeners.own(
      this.net.on("player-left", (p: { id: string }) => this.removeRemote(p.id)),
    );
    // Authoritative movement correction (PRD 25.21): the server rejected a move
    // as an impossible delta / out-of-bounds and is snapping us back to the last
    // position it accepted. The server is the source of truth — apply it locally
    // (position + facing) and clear velocity so we don't immediately re-diverge.
    this.listeners.own(
      this.net.on<MoveCorrectionPayload>(SERVER_EVENTS.moveCorrection, (c) => {
        this.player.setPosition(c.x, c.y);
        this.dir = c.dir;
        const body = this.player.body as Phaser.Physics.Arcade.Body | null;
        body?.setVelocity(0, 0);
      }),
    );
  }

  private wireUi() {
    this.listeners.own(
      bus.on("room-entered", (p: { roomId: string }) => {
        this.enteredRooms.add(p.roomId);
        this.currentRoom = p.roomId;
        bus.emit("stop-knocking");
        this.refreshDoor(p.roomId);
      }),
    );
    // Server admitted this client (knock approved / walked into an open door):
    // unlock the room. A denial/timeout just clears the knocking UI.
    this.listeners.own(
      this.net.on(
        "knock-result",
        (p: { roomId: string; result: "approved" | "denied" | "timeout" | "too-far" }) => {
          if (p.result === "approved") bus.emit("room-entered", { roomId: p.roomId });
          else bus.emit("stop-knocking");
        },
      ),
    );
    // Authoritative sit denial (PRD 25.23): the server refused our optimistic
    // private-seat sit (spoofed room / no access / too far). Honest clients never
    // trip this — they only sit when in-room and standing on the seat — so it is a
    // defensive rollback: drop the phantom local seat so we are not shown seated
    // while the server holds us standing.
    this.listeners.own(
      this.net.on("seat-denied", (p: { roomId: string; seatId: number }) => {
        if (this.seated && this.currentSeat?.roomId === p.roomId && this.currentSeat.seatId === p.seatId) {
          this.stand();
        }
      }),
    );
    // Door plates: occupancy + live meeting per room from the server's
    // presence read model (the same snapshot the arrival panel uses).
    this.listeners.own(
      this.net.on(
        "presence-snapshot",
        (p: { activeSpaces: { kind: string; id: string; count: number }[] }) => {
          const next = new Map<string, { count: number; meeting: boolean }>();
          for (const sp of p.activeSpaces) {
            if (sp.kind === "room" || sp.kind === "meeting") next.set(sp.id, { count: sp.count, meeting: sp.kind === "meeting" });
          }
          const changed = new Set([...this.roomPresence.keys(), ...next.keys()]);
          this.roomPresence = next;
          for (const id of changed) this.refreshDoorPlate(id);
        },
      ),
    );
    // Door visibility follows the room's open state for everyone near it.
    this.listeners.own(
      this.net.on(
        "room-open-state",
        (p: { roomId: string; allowAll: boolean; atCapacity: boolean }) => {
          this.roomOpenState.set(p.roomId, { allowAll: p.allowAll, atCapacity: p.atCapacity });
          this.refreshDoor(p.roomId);
          this.refreshDoorPlate(p.roomId);
        },
      ),
    );
    // Authoritative board-seat occupancy: mirror every snapshot so we can refuse a
    // sit onto a taken seat and reconcile an optimistic sit the server rejected.
    this.listeners.own(
      this.net.on<BoardUpdatePayload>(SERVER_EVENTS.boardUpdate, (snap) =>
        this.onBoardUpdate(snap),
      ),
    );
    // A rejected sit rolls back our optimistic local seat — the server picks the
    // winner. `seat-taken`: lost to a simultaneous sitter (or already seated
    // elsewhere). `too-far` (PRD 25.24): the server's authoritative proximity gate
    // refused a sit our anchor wasn't close enough for — defensive only, since an
    // honest client offers the sit at the chair.
    this.listeners.own(
      this.net.on<BoardErrorPayload>(SERVER_EVENTS.boardError, (err) => {
        if (err.reason === "seat-taken" || err.reason === "too-far") this.releaseBoardSeat();
      }),
    );
    this.listeners.own(
      bus.on("do-sit", () => {
        if (this.presenterSeated) this.presenterStand();
        else if (!this.seated && this.currentBoardSeat) this.tryBoardSit();
        else if (!this.seated && this.nearPresenterSeat) this.tryPresenterSit();
        else this.trySit();
      }),
    );
    this.listeners.own(
      bus.on("do-stand", () => {
        if (this.presenterSeated) this.presenterStand();
        else if (this.boardSeated) this.boardStand();
        else this.stand();
      }),
    );
    this.listeners.own(bus.on("portal-enter", () => this.portalIn()));
    this.listeners.own(bus.on("portal-exit", () => this.portalOut()));
    this.listeners.own(bus.on("locate", (p: { id: string }) => this.locate(p.id)));
    this.listeners.own(
      bus.on("move-axis", (p: { x: number; y: number }) => (this.touchAxis = p)),
    );
    this.listeners.own(bus.on("do-interact", () => (this.interactQueued = true)));
    // Speaking rings (PRD 20): the active-speaker set from the shared media seam.
    this.listeners.own(
      bus.on("speaking", (p: { ids: string[] }) => {
        this.speakingIds = new Set(p.ids);
      }),
    );
    // Fullscreen map (PRD 20): capture movement while it is open.
    this.listeners.own(bus.on("map-open", () => (this.mapOpen = true)));
    this.listeners.own(bus.on("map-close", () => (this.mapOpen = false)));
    // Stage live prompt (PRD 17): the HUD returns the player's choice, while a
    // transport failure re-opens the single prompt instead of leaving it stuck.
    this.listeners.own(bus.on("stage-confirm", () => this.applyOnAir({ type: "confirm" })));
    this.listeners.own(bus.on("stage-decline", () => this.applyOnAir({ type: "decline" })));
    this.listeners.own(bus.on("stage-stop", () => this.applyOnAir({ type: "stop" })));
    this.listeners.own(
      bus.on("stage-live-failed", () => this.applyOnAir({ type: "publish-failed" })),
    );
    // Arcade overlay closed → wake the world scene it slept under.
    this.listeners.own(
      bus.on("close-arcade", () => {
        if (this.scene.isSleeping()) this.scene.wake();
      }),
    );
  }

  /** Advance the pure on-air machine and surface its effect on the bus. */
  private applyOnAir(input: OnAirInput) {
    const { state, effect } = stepOnAir(this.onAir, input);
    this.onAir = state;
    const emit: Record<Exclude<OnAirEffect, "none">, string> = {
      "show-prompt": "stage-prompt-show",
      "hide-prompt": "stage-prompt-hide",
      "go-on-air": "stage-on-air",
      "go-off-air": "stage-off-air",
    };
    if (effect !== "none") bus.emit(emit[effect]);
  }

  /** One-time snapshot of map size, terrain + room footprints for the minimap.
   *  Terrain rasterizes the raw Tiled JSON (tilemap cache) through the pure
   *  ui/minimapTerrain module, so the overview shows the actual authored
   *  world — ground, paths, buildings — not an empty box (PRD 12 bug #3). */
  private emitWorldInfo(map: Phaser.Tilemaps.Tilemap) {
    const raw = (
      this.cache.tilemap.get(activeMap().key) as { data?: TiledMapLike } | undefined
    )?.data;
    const terrain = raw ? terrainFromTiledMap(raw) : null;
    // Room footprints are the authored roomBounds rects (parsed into
    // this.roomAreas before this runs) — the same geometry that drives audio
    // zones and room membership — so the HUD maps show the real map layout,
    // never a seat-derived approximation.
    const rooms = this.roomAreas.map((a) => ({
      id: a.roomId,
      x: a.rect.x,
      y: a.rect.y,
      w: a.rect.width,
      h: a.rect.height,
    }));
    // Named areas for the HUD map labels (PRD 20). Hostels are the bounding box of
    // their member rooms; Stage/Arcade come from map geometry. The map consumer
    // resolves id -> display name via AREA_NAMES.
    const roomById = new Map(rooms.map((r) => [r.id, r]));
    const areas: { id: string; x: number; y: number; w: number; h: number }[] = [];
    for (const a of AREA_NAMES) {
      if (!a.rooms || a.rooms.length === 0) continue;
      const rs = a.rooms.flatMap((id) => {
        const r = roomById.get(id);
        return r ? [r] : [];
      });
      if (rs.length === 0) continue;
      const x = Math.min(...rs.map((r) => r.x));
      const y = Math.min(...rs.map((r) => r.y));
      areas.push({
        id: a.id,
        x,
        y,
        w: Math.max(...rs.map((r) => r.x + r.w)) - x,
        h: Math.max(...rs.map((r) => r.y + r.h)) - y,
      });
    }
    if (this.stageZone) {
      areas.push({
        id: "stage",
        x: this.stageZone.x,
        y: this.stageZone.y,
        w: this.stageZone.width,
        h: this.stageZone.height,
      });
    }
    if (this.arcadeZone) {
      areas.push({
        id: "arcade",
        x: this.arcadeZone.x,
        y: this.arcadeZone.y,
        w: this.arcadeZone.width,
        h: this.arcadeZone.height,
      });
    }
    bus.emit("world-info", {
      width: map.widthInPixels,
      height: map.heightInPixels,
      rooms,
      areas,
      terrain,
    });
  }

  /** Briefly pan the camera to a player and pulse their sprite, then resume follow. */
  private locate(id: string) {
    const sprite =
      id === this.net.selfId ? this.player : this.remotes.get(id)?.sprite;
    if (!sprite) return;
    const cam = this.cameras.main;
    cam.stopFollow();
    // Reduced motion (PRD 25.19): cut straight to the target and drop the
    // sprite-scale pulse; still centre on them and resume follow shortly after.
    if (isReducedMotion()) {
      cam.centerOn(sprite.x, sprite.y);
      this.time.delayedCall(1500, () =>
        cam.startFollow(this.player, true, 0.12, 0.12)
      );
      return;
    }
    cam.pan(sprite.x, sprite.y, 450, "Sine.easeInOut");
    this.tweens.add({
      targets: sprite,
      scale: 1.4,
      duration: 180,
      yoyo: true,
      repeat: 2,
    });
    this.time.delayedCall(1500, () =>
      cam.startFollow(this.player, true, 0.12, 0.12)
    );
  }

  private wireChat() {
    this.listeners.own(
      this.net.on("chat", (m: { id: string; text: string }) =>
        this.showChatBubble(m.id, m.text),
      ),
    );
  }

  /** Compact pixel-paper speech bubble floating above whoever spoke. Pure visual. */
  private showChatBubble(id: string, text: string) {
    const sprite =
      id === this.net.selfId ? this.player : this.remotes.get(id)?.sprite;
    if (!sprite) return;

    this.chatBubbles.get(id)?.container.destroy();

    const txt = this.add
      .text(0, 0, text, {
        fontFamily: CANVAS_FONT_FAMILY,
        fontSize: "10px",
        fontStyle: "bold",
        color: "#4c2e1e",
        align: "center",
        wordWrap: { width: 116 },
      })
      .setOrigin(0.5, 0.5);
    const padX = 8,
      padY = 5;
    const w = txt.width + padX * 2;
    const h = txt.height + padY * 2;
    const g = this.add.graphics();
    const left = -w / 2;
    const top = -h / 2;
    // A crisp hard shadow and nested brown/gold paper edges mirror the selected
    // HUD concept. There is deliberately no speaker tab: the in-world nameplate
    // below already identifies the speaker without repeating "You".
    g.fillStyle(0x4c2e1e, 1);
    g.fillRoundedRect(left + 3, top + 3, w, h, 3);
    g.fillTriangle(-4 + 3, h / 2 + 3, 5 + 3, h / 2 + 3, 1 + 3, h / 2 + 9);
    g.fillStyle(0x754525, 1);
    g.fillRoundedRect(left, top, w, h, 3);
    g.fillTriangle(-5, h / 2 - 1, 5, h / 2 - 1, 0, h / 2 + 7);
    g.fillStyle(0xffefbd, 1);
    g.fillRoundedRect(left + 2, top + 2, w - 4, h - 4, 2);
    g.fillTriangle(-3, h / 2 - 2, 3, h / 2 - 2, 0, h / 2 + 4);
    g.lineStyle(1, 0xe0a43b, 1);
    g.strokeRoundedRect(left + 3, top + 3, w - 6, h - 6, 2);

    const offsetY = h / 2 + 9 + 34; // tail tip clears the gold nameplate above the head
    const container = this.add
      .container(sprite.x, sprite.y - offsetY, [g, txt])
      .setDepth(10000);
    this.chatBubbles.set(id, { container, sprite, offsetY, expires: this.time.now + 4500 });
  }

  private updateChatBubbles(time: number) {
    this.chatBubbles.forEach((b, id) => {
      if (!b.sprite.active || time > b.expires) {
        b.container.destroy();
        this.chatBubbles.delete(id);
        return;
      }
      b.container.setPosition(b.sprite.x, b.sprite.y - b.offsetY);
    });
  }

  private addRemote(p: PlayerState) {
    if (this.remotes.has(p.id) || p.id === this.net.selfId) return;
    // Shared with the meeting grid's camera-off tiles (chars.charForPlayer),
    // so the world sprite and the tile avatar can never diverge.
    const char = charForPlayer(p.id);
    const sprite = this.add
      .sprite(p.x, p.y, char, idleFrame(p.dir))
      .setDepth(5);
    const label = this.makeLabel(p.name);
    this.remotes.set(p.id, {
      sprite,
      label,
      tx: p.x,
      ty: p.y,
      dir: p.dir,
      name: p.name,
      char,
    });
  }

  private removeRemote(id: string) {
    const r = this.remotes.get(id);
    if (!r) return;
    r.sprite.destroy();
    r.label.destroy();
    this.remotes.delete(id);
  }

  /**
   * Re-snap an already-tracked remote to an authoritative pose (from an init
   * reconciliation). Unlike a player-moved tick we hard-snap the sprite rather
   * than interpolate — after a recovery gap the old position is meaningless, so
   * sliding across the map would be a lie.
   */
  private resnapRemote(p: PlayerState) {
    const r = this.remotes.get(p.id);
    if (!r) return;
    r.tx = p.x;
    r.ty = p.y;
    r.dir = p.dir;
    r.sprite.setPosition(p.x, p.y);
  }

  private makeLabel(text: string) {
    // Minecraft-style gold nameplate with a dark outline, always above the head.
    return this.add
      .text(0, 0, text, {
        fontFamily: CANVAS_FONT_FAMILY,
        fontSize: "10px",
        fontStyle: "bold",
        color: "#ffd24a",
        stroke: "#16100a",
        strokeThickness: 3,
      })
      .setOrigin(0.5, 1)
      .setDepth(20);
  }

  update(time: number) {
    this.player.setDepth(this.player.y);
    this.handleMovement(time);
    this.keepLockedRoomsClosed();
    this.updateRemotes();
    this.updateLabels();
    this.drawSpeakingRings();
    this.updateChatBubbles(time);
    this.checkZones();
    this.checkRoomMembership();
    this.handleInteractKey();
    this.emitPositions(time);
  }

  private handleMovement(time: number) {
    const body = this.player;
    if (this.seated || this.boardSeated || this.presenterSeated || this.mapOpen || isTyping()) {
      body.setVelocity(0, 0);
      if (!this.seated && !this.boardSeated && !this.presenterSeated) {
        this.player.anims.stop();
        this.player.setFrame(idleFrame(this.dir));
      }
      return;
    }
    const { vx, vy, dir, moving } = movementIntent(
      {
        left: this.cursors.left.isDown || this.wasd.A.isDown,
        right: this.cursors.right.isDown || this.wasd.D.isDown,
        up: this.cursors.up.isDown || this.wasd.W.isDown,
        down: this.cursors.down.isDown || this.wasd.S.isDown,
        run: this.keyShift.isDown,
        touchAxis: this.touchAxis,
      },
      this.dir,
      BASE_SPEED
    );
    body.setVelocity(vx, vy);
    this.dir = dir;

    if (moving) {
      this.player.anims.play(walkAnim(this.avatar, this.dir), true);
    } else {
      this.player.anims.stop();
      this.player.setFrame(idleFrame(this.dir));
    }

    if (moveSendDue(time, this.lastSent)) {
      this.lastSent = time;
      this.net.move(Math.round(body.x), Math.round(body.y), this.dir);
    }
  }

  private updateRemotes() {
    this.remotes.forEach((r) => {
      const step = interpolateStep(
        { x: r.sprite.x, y: r.sprite.y },
        { x: r.tx, y: r.ty }
      );
      r.sprite.x = step.x;
      r.sprite.y = step.y;
      r.sprite.setDepth(r.sprite.y);
      if (step.moving) r.sprite.anims.play(walkAnim(r.char, r.dir), true);
      else {
        r.sprite.anims.stop();
        r.sprite.setFrame(idleFrame(r.dir));
      }
    });
  }

  /** Nameplates above heads; overlapping ones (players standing close) are
   *  stacked by the pure `layoutLabels` so every name stays readable. */
  private updateLabels() {
    const boxes: LabelBox[] = [
      { id: this.net.selfId || "self", x: this.player.x, y: this.player.y - 20, width: this.playerLabel.width },
    ];
    this.remotes.forEach((r, id) => {
      if (r.label.visible) boxes.push({ id, x: r.sprite.x, y: r.sprite.y - 20, width: r.label.width });
    });
    const lift = boxes.length > 1 ? layoutLabels(boxes) : null;
    this.playerLabel
      .setPosition(this.player.x, this.player.y - 20 + (lift?.get(this.net.selfId || "self") ?? 0))
      .setDepth(9999);
    this.remotes.forEach((r, id) =>
      r.label.setPosition(r.sprite.x, r.sprite.y - 20 + (lift?.get(id) ?? 0)).setDepth(9999)
    );
  }

  /** Who is talking, readable at a glance (PRD 20): a pulsing green foot ring
   *  under every active speaker on screen plus a small paper badge with bouncing
   *  sound bars above their nameplate. The pure `speakingRingIds` decides who;
   *  this only draws. */
  private drawSpeakingRings() {
    const present = new Set<string>([this.net.selfId, ...this.remotes.keys()]);
    const rings = speakingRingIds(this.speakingIds, present);
    this.speakingGfx.clear();
    this.speakingBadgeGfx.clear();
    if (rings.size === 0) return;
    const t = this.time.now;
    const pulse = 0.5 + 0.5 * Math.sin(t / 160);
    for (const id of rings) {
      const sprite =
        id === this.net.selfId ? this.player : this.remotes.get(id)?.sprite;
      if (!sprite) continue;
      // Foot ring: a solid inner ring plus a soft pulsing outer one.
      this.speakingGfx.lineStyle(3, 0x7ee787, 0.95);
      this.speakingGfx.strokeEllipse(sprite.x, sprite.y + 8, 34, 16);
      this.speakingGfx.lineStyle(2, 0x7ee787, 0.25 + 0.4 * pulse);
      this.speakingGfx.strokeEllipse(sprite.x, sprite.y + 8, 40 + 6 * pulse, 19 + 3 * pulse);
      // Talking badge above the nameplate (labels sit at y - 20).
      const bx = sprite.x;
      // Sit on top of the nameplate wherever the label layout placed it.
      const label = id === this.net.selfId ? this.playerLabel : this.remotes.get(id)?.label;
      const by = (label?.y ?? sprite.y - 20) - 21;
      const g = this.speakingBadgeGfx;
      g.fillStyle(0x4c2e1e, 1);
      g.fillRoundedRect(bx - 11 + 1, by - 7 + 1, 22, 14, 3);
      g.fillStyle(0xf3e6b2, 1);
      g.lineStyle(1.5, 0x754525, 1);
      g.fillRoundedRect(bx - 11, by - 7, 22, 14, 3);
      g.strokeRoundedRect(bx - 11, by - 7, 22, 14, 3);
      g.fillStyle(0x557f32, 1);
      for (let i = 0; i < 3; i += 1) {
        const h = 3 + 6 * (0.5 + 0.5 * Math.sin(t / 110 + i * 1.7));
        g.fillRect(bx - 6 + i * 5, by + 4 - h, 3, h);
      }
    }
  }

  private checkZones() {
    const fx = this.player.x;
    const fy = this.player.y + 8;

    // Area focus dim (PRD 24): spotlight the named area the player is standing in.
    this.updateAreaDim(fx, fy);

    // doors (PRD 14): approaching an un-entered room knocks — the server admits
    // (empty room / open door) or queues for the admin. Walking away withdraws it.
    const inDoor = findDoor(this.doors, fx, fy);
    const doorId = inDoor ? inDoor.roomId : null;
    if (doorId !== this.currentDoor) {
      const leaving = this.currentDoor;
      this.currentDoor = doorId;
      if (inDoor && !this.enteredRooms.has(inDoor.roomId)) this.knockAt(inDoor);
      else if (leaving) this.net.cancelKnock(leaving);
      if (!inDoor || this.enteredRooms.has(inDoor.roomId)) bus.emit("stop-knocking");
    }

    // interactables
    const nearIa = findNear(this.interactables, fx, fy);
    if (nearIa !== this.currentInteractable) {
      this.currentInteractable = nearIa;
      if (nearIa)
        bus.emit("near-interactable", { id: nearIa.id, label: nearIa.label, type: nearIa.type, payload: nearIa.payload });
      else
        bus.emit("leave-interactable");
    }

    // stage zone (auditorium audience area)
    const nowInStage = inZone(this.stageZone, fx, fy);
    if (nowInStage !== this.inStage) {
      this.inStage = nowInStage;
      if (nowInStage) bus.emit("near-stage");
      else bus.emit("leave-stage");
    }
    // The audience floor still drives auditorium presence/audio, but only the
    // dedicated presenter platform may arm a broadcast prompt.
    const nowInPresenter = inZone(this.presenterZone, fx, fy);
    this.applyOnAir({
      type: "tick",
      onStage: nowInPresenter,
      x: Math.floor(this.player.x),
      y: Math.floor(this.player.y),
      now: this.time.now,
    });

    // presenter zone (podium — emit regardless of seated state)
    if (nowInPresenter !== this.inPresenterSlot) {
      this.inPresenterSlot = nowInPresenter;
      if (nowInPresenter) bus.emit("near-presenter-slot");
      else bus.emit("leave-presenter-slot");
    }

    const nearPresenterSeat =
      !this.seated && !this.boardSeated && !this.presenterSeated &&
      this.presenterSeat !== null && rectContains(this.presenterSeat.rect, fx, fy);
    if (nearPresenterSeat !== this.nearPresenterSeat) {
      this.nearPresenterSeat = nearPresenterSeat;
      bus.emit(nearPresenterSeat ? "near-seat" : "leave-seat");
    }

    // board-table seats (public plaza; ungated by room entry)
    if (!this.boardSeated && !this.seated && !this.presenterSeated) {
      let inBoard: BoardSeat | null = null;
      for (const s of this.boardSeats) if (rectContains(s.rect, fx, fy)) inBoard = s;
      if (inBoard !== this.currentBoardSeat) {
        this.currentBoardSeat = inBoard;
        if (inBoard) this.emitNearBoardSeat(inBoard);
        else bus.emit("leave-board-seat");
      }
    }

    // seats (only matter once room entered)
    if (this.seated || this.boardSeated || this.presenterSeated || this.nearPresenterSeat) return;
    const inSeat = findSeat(this.seats, this.enteredRooms, fx, fy);
    if (inSeat !== this.currentSeat) {
      this.currentSeat = inSeat;
      if (inSeat)
        bus.emit("near-seat", { roomId: inSeat.roomId, seatId: inSeat.seatId });
      else bus.emit("leave-seat");
    }
  }

  /** Knock at a room's door: ask the server to admit, and (in knock mode) show
   *  the "Knocking…" UI. An open door admits silently. */
  private knockAt(door: DoorZone) {
    this.net.knock(door.roomId);
    if (shouldAnnounceKnock(this.roomOpenState.get(door.roomId))) {
      bus.emit("knocking", { roomId: door.roomId, name: door.name });
    }
  }

  /** Hold the player at a door gap until admitted — unless the room is open to
   *  all (allow-all under capacity), in which case they walk straight through. */
  private keepLockedRoomsClosed() {
    const room = findRoomArea(this.roomAreas, this.player.x, this.player.y + 8);
    if (!room) {
      this.lastPublicPosition.set(this.player.x, this.player.y);
      return;
    }
    if (doorPassable(this.enteredRooms.has(room.roomId), this.roomOpenState.get(room.roomId))) return;

    this.player.setPosition(this.lastPublicPosition.x, this.lastPublicPosition.y);
    this.player.setVelocity(0, 0);
  }

  /** Detect a genuine walk-out of the private room the player is currently inside.
   *  The doorway counts as part of the current room: the key modal can only open
   *  while standing in the door zone (outside the room bounds), so `room-entered`
   *  lands while the player is still in the doorway — treating that as "outside"
   *  would exit (and re-lock) the room on the very next frame. */
  private checkRoomMembership() {
    if (!this.currentRoom) return;
    const fx = this.player.x;
    const fy = this.player.y + 8;
    const inOwnDoorway = findDoor(this.doors, fx, fy)?.roomId === this.currentRoom;
    if (!inOwnDoorway && hasExitedRoom(this.roomAreas, this.currentRoom, fx, fy)) {
      this.exitRoom(this.currentRoom);
    }
  }

  /** Player left a private room: free the seat, drop local room state so re-entry
   *  needs the key again, and tell the server to stop routing room traffic to us. */
  private exitRoom(roomId: string) {
    this.currentRoom = null;
    this.enteredRooms.delete(roomId);
    if (this.seated) this.stand();
    this.net.leaveRoom();
    bus.emit("room-left", { roomId });
    // The door reappears unless the room is still open to all.
    this.refreshDoor(roomId);
  }

  /** Reconcile a door sprite with whether this client may currently pass it:
   *  hidden when admitted (entered) or the room is open to all, shown otherwise. */
  private refreshDoor(roomId: string) {
    const door = this.doorSprites.get(roomId);
    if (!door) return;
    const shouldOpen = doorPassable(this.enteredRooms.has(roomId), this.roomOpenState.get(roomId));
    const isOpen = this.openDoors.has(roomId);
    if (shouldOpen && !isOpen) {
      this.openDoors.add(roomId);
      bus.emit("door-open");
      door.play("door-open").once("animationcomplete", () => door.setVisible(false));
    } else if (!shouldOpen && isOpen) {
      this.openDoors.delete(roomId);
      bus.emit("door-close");
      door.setVisible(true);
      door.play("door-close");
    }
  }

  private handleInteractKey() {
    if (isTyping()) {
      this.interactQueued = false;
      return;
    }
    const pressed =
      Phaser.Input.Keyboard.JustDown(this.keyE) || this.interactQueued;
    this.interactQueued = false;
    if (pressed) {
      // Board seats take priority when standing near one (they aren't
      // interactables, so interactAction would otherwise return "sit").
      if (this.boardSeated) {
        this.boardStand();
        return;
      }
      if (this.presenterSeated) {
        this.presenterStand();
        return;
      }
      if (!this.seated && this.nearPresenterSeat && !this.currentInteractable) {
        this.tryPresenterSit();
        return;
      }
      if (!this.seated && this.currentBoardSeat && !this.currentInteractable) {
        this.tryBoardSit();
        return;
      }
      const action = interactAction(this.seated, this.currentInteractable !== null);
      if (action === "stand") this.stand();
      else if (action === "interact" && this.currentInteractable)
        this.triggerInteractable(this.currentInteractable);
      else if (action === "sit") this.trySit();
    }
  }

  private tryBoardSit() {
    const s = this.currentBoardSeat;
    if (this.boardSeated || this.seated || !s) return;
    // Refuse a sit onto a seat the authoritative snapshot shows another player
    // holds. The seat-taken hint stays; the server would reject this sit anyway,
    // so we never optimistically snap onto an occupied chair.
    if (!this.canSitBoardSeat(s)) {
      this.emitNearBoardSeat(s);
      return;
    }
    this.boardSeated = true;
    this.player.setPosition(s.cx, s.cy);
    this.player.setVelocity(0, 0);
    this.dir = s.facing;
    this.player.anims.stop();
    this.player.setFrame(idleFrame(s.facing));
    this.net.boardSit(s.tableId, s.seat);
    bus.emit("board-sat", { tableId: s.tableId, seat: s.seat, game: s.game, label: s.label });
  }

  /** Public auditorium seat: local-only, because the stage is not a private
   * meeting room and therefore has no room/seat row in the backend. */
  private tryPresenterSit() {
    const seat = this.presenterSeat;
    if (
      !canPresenterSit({
        hasSeat: seat !== null,
        seated: this.seated,
        boardSeated: this.boardSeated,
        presenterSeated: this.presenterSeated,
        nearPresenterSeat: this.nearPresenterSeat,
      }) ||
      !seat
    ) {
      return;
    }
    const next = presenterSit();
    this.presenterSeated = next.presenterSeated;
    this.nearPresenterSeat = next.nearPresenterSeat;
    this.player.setPosition(seat.cx, seat.cy);
    this.player.setVelocity(0, 0);
    this.dir = seat.facing;
    this.player.anims.stop();
    this.player.setFrame(idleFrame(seat.facing));
    bus.emit("sat", { roomId: "stage", seatId: 0 });
  }

  private presenterStand() {
    const next = presenterStandFrom(this.presenterSeated);
    if (!next) return;
    this.presenterSeated = next.presenterSeated;
    this.player.y += 18;
    bus.emit("stood");
  }

  private boardStand() {
    if (!this.boardSeated) return;
    this.net.boardStand();
    this.releaseBoardSeat();
  }

  /** True when the local player may take a board seat per the latest snapshot
   *  (unknown occupancy is optimistic — the server still validates authoritatively). */
  private canSitBoardSeat(s: BoardSeat): boolean {
    const occ = this.boardOccupants.get(s.tableId);
    return !occ || canTakeBoardSeat(occ, s.seat, this.net.selfId);
  }

  /** Emit `near-board-seat`, stamping whether the seat is occupied by someone else
   *  so the hint offers "play" only on a takeable seat. */
  private emitNearBoardSeat(s: BoardSeat) {
    bus.emit("near-board-seat", {
      tableId: s.tableId,
      seat: s.seat,
      game: s.game,
      label: s.label,
      occupied: !this.canSitBoardSeat(s),
    });
  }

  /** Mirror an authoritative board snapshot: refresh occupancy, keep the sit hint
   *  live, and roll back an optimistic local seat the server did not grant us. */
  private onBoardUpdate(snap: BoardUpdatePayload) {
    const occ = boardSeatOccupants(snap);
    this.boardOccupants.set(snap.tableId, occ);
    const s = this.currentBoardSeat;
    if (!s || s.tableId !== snap.tableId) return;
    // We optimistically took this seat but the authoritative snapshot hands it to
    // someone else (lost race) — stand back up locally.
    if (this.boardSeated && occ[s.seat] !== null && occ[s.seat] !== this.net.selfId) {
      this.releaseBoardSeat();
      return;
    }
    if (!this.boardSeated) this.emitNearBoardSeat(s);
  }

  /** Roll back the local board seat (optimistic-sit reversal or a real stand):
   *  step off the chair and reset UI. Does NOT emit a `board-stand` to the server
   *  (a rejected sit was never granted; a genuine stand sends it before calling us). */
  private releaseBoardSeat() {
    if (!this.boardSeated) return;
    this.boardSeated = false;
    this.player.y += 18;
    bus.emit("board-stood");
    // Refresh the hint for the seat we're still standing on (now "seat taken").
    if (this.currentBoardSeat) this.emitNearBoardSeat(this.currentBoardSeat);
  }

  private triggerInteractable(ia: InteractableDef) {
    if (ia.type === "portal") {
      const tx = Number(ia.payload.targetX);
      const ty = Number(ia.payload.targetY);
      if (!isNaN(tx) && !isNaN(ty)) this.player.setPosition(tx, ty);
    } else if (ia.type === "arcade") {
      // Fail closed: only a canonical ARCADE_GAMES id may open the overlay.
      // The scene sleeps here and ONLY close-arcade wakes it, so emitting (and
      // sleeping) for a payload the app shell would ignore would freeze the
      // world permanently. Validation lives in the pure arcadeOpenPayload
      // (interactables.ts) with its own tests; App re-checks as defense in depth.
      const open = arcadeOpenPayload(ia);
      if (!open) {
        console.warn(`arcade cabinet "${ia.id}" has an unknown game id — ignoring`, ia.payload);
        return;
      }
      // Freeze the world under the overlay (same sleep pattern as meetings);
      // React owns the game. close-arcade wakes us (wired in create()).
      bus.emit("open-arcade", open);
      if (!this.scene.isSleeping()) this.scene.sleep();
    } else {
      bus.emit("open-interactable", { type: ia.type, label: ia.label, payload: ia.payload });
    }
  }

  private trySit() {
    const s = this.currentSeat;
    const t = seatTransition(this.seated, "sit", s !== null);
    if (t.effect !== "sit" || !s) return;
    this.seated = t.seated;
    this.player.setPosition(s.cx, s.cy);
    this.player.setVelocity(0, 0);
    this.dir = s.facing;
    this.player.anims.stop();
    this.player.setFrame(idleFrame(s.facing));
    this.net.sit(s.roomId, s.seatId);
    bus.emit("sat", { roomId: s.roomId, seatId: s.seatId });
  }

  private stand() {
    const t = seatTransition(this.seated, "stand", this.currentSeat !== null);
    if (t.effect !== "stand") return;
    this.seated = t.seated;
    this.player.y += 18;
    this.net.stand();
    bus.emit("stood");
  }

  /**
   * Portal Phase A (PRD 10): camera punch-in toward the table,
   * then capture ONE frame at the portal peak for the meeting backdrop, emit
   * `portal-phase-a-done` for the React handoff (game/portalHandoff.ts), and
   * sleep the scene — the render loop stays off for the whole meeting, and
   * with `update()` stopped, socket movement emission pauses with it (the
   * Socket.IO transport's own heartbeat keeps the connection alive).
   */
  private portalIn() {
    if (this.scene.isSleeping()) return;
    const cam = this.cameras.main;
    // Reduced motion (PRD 25.19): skip the pan/fade/zoom cinematic movement but
    // NEVER skip the handoff — Phase A must still capture the backdrop, emit
    // `portal-phase-a-done`, and sleep the scene. We only replace the animated
    // camera punch-in with an instant cut (state transition preserved).
    const reduced = isReducedMotion();
    cam.stopFollow();
    // No fade-to-black: the React portal ring charges over the zoom at the
    // seat, and the captured frame stays bright enough to read as the room
    // behind the meeting (the overlay derives its own blurred, dimmed copy).
    if (!reduced) cam.pan(this.player.x, this.player.y, PORTAL_MS, "Sine.easeInOut");
    // All Phase A wiring (which gate guards which effect, and in what order)
    // lives in runPortalCinematic; the scene only supplies real Phaser effects.
    runPortalCinematic(
      {
        get: () => this.cinematic,
        set: (state) => {
          this.cinematic = state;
        },
      },
      {
        // Forced, so it interrupts a still-running portal-out pull-back
        // (reduced motion: instant cut, then the same snapshot/emit/sleep).
        startZoom: (onZoomComplete) =>
          startPortalZoom(cam, ZOOM * PORTAL_ZOOM_FACTOR, PORTAL_MS, reduced, onZoomComplete),
        // Copy the peak frame canvas→canvas right after the next render, while
        // the WebGL drawing buffer is still valid. This replaces
        // renderer.snapshot (readPixels + PNG encode + image decode: a ~35ms
        // main-thread stall mid-cinematic) with a GPU-side blit.
        captureSnapshot: (onResult) => {
          this.game.events.once(Phaser.Core.Events.POST_RENDER, () => onResult(this.copyFrame()));
        },
        scheduleTimeout: (onTimeout) => {
          this.time.delayedCall(SNAPSHOT_TIMEOUT_MS, onTimeout);
        },
        emitDone: (image: HTMLCanvasElement | null) => bus.emit("portal-phase-a-done", { image }),
        sleep: () => this.scene.sleep(),
      },
    );
  }

  /** A copy of the game canvas as last rendered, or null if it can't be read. */
  private copyFrame(): HTMLCanvasElement | null {
    const src = this.game.canvas;
    try {
      const copy = document.createElement("canvas");
      copy.width = src.width;
      copy.height = src.height;
      const ctx = copy.getContext("2d", { alpha: false });
      if (!ctx) return null;
      ctx.drawImage(src, 0, 0);
      return copy;
    } catch {
      return null;
    }
  }

  /**
   * Portal-out: invalidate any in-flight Phase A and wake the render loop NOW —
   * the overlay is already gone (App unmounts it on the Leave frame), so the
   * world must be live and controllable on the very next frame. The flourish
   * (a short camera settle + one expanding ring at the player, ≤180ms) never
   * gates input, media or the server stand; reduced motion is a hard cut.
   */
  private portalOut() {
    this.cinematic = cancelPortal(this.cinematic);
    // ALWAYS queue the wake, never gate it on isSleeping(). Phaser applies
    // scene.sleep()/wake() on its next update, in FIFO order: when Phase A has
    // just queued its sleep, the scene still reads as awake here. A skipped
    // wake would let that sleep land after the overlay is gone, freezing the
    // world. Waking an awake scene is a no-op (nothing listens for WAKE).
    this.scene.wake();
    const cam = this.cameras.main;
    cam.resetFX();
    cam.zoomEffect.reset();
    cam.centerOn(this.player.x, this.player.y);
    cam.startFollow(this.player, true, 0.12, 0.12);
    const flourish = portalExitFlourish(ZOOM, isReducedMotion());
    if (!flourish) {
      cam.setZoom(ZOOM);
      return;
    }
    cam.setZoom(flourish.fromZoom);
    cam.zoomTo(flourish.toZoom, flourish.durationMs, "Cubic.easeOut", true);
    // One ring drawn once, then only its transform/alpha tween — no per-frame
    // redraw. Destroyed when the tween ends.
    const ring = this.add.graphics({ x: this.player.x, y: this.player.y });
    ring.lineStyle(2, 0x7c5cff, 0.9).strokeCircle(0, 0, 14);
    ring.lineStyle(1, 0x38d0ff, 0.8).strokeCircle(0, 0, 11);
    ring.setDepth(this.player.depth + 1);
    this.tweens.add({
      targets: ring,
      scale: { from: 0.6, to: 2.2 },
      alpha: { from: 1, to: 0 },
      duration: flourish.durationMs,
      ease: "Cubic.easeOut",
      onComplete: () => ring.destroy(),
    });
  }

  private emitPositions(time: number) {
    if (!positionsEmitDue(time, this.lastTick)) return;
    this.lastTick = time;
    const cam = this.cameras.main;
    const toScreen = (wx: number, wy: number) => ({
      sx: (wx - cam.worldView.x) * cam.zoom,
      sy: (wy - cam.worldView.y) * cam.zoom,
    });
    // Zone is sampled at the feet point (y + 8) so audio-zone membership matches
    // the room-entry detection above (findRoomArea uses the same offset). Each
    // client derives every player's zone locally from broadcast positions — no
    // wire-format change, no per-frame network traffic.
    const players = [
      {
        id: this.net.selfId,
        self: true,
        // `name` (bus-only, PRD 20) powers the fullscreen-map hover labels.
        name: "You",
        x: this.player.x,
        y: this.player.y,
        zone: zoneAt(this.roomAreas, this.player.x, this.player.y + 8),
        ...toScreen(this.player.x, this.player.y),
      },
      ...[...this.remotes].map(([id, r]) => ({
        id,
        self: false,
        name: r.name,
        x: r.sprite.x,
        y: r.sprite.y,
        zone: zoneAt(this.roomAreas, r.sprite.x, r.sprite.y + 8),
        ...toScreen(r.sprite.x, r.sprite.y),
      })),
    ];
    bus.emit("positions", { players, seated: this.seated || this.presenterSeated });
  }
}

/**
 * Rectangle from a Tiled object. Tiled types x/y/width/height as optional, but
 * rectangle objects always carry them; default to 0 (or the caller's fallback
 * dimensions) so a malformed object degrades gracefully instead of asserting.
 */
function rectOf(
  o: Phaser.Types.Tilemaps.TiledObject,
  dw = 0,
  dh = 0
): Phaser.Geom.Rectangle {
  return new Phaser.Geom.Rectangle(o.x ?? 0, o.y ?? 0, o.width || dw, o.height || dh);
}

function prop(o: Phaser.Types.Tilemaps.TiledObject, name: string): string | undefined {
  const p = (o.properties as { name: string; value: unknown }[] | undefined)?.find(
    (x) => x.name === name
  );
  return p ? String(p.value) : undefined;
}

/** True when a DOM text field (chat, key modal) is focused — game input pauses. */
function isTyping(): boolean {
  const el = document.activeElement as HTMLElement | null;
  if (!el) return false;
  return (
    el.tagName === "INPUT" ||
    el.tagName === "TEXTAREA" ||
    el.isContentEditable === true
  );
}
