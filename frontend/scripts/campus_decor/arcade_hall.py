"""Game Arcade hall — Arcade 3.0 art pass (the "go big" rebuild).

The hall (interior x=68..104, y=95..111) holds, and only holds:
  · seven upright cabinets on the north wall (authored by gen_campus.py from
    its ARCADE_CABINETS list — this module never places them),
  · a prize corner in the NE: two claw machines + a wall-hung neon sign,
  · a snack point on the east wall (vending shelf + cooler),
  · two board-table blocks (SW + SE, four two-player tables) on parquet mats,
  · a corner plant in each south corner.
The centre is deliberately open spectator floor.

Geometry it has to live with (all frozen by gen_campus):
  interior  x=68..104, y=95..111      door gap  x=78-81 on the north wall (y=94)
  cabinets  anchors x=70,73,76 | 83,86,89,92 at y=96 (32x48 art, rows 95-97);
            interactables cover x..x+1, y=96-99
  board     SW tables (72,102)+(72,105), seats x=70/74
            SE tables (96,102)+(96,105), seats x=94/98

Walkability rules the placement below obeys (player body is 18px; tiles are 16px,
so every lane must be >=2 tiles):
  · cols 78-81 stay free of solid bodies — door spine from the threshold south
  · rows 98-99 (the red-tile cabinet runner) stay clear along the whole hall
    (play stance for every cabinet + the e2e corridor)
  · the board blocks carry no props; they are approached from the open centre
  · every solid sits flush to a wall; nothing solid stands in open floor

Floor note: gen_campus builds the arcade shell AFTER the district floor phase,
so anything painted in phase='floor' would be overwritten. Floors are
therefore painted at the start of phase='furniture' (still only ground tiles —
never walls / seats / interactables).
"""

AH_X0, AH_Y0, AH_X1, AH_Y1 = 68, 95, 104, 111  # interior, inclusive


def decorate(ctx, phase: str) -> None:
    if phase == "floor":
        # Nothing: gen_campus builds the arcade shell after this phase and would
        # overwrite anything painted here. The floor is painted in 'furniture'.
        pass
    elif phase == "furniture":
        _paint_floor(ctx)  # must re-run — see module docstring
        _furnish(ctx)
    else:
        raise ValueError(f"arcade_hall: unknown phase {phase!r}")


def _paint_floor(ctx) -> None:
    # Charcoal arcade carpet wall-to-wall; a red quarry-tile runner marks the
    # cabinet play strip and the entrance; parquet mats mark both board blocks.
    ctx.fill_pattern(AH_X0, AH_Y0, AH_X1, AH_Y1, ctx.FLOOR_CARPET)
    ctx.fill_pattern(AH_X0, 98, AH_X1, 99, ctx.FLOOR_BRICK)  # cabinet runner
    ctx.fill_pattern(78, 94, 81, 97, ctx.FLOOR_BRICK)  # threshold + door spine
    ctx.fill_pattern(69, 101, 75, 106, ctx.FLOOR_PARQUET)  # SW board mat
    ctx.fill_pattern(93, 101, 99, 106, ctx.FLOOR_PARQUET)  # SE board mat


def _furnish(ctx) -> None:
    # Cols 78-81 never solid. Rows 98-99 never solid.

    # ── Prize corner (NE): neon sign on the north wall + two claw machines ──
    ctx.furn("f_arcade_neon", 96, 95, False)  # wall-hung, spans x=95-97
    ctx.furn("f_arcade_claw", 100, 96, True)
    ctx.furn("f_arcade_claw_teal", 103, 96, True)

    # ── Snack point (east wall) ──────────────────────────────────────────
    ctx.furn("f_lz_vending_shelf", 103, 101, True)
    ctx.furn("f_lz_fridge", 104, 103, True)

    # ── Corner plants (south wall) ───────────────────────────────────────
    ctx.furn("f_lz_plant", 69, 110, True)
    ctx.furn("f_lz_plant", 103, 110, True)
