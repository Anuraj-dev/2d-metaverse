#!/usr/bin/env python3
"""Generate the Arcade 3.0 cabinet furniture sprites.

Original pixel art authored for this project — a 32x48 upright arcade cabinet
seen front-on with a hint of top face (the same 3/4 view as the campus
furniture), one variant per game. Every cabinet shares the body (dark shell,
neon T-molding, control panel with stick + buttons, lit coin door, kick plate)
and differs in its lit marquee colours and a tiny screen scene of its game.
Cohesive with the 16/32px Pipoya-family props; NOT derived from any pack.

Writes: public/assets/furniture/arcade_<game>.png for every cabinet in
GAMES below (must match @metaverse/shared ARCADE_GAMES), plus the hall
dressing: arcade_claw / arcade_claw_teal (claw machines) and arcade_neon (a
wall-hung "ARCADE" neon sign).
Run:  python3 scripts/gen_arcade_sprites.py
"""
import os

from PIL import Image

HERE = os.path.dirname(os.path.abspath(__file__))
OUT = os.path.join(HERE, "..", "public", "assets", "furniture")

W, H = 32, 48
CLEAR = (0, 0, 0, 0)


def hexc(h: str, a: int = 255):
    h = h.lstrip("#")
    return (int(h[0:2], 16), int(h[2:4], 16), int(h[4:6], 16), a)


def shade(c, f: float):
    return (max(0, min(255, int(c[0] * f))), max(0, min(255, int(c[1] * f))),
            max(0, min(255, int(c[2] * f))), c[3])


OUTLINE = hexc("#0b0c14")
SHELL = hexc("#1d2133")
SHELL_HI = hexc("#2b3150")
SHELL_LO = hexc("#141726")
PANEL_TOP = hexc("#3a4160")
PANEL_FRONT = hexc("#262b44")
SCREEN = hexc("#05060c")
WHITE = hexc("#ffffff")
SHADOW = (0, 0, 0, 70)


def px(img, x, y, c):
    if 0 <= x < img.width and 0 <= y < img.height and c is not None:
        img.putpixel((x, y), c)


def rect(img, x0, y0, x1, y1, c):
    for y in range(y0, y1 + 1):
        for x in range(x0, x1 + 1):
            px(img, x, y, c)


# ── Screen scenes (drawn into the 18x12 screen at x 7..24, y 13..24) ─────────
SX0, SY0, SX1, SY1 = 7, 13, 24, 24


def scene_snake(img, p, s):
    rect(img, SX0, SY0, SX1, SY1, hexc("#062118"))
    body = [(9, 22), (10, 22), (11, 22), (12, 22), (12, 21), (12, 20), (13, 20), (14, 20),
            (15, 20), (16, 20), (16, 19), (16, 18), (17, 18), (18, 18)]
    for (x, y) in body:
        px(img, x, y, p)
    px(img, 19, 18, WHITE)
    px(img, 21, 15, hexc("#ff4f6b"))
    px(img, 21, 14, hexc("#5df2a0"))


def scene_flappy(img, p, s):
    rect(img, SX0, SY0, SX1, SY1, hexc("#5ec8ff"))
    rect(img, SX0, SY1 - 1, SX1, SY1, hexc("#7bc043"))
    for x0 in (13, 21):
        rect(img, x0, SY0, x0 + 1, 15, hexc("#3c8d2f"))
        rect(img, x0, 20, x0 + 1, SY1 - 2, hexc("#3c8d2f"))
    rect(img, 9, 17, 10, 18, p)
    px(img, 11, 17, hexc("#ff7a4f"))
    px(img, 10, 17, WHITE)


def scene_brick(img, p, s):
    rect(img, SX0, SY0, SX1, SY1, hexc("#12021e"))
    rows = [hexc("#ff4fa3"), hexc("#ff7a4f"), hexc("#ffd23f"), hexc("#5df2a0")]
    for i, c in enumerate(rows):
        for x in range(SX0 + 1, SX1, 3):
            rect(img, x, SY0 + 1 + i, x + 1, SY0 + 1 + i, c)
    px(img, 15, 20, WHITE)
    rect(img, 12, SY1 - 1, 17, SY1 - 1, s)


def scene_star(img, p, s):
    rect(img, SX0, SY0, SX1, SY1, hexc("#03040f"))
    for (x, y) in ((8, 14), (20, 16), (11, 19), (23, 22), (17, 13), (9, 23)):
        px(img, x, y, hexc("#8a93a8"))
    for x in (10, 15, 20):
        rect(img, x, 15, x + 1, 15, hexc("#5df2a0"))
        px(img, x, 16, hexc("#5df2a0"))
        px(img, x + 1, 16, hexc("#5df2a0"))
    px(img, 15, 19, p)
    px(img, 15, 18, p)
    rect(img, 14, 22, 16, 22, WHITE)
    px(img, 15, 21, p)
    px(img, 15, 23, s)


def scene_stack(img, p, s):
    rect(img, SX0, SY0, SX1, SY1, hexc("#ff8a5c"))
    rect(img, SX0, SY0, SX1, SY0 + 3, hexc("#6a3fa0"))
    widths = [(11, 20), (11, 19), (12, 19), (12, 18), (13, 18)]
    colors = [hexc("#ffb84f"), hexc("#ff7a4f"), hexc("#ff4fa3"), hexc("#b98cff"), hexc("#4fd8ff")]
    y = SY1
    for (x0, x1), c in zip(widths, colors):
        rect(img, x0, y - 1, x1, y, c)
        y -= 2
    rect(img, 8, SY0 + 4, 12, SY0 + 5, WHITE)


def scene_ttt(img, p, s):
    rect(img, SX0, SY0, SX1, SY1, hexc("#04121a"))
    for x in (12, 18):
        rect(img, x, SY0 + 1, x, SY1 - 1, hexc("#2b6f8f"))
    for y in (16, 20):
        rect(img, SX0 + 2, y, SX1 - 2, y, hexc("#2b6f8f"))
    for (cx, cy) in ((10, 14), (15, 18), (21, 22)):
        px(img, cx - 1, cy - 1, p)
        px(img, cx + 1, cy - 1, p)
        px(img, cx, cy, p)
        px(img, cx - 1, cy + 1, p)
        px(img, cx + 1, cy + 1, p)
    for (cx, cy) in ((15, 14), (21, 18)):
        rect(img, cx - 1, cy - 1, cx + 1, cy + 1, s)
        px(img, cx, cy, hexc("#04121a"))


def scene_c4(img, p, s):
    rect(img, SX0, SY0, SX1, SY1, hexc("#0d0a24"))
    rect(img, SX0 + 1, SY0 + 1, SX1 - 1, SY1, hexc("#2a4dd6"))
    discs = {(0, 4): p, (1, 4): s, (2, 4): p, (2, 3): s, (3, 4): s, (3, 3): p, (3, 2): p, (4, 4): s}
    for col in range(6):
        for row in range(5):
            x = SX0 + 2 + col * 3
            y = SY0 + 2 + row * 2
            c = discs.get((col, row), hexc("#0d0a24"))
            rect(img, x, y, x + 1, y, c)


# game id → (marquee primary, secondary, screen scene)
GAMES = {
    "snake": ("#5df2a0", "#c7ff6b", scene_snake),
    "flappy": ("#ffd23f", "#7fdcff", scene_flappy),
    "brick-blitz": ("#ff4fa3", "#4fd8ff", scene_brick),
    "star-sentry": ("#4fd8ff", "#ff6b4f", scene_star),
    "sky-stack": ("#ffb84f", "#b98cff", scene_stack),
    "ttt-cpu": ("#7cf7ff", "#ff5ad1", scene_ttt),
    "c4-cpu": ("#ffe14f", "#ff4f6b", scene_c4),
}


def cabinet(primary_hex: str, secondary_hex: str, scene) -> Image.Image:
    p = hexc(primary_hex)
    s = hexc(secondary_hex)
    im = Image.new("RGBA", (W, H), CLEAR)

    # Floor shadow.
    rect(im, 3, 46, 28, 47, SHADOW)

    # Shell silhouette (x 3..28) with outline.
    rect(im, 3, 1, 28, 46, OUTLINE)
    rect(im, 4, 2, 27, 45, SHELL)
    # Top face (3/4 view) + side shading.
    rect(im, 4, 2, 27, 3, SHELL_HI)
    rect(im, 4, 4, 5, 45, SHELL_LO)
    rect(im, 26, 4, 27, 45, SHELL_LO)
    # Neon T-molding down both sides.
    rect(im, 3, 4, 3, 44, shade(p, 0.85))
    rect(im, 28, 4, 28, 44, shade(p, 0.85))

    # Marquee (lit): y 4..10.
    rect(im, 5, 4, 26, 10, OUTLINE)
    rect(im, 6, 5, 25, 9, p)
    rect(im, 6, 5, 25, 5, shade(p, 1.25) if p[0] < 230 else WHITE)
    # Marquee "logo": a bright bar with secondary accents.
    rect(im, 9, 7, 22, 7, WHITE)
    px(im, 8, 7, s)
    px(im, 23, 7, s)
    rect(im, 11, 8, 20, 8, shade(p, 0.7))

    # Bezel + screen: y 11..26.
    rect(im, 5, 11, 26, 26, OUTLINE)
    rect(im, 6, 12, 25, 25, hexc("#0f1120"))
    scene(im, p, s)
    # Screen glare + glow edge.
    px(im, SX0, SY0, (255, 255, 255, 150))
    px(im, SX0 + 1, SY0, (255, 255, 255, 90))
    px(im, SX0, SY0 + 1, (255, 255, 255, 90))

    # Control panel (juts out, wider): y 27..31.
    rect(im, 2, 27, 29, 31, OUTLINE)
    rect(im, 3, 27, 28, 29, PANEL_TOP)
    rect(im, 3, 30, 28, 30, PANEL_FRONT)
    rect(im, 3, 27, 28, 27, shade(PANEL_TOP, 1.25))
    # Joystick (ball in the secondary colour) + three buttons.
    px(im, 8, 28, OUTLINE)
    rect(im, 7, 26, 9, 27, s)
    px(im, 7, 26, shade(s, 1.3) if s[0] < 230 else WHITE)
    for bx, bc in ((15, p), (18, s), (21, WHITE)):
        rect(im, bx, 28, bx + 1, 28, bc)
        rect(im, bx, 29, bx + 1, 29, shade(bc, 0.6))

    # Lower body + coin door: y 32..44.
    rect(im, 6, 32, 25, 44, SHELL)
    rect(im, 11, 34, 20, 41, OUTLINE)
    rect(im, 12, 35, 19, 40, hexc("#2b3150"))
    for cx in (13, 17):
        rect(im, cx, 36, cx + 1, 37, hexc("#ff4f6b"))
        px(im, cx, 36, hexc("#ffb0bd"))
    rect(im, 13, 39, 18, 39, OUTLINE)
    # Side art stripes in the theme colours.
    for y in range(33, 44, 3):
        px(im, 7, y, shade(p, 0.75))
        px(im, 24, y, shade(s, 0.75))

    # Kick plate.
    rect(im, 4, 44, 27, 45, OUTLINE)
    rect(im, 5, 44, 26, 44, shade(SHELL_HI, 0.9))
    return im


# ── Hall dressing: claw machine (32x48, solid) + neon wall sign (48x16) ────────
def claw_machine(trim_hex: str) -> Image.Image:
    t = hexc(trim_hex)
    im = Image.new("RGBA", (W, H), CLEAR)
    rect(im, 3, 46, 28, 47, SHADOW)
    rect(im, 3, 1, 28, 46, OUTLINE)
    # Lit header.
    rect(im, 4, 2, 27, 7, t)
    rect(im, 4, 2, 27, 2, WHITE)
    for x in range(6, 26, 4):
        px(im, x, 5, WHITE)
    # Glass prize box.
    rect(im, 4, 8, 27, 30, hexc("#0e1a2e"))
    rect(im, 5, 9, 26, 29, hexc("#1d3550"))
    # Claw on its gantry.
    rect(im, 5, 10, 26, 10, hexc("#8a93a8"))
    rect(im, 15, 11, 15, 15, hexc("#c9ced9"))
    px(im, 14, 16, hexc("#c9ced9"))
    px(im, 16, 16, hexc("#c9ced9"))
    px(im, 13, 17, hexc("#c9ced9"))
    px(im, 17, 17, hexc("#c9ced9"))
    # Prize pile (plush blobs).
    plush = [hexc("#ff4fa3"), hexc("#ffd23f"), hexc("#5df2a0"), hexc("#4fd8ff"), hexc("#b98cff")]
    spots = [(6, 26), (9, 25), (12, 26), (15, 25), (18, 26), (21, 25), (24, 26),
             (8, 23), (11, 22), (17, 23), (20, 22), (23, 23)]
    for i, (x, y) in enumerate(spots):
        c = plush[i % len(plush)]
        rect(im, x, y, x + 2, y + 2, c)
        px(im, x, y, shade(c, 1.3) if c[0] < 220 else WHITE)
        px(im, x + 1, y + 1, OUTLINE)
    # Glass glare.
    for i in range(5):
        px(im, 6 + i, 12 + i, (255, 255, 255, 70))
    # Control ledge + chute.
    rect(im, 2, 31, 29, 34, OUTLINE)
    rect(im, 3, 31, 28, 33, PANEL_TOP)
    rect(im, 7, 30, 8, 31, hexc("#ff4f6b"))
    rect(im, 20, 32, 25, 33, hexc("#05060c"))
    # Base.
    rect(im, 4, 35, 27, 45, SHELL)
    rect(im, 4, 35, 27, 35, t)
    rect(im, 12, 37, 19, 42, OUTLINE)
    rect(im, 13, 38, 18, 41, hexc("#2b3150"))
    rect(im, 14, 39, 15, 40, hexc("#ff4f6b"))
    rect(im, 4, 44, 27, 45, OUTLINE)
    return im


# 3x5 pixel glyphs for the neon sign.
GLYPHS = {
    "A": ["010", "101", "111", "101", "101"],
    "R": ["110", "101", "110", "101", "101"],
    "C": ["011", "100", "100", "100", "011"],
    "D": ["110", "101", "101", "101", "110"],
    "E": ["111", "100", "110", "100", "111"],
}


def neon_sign(text: str, tube_hex: str, glow_hex: str) -> Image.Image:
    tube = hexc(tube_hex)
    glow = hexc(glow_hex, 110)
    im = Image.new("RGBA", (48, 16), CLEAR)
    # Backboard (wall-hung), with mounting screws.
    rect(im, 1, 2, 46, 14, hexc("#10121c"))
    rect(im, 1, 2, 46, 2, hexc("#262b44"))
    for x in (2, 45):
        px(im, x, 4, hexc("#3a4160"))
        px(im, x, 12, hexc("#3a4160"))
    letters = [GLYPHS[ch] for ch in text]
    width = len(letters) * 4 - 1
    x0 = (48 - width) // 2
    y0 = 5
    # Glow halo first, then the bright tube.
    for li, g in enumerate(letters):
        for gy, row in enumerate(g):
            for gx, bit in enumerate(row):
                if bit == "1":
                    x = x0 + li * 4 + gx
                    y = y0 + gy
                    for dx, dy in ((-1, 0), (1, 0), (0, -1), (0, 1)):
                        if im.getpixel((x + dx, y + dy))[3] == 255 and im.getpixel((x + dx, y + dy)) != tube:
                            im.putpixel((x + dx, y + dy), glow)
    for li, g in enumerate(letters):
        for gy, row in enumerate(g):
            for gx, bit in enumerate(row):
                if bit == "1":
                    px(im, x0 + li * 4 + gx, y0 + gy, tube)
    return im


def main():
    os.makedirs(OUT, exist_ok=True)
    for game, (primary, secondary, scene) in GAMES.items():
        img = cabinet(primary, secondary, scene)
        path = os.path.join(OUT, f"arcade_{game}.png")
        img.save(path)
        print(f"wrote {path} ({os.path.getsize(path)} bytes)")
    extras = {
        "arcade_claw": claw_machine("#ff4fa3"),
        "arcade_claw_teal": claw_machine("#4fd8ff"),
        "arcade_neon": neon_sign("ARCADE", "#ffe0f0", "#ff4fa3"),
    }
    for key, img in extras.items():
        path = os.path.join(OUT, f"{key}.png")
        img.save(path)
        print(f"wrote {path} ({os.path.getsize(path)} bytes)")


if __name__ == "__main__":
    main()
