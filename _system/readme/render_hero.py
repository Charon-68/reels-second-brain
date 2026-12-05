"""Render the README hero: the vault's real idea graph, rotating in 3D.

Reads Concepts/ Tools/ Techniques/ Ideas/, links them by their [[wikilinks]],
lays them out with a small 3D force simulation and renders a seamless loop.

    ~/.reels-brain/venv/bin/python _system/readme/render_hero.py
"""
from __future__ import annotations

import math
import re
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parents[2]
OUT = Path(__file__).resolve().parent / "assets"
GROUPS = {"Concepts": (110, 168, 254), "Tools": (74, 222, 128),
          "Techniques": (251, 191, 36), "Ideas": (192, 132, 252)}
W, H, SS = 960, 480, 2            # output size, supersampling
FRAMES, MS = 84, 70               # 84 frames x 70 ms = 5.9 s loop
FONT = "/System/Library/Fonts/Avenir Next.ttc"


def load_graph():
    names, group = [], {}
    for g in GROUPS:
        for p in sorted((ROOT / g).glob("*.md")):
            names.append(p.stem)
            group[p.stem] = g
    idx = {n: i for i, n in enumerate(names)}
    edges = set()
    for g in GROUPS:
        for p in (ROOT / g).glob("*.md"):
            for link in re.findall(r"\[\[([^\]|#]+)", p.read_text(encoding="utf-8")):
                if link in idx and link != p.stem:
                    edges.add(tuple(sorted((idx[p.stem], idx[link]))))
    return names, [group[n] for n in names], sorted(edges)


def layout(n, edges, steps=900, seed=7):
    rng = np.random.default_rng(seed)
    pos = rng.normal(size=(n, 3))
    E = np.array(edges) if edges else np.zeros((0, 2), int)
    for step in range(steps):
        d = pos[:, None, :] - pos[None, :, :]
        dist2 = (d ** 2).sum(-1) + 1e-3
        force = (d / dist2[..., None] ** 1.5).sum(1) * 0.9            # repulsion
        if len(E):
            v = pos[E[:, 1]] - pos[E[:, 0]]
            np.add.at(force, E[:, 0], v * 0.25)                        # springs
            np.add.at(force, E[:, 1], -v * 0.25)
        force -= pos * 0.05                                            # gravity
        pos += np.clip(force, -0.3, 0.3) * (0.12 * (1 - step / steps) + 0.01)
    pos -= pos.mean(0)
    return pos / np.percentile(np.linalg.norm(pos, axis=1), 95)


def background():
    y, x = np.mgrid[0:H * SS, 0:W * SS].astype(np.float32)
    x /= W * SS
    y /= H * SS
    img = np.zeros((H * SS, W * SS, 3), np.float32) + np.array([14, 16, 20], np.float32)
    for cx, cy, r, col, a in [(0.25, 0.15, 0.55, (110, 168, 254), 0.10),
                              (0.80, 0.85, 0.60, (192, 132, 252), 0.13),
                              (0.62, 0.45, 0.35, (139, 124, 246), 0.07)]:
        g = np.exp(-(((x - cx) * 2) ** 2 + (y - cy) ** 2 * 1.2) / (r * r))
        img += g[..., None] * np.array(col, np.float32) * a
    return Image.fromarray(np.clip(img, 0, 255).astype(np.uint8)).convert("RGBA")


def sphere_sprite(col, size=96):
    """Lit sphere (light from top-left) as an RGBA sprite."""
    y, x = np.mgrid[0:size, 0:size].astype(np.float32)
    x = (x - size / 2 + 0.5) / (size / 2)
    y = (y - size / 2 + 0.5) / (size / 2)
    r2 = x * x + y * y
    z = np.sqrt(np.clip(1 - r2, 0, 1))
    light = np.array([-0.45, -0.55, 0.70])
    light /= np.linalg.norm(light)
    lam = np.clip(x * light[0] + y * light[1] + z * light[2], 0, 1)
    spec = np.clip(lam, 0, 1) ** 24
    c = np.array(col, np.float32)
    rgb = c * (0.38 + 0.72 * lam[..., None]) + 255 * 0.55 * spec[..., None]
    alpha = np.clip((1 - np.sqrt(r2)) * size / 2, 0, 1) * 255
    img = np.dstack([np.clip(rgb, 0, 255), alpha]).astype(np.uint8)
    return Image.fromarray(img, "RGBA")


def gradient_text(text, font, colors):
    tw, th = font.getbbox(text)[2:]
    mask = Image.new("L", (tw, th + 10), 0)
    ImageDraw.Draw(mask).text((0, 0), text, font=font, fill=255)
    grad = Image.new("RGBA", mask.size)
    gd = ImageDraw.Draw(grad)
    for i in range(tw):
        t = i / max(tw - 1, 1)
        seg = min(int(t * (len(colors) - 1)), len(colors) - 2)
        u = t * (len(colors) - 1) - seg
        c = tuple(int(colors[seg][k] + (colors[seg + 1][k] - colors[seg][k]) * u) for k in range(3))
        gd.line([(i, 0), (i, mask.size[1])], fill=c + (255,))
    grad.putalpha(mask)
    return grad


def main():
    names, groups, edges = load_graph()
    n = len(names)
    pos = layout(n, edges)
    deg = np.zeros(n)
    for a, b in edges:
        deg[a] += 1
        deg[b] += 1
    labelled = list(np.argsort(-deg)[:9])
    sprites = {g: sphere_sprite(c) for g, c in GROUPS.items()}

    bg = background()
    f_title = ImageFont.truetype(FONT, 50 * SS, index=0)
    f_tag = ImageFont.truetype(FONT, 16 * SS, index=5)
    f_small = ImageFont.truetype(FONT, 12 * SS, index=2)
    f_label = ImageFont.truetype(FONT, 11 * SS, index=2)

    # static overlay: title, tagline, legend, stats
    over = Image.new("RGBA", bg.size, (0, 0, 0, 0))
    title = gradient_text("Second Brain", f_title, [(244, 242, 255), (183, 173, 255), (139, 124, 246), (236, 72, 153)])
    over.alpha_composite(title, (44 * SS, 150 * SS))
    od = ImageDraw.Draw(over)
    od.text((46 * SS, 222 * SS), "Saved Reels, turned into a living map of ideas.", font=f_tag, fill=(170, 178, 194, 255))
    y = 268 * SS
    x = 46 * SS
    for g, col in GROUPS.items():
        od.ellipse([x, y + 4 * SS, x + 9 * SS, y + 13 * SS], fill=col + (255,))
        od.text((x + 15 * SS, y), g, font=f_small, fill=(205, 210, 222, 255))
        x += (int(f_small.getlength(g)) + 34 * SS)
    stats = f"{n} ideas  ·  {len(edges)} links  ·  local-first  ·  no API keys"
    od.text((46 * SS, 300 * SS), stats, font=f_small, fill=(120, 128, 145, 255))

    cx, cy, scale = W * SS * 0.69, H * SS * 0.5, H * SS * 0.43
    tilt = 0.38
    frames = []
    for f in range(FRAMES):
        th = 2 * math.pi * f / FRAMES
        ry = np.array([[math.cos(th), 0, math.sin(th)], [0, 1, 0], [-math.sin(th), 0, math.cos(th)]])
        rx = np.array([[1, 0, 0], [0, math.cos(tilt), -math.sin(tilt)], [0, math.sin(tilt), math.cos(tilt)]])
        p = pos @ ry.T @ rx.T
        persp = 3.2 / (3.2 - p[:, 2])
        sx = cx + p[:, 0] * scale * persp
        sy = cy + p[:, 1] * scale * persp
        depth = (p[:, 2] + 1.3) / 2.6                       # 0 far .. 1 near

        lines = Image.new("RGBA", bg.size, (0, 0, 0, 0))
        ld = ImageDraw.Draw(lines)
        for a, b in edges:
            dd = (depth[a] + depth[b]) / 2
            ld.line([sx[a], sy[a], sx[b], sy[b]], fill=(170, 180, 215, int(30 + 70 * dd)), width=int(1.2 * SS))

        dots = Image.new("RGBA", bg.size, (0, 0, 0, 0))
        glow = Image.new("RGBA", bg.size, (0, 0, 0, 0))
        dd_, gd = ImageDraw.Draw(dots), ImageDraw.Draw(glow)
        placed = []
        for i in np.argsort(p[:, 2]):
            col = GROUPS[groups[i]]
            r = (3.4 + 1.6 * math.sqrt(deg[i])) * SS * persp[i]
            gd.ellipse([sx[i] - r * 2.6, sy[i] - r * 2.6, sx[i] + r * 2.6, sy[i] + r * 2.6],
                       fill=col + (int(75 * depth[i]),))
            s = max(2, int(r * 2))
            sp = sprites[groups[i]].resize((s, s), Image.LANCZOS)
            if depth[i] < 0.999:                                   # depth fog
                a = sp.getchannel("A").point(lambda v, k=0.45 + 0.55 * depth[i]: int(v * k))
                sp.putalpha(a)
            dots.alpha_composite(sp, (int(sx[i] - s / 2), int(sy[i] - s / 2)))
        for i in sorted(labelled, key=lambda k: -p[k, 2]):            # nearest first
            if depth[i] <= 0.45:
                continue
            r = (3.4 + 1.6 * math.sqrt(deg[i])) * SS * persp[i]
            x0, y0 = sx[i] + r + 5 * SS, sy[i] - 8 * SS
            box = (x0, y0, x0 + f_label.getlength(names[i]), y0 + 16 * SS)
            if any(not (box[2] < b[0] or box[0] > b[2] or box[3] < b[1] or box[1] > b[3]) for b in placed):
                continue
            placed.append(box)
            la = int(255 * min(1, (depth[i] - 0.45) / 0.3))
            dd_.text((x0, y0), names[i], font=f_label, fill=(226, 230, 240, la))

        frame = bg.copy()
        frame.alpha_composite(glow.filter(ImageFilter.GaussianBlur(9 * SS)))
        frame.alpha_composite(lines)
        frame.alpha_composite(dots)
        frame.alpha_composite(over)
        frames.append(frame.resize((W, H), Image.LANCZOS).convert("RGB"))

    OUT.mkdir(parents=True, exist_ok=True)
    frames[0].save(OUT / "hero.png", optimize=True)          # static fallback
    frames[0].save(OUT / "hero.webp", save_all=True, append_images=frames[1:], duration=MS,
                   loop=0, quality=82, method=6)
    print(f"{n} nodes, {len(edges)} edges -> {OUT/'hero.webp'} "
          f"({(OUT/'hero.webp').stat().st_size/1e6:.1f} MB)")


if __name__ == "__main__":
    main()
