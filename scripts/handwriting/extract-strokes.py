#!/usr/bin/env python3
"""Turn an outline font into pen strokes in Tegaki's bundle format.

Tegaki ships strokes for 13 fonts, none of them Malayalam. This traces the
centre line of every glyph so Tegaki can write a font it does not ship:

    pip install scikit-image fonttools brotli
    python3 scripts/handwriting/extract-strokes.py font.woff2 out-dir

Writes out-dir/font.ttf (same outlines, uncompressed, for the shaper) and
out-dir/strokes.json (glyph id -> strokes). Stroke order is geometric (left to
right, straight through crossings), not taught letter-formation order. Best on
monoline fonts.
"""
import json
import math
import sys
from multiprocessing import Pool
from pathlib import Path

import numpy as np
from fontTools.pens.basePen import BasePen
from fontTools.ttLib import TTFont
from scipy import ndimage
from skimage.draw import polygon
from skimage.measure import approximate_polygon
from skimage.morphology import skeletonize

PX_PER_EM = 400
PAD = 6
SPEED = 1.9  # em per second, close to Tegaki's bundled fonts
LIFT = 0.12  # seconds between strokes
NEIGHBOURS = [(-1, -1), (-1, 0), (-1, 1), (0, -1), (0, 1), (1, -1), (1, 0), (1, 1)]


class FlattenPen(BasePen):
    def __init__(self, glyphs):
        super().__init__(glyphs)
        self.contours = []

    def _moveTo(self, p):
        self.contours.append([p])

    def _lineTo(self, p):
        self.contours[-1].append(p)

    def _curveToOne(self, a, b, c):
        p = self.contours[-1][-1]
        for i in range(1, 13):
            t = i / 12
            u = 1 - t
            self.contours[-1].append(tuple(
                u**3 * p[k] + 3 * u * u * t * a[k] + 3 * u * t * t * b[k] + t**3 * c[k] for k in (0, 1)))


def rasterize(contours, scale):
    pts = np.concatenate([np.array(c) for c in contours])
    x0, y1 = pts[:, 0].min(), pts[:, 1].max()
    size = np.ceil((pts.max(0) - pts.min(0)) * scale).astype(int) + 2 * PAD + 1
    winding = np.zeros((size[1], size[0]), int)
    for contour in contours:
        c = np.array(contour)
        x, y = (c[:, 0] - x0) * scale + PAD, (y1 - c[:, 1]) * scale + PAD
        area = np.sum(x * np.roll(y, -1) - y * np.roll(x, -1))
        rr, cc = polygon(y, x, winding.shape)
        winding[rr, cc] += 1 if area > 0 else -1
    # pixel (row, col) -> font units, y down from the baseline as Tegaki stores it
    return winding != 0, lambda r, c: ((c - PAD) / scale + x0, (r - PAD) / scale - y1)


def trace(skel):
    """Skeleton -> (edges as pixel lists, node id at each end)."""
    pix = set(zip(*np.nonzero(skel)))
    near = {p: [q for d in NEIGHBOURS if (q := (p[0] + d[0], p[1] + d[1])) in pix] for p in pix}
    junction = np.zeros_like(skel, int)
    for p, n in near.items():
        if len(n) > 2:
            junction[p] = 1
    labels, _ = ndimage.label(junction, structure=np.ones((3, 3)))
    edges, seen = [], set()

    def node(p):
        return int(labels[p])  # 0 = free end

    def walk(start, first):
        path, prev, cur = [start, first], start, first
        while not labels[cur] and cur not in seen:
            seen.add(cur)
            nxt = [q for q in near[cur] if q != prev and q not in path[-3:]]
            if not nxt:
                break
            nxt.sort(key=lambda q: (not labels[q], abs(q[0] - cur[0]) + abs(q[1] - cur[1])))
            prev, cur = cur, nxt[0]
            path.append(cur)
        return path

    for p in sorted(pix):
        if labels[p]:
            for q in near[p]:
                if not labels[q] and q not in seen:
                    path = walk(p, q)
                    edges.append((path, node(path[0]), node(path[-1])))
    for p in sorted(pix):
        if not labels[p] and len(near[p]) <= 1 and p not in seen:
            seen.add(p)
            path = walk(p, near[p][0]) if near[p] else [p]
            edges.append((path, 0, node(path[-1])))
    for p in sorted(pix):  # closed loops with no junction
        if not labels[p] and p not in seen:
            seen.add(p)
            path = walk(p, near[p][0])
            edges.append((path + [p], 0, 0))
    return edges


def heading(path, at_start, reach=14):
    """Unit direction leaving the junction along the edge."""
    seg = path[:reach] if at_start else path[::-1][:reach]
    d = np.array(seg[-1], float) - np.array(seg[0], float)
    return d / (np.linalg.norm(d) or 1)


def join(edges):
    """Go straight on at crossings: pair the edge ends that line up best."""
    ends = {}
    for i, (path, a, b) in enumerate(edges):
        if a:
            ends.setdefault(a, []).append((i, 0))
        if b:
            ends.setdefault(b, []).append((i, 1))
    link = {}
    for group in ends.values():
        pairs = sorted(
            (float(np.dot(heading(edges[p[0]][0], p[1] == 0), heading(edges[q[0]][0], q[1] == 0))), p, q)
            for k, p in enumerate(group) for q in group[k + 1:])
        for score, p, q in pairs:
            if score < -0.35 and p not in link and q not in link:
                link[p], link[q] = q, p
    used, strokes = set(), []
    starts = [(i, s) for i in range(len(edges)) for s in (0, 1) if (i, s) not in link]
    for end in starts + [(i, 0) for i in range(len(edges))]:
        if end[0] in used:
            continue
        pts, cur = [], end
        while cur and cur[0] not in used:
            used.add(cur[0])
            path = edges[cur[0]][0]
            pts += path if cur[1] == 0 else path[::-1]
            cur = link.get((cur[0], 1 - cur[1]))
        strokes.append(pts)
    return strokes


def glyph_strokes(contours, upm):
    if not contours:
        return []
    scale = PX_PER_EM / upm
    mask, to_units = rasterize(contours, scale)
    if not mask.any():
        return []
    dist = ndimage.distance_transform_edt(mask)
    edges = trace(skeletonize(mask))
    # spurs: a free end that never leaves the ink disc of the junction it hangs from
    keep = [e for e in edges if bool(e[1]) == bool(e[2]) or len(e[0]) > 1.3 * dist[e[0][0] if e[1] else e[0][-1]]]
    out = []
    for pts in join(keep or edges):
        a = np.array(pts, float)
        if len(a) > 8:  # calm the pixel staircase, keeping the ends
            a[1:-1] = ndimage.gaussian_filter1d(a, 2.5, axis=0, mode="nearest")[1:-1]
        a = approximate_polygon(a, 0.35)
        if (a[0][1], a[0][0]) > (a[-1][1], a[-1][0]):
            a = a[::-1]
        out.append([[*to_units(r, c), 2 * dist[int(round(r)), int(round(c))] / scale] for r, c in a])
    out.sort(key=lambda s: min(p[0] for p in s))
    return out


def main(source, out_dir):
    out_dir = Path(out_dir)
    out_dir.mkdir(parents=True, exist_ok=True)
    font = TTFont(source)
    upm, glyphs = font["head"].unitsPerEm, font.getGlyphSet()
    outlines = []
    for name in font.getGlyphOrder():
        pen = FlattenPen(glyphs)
        glyphs[name].draw(pen)
        outlines.append(([c for c in pen.contours if len(c) > 2], upm))
    with Pool() as pool:
        traced = pool.starmap(glyph_strokes, outlines, chunksize=8)
    data = {}
    for gid, name in enumerate(font.getGlyphOrder()):
        clock, strokes = 0.0, []
        for pts in traced[gid]:
            length = sum(math.dist(p[:2], q[:2]) for p, q in zip(pts, pts[1:]))
            took = max(0.05, length / upm / SPEED)
            strokes.append({"p": [[round(v, 1) for v in p] for p in pts], "d": round(clock, 3), "a": round(took, 3)})
            clock += took + LIFT
        data[str(gid)] = {"w": font["hmtx"][name][0], "t": round(max(0, clock - LIFT), 3), "s": strokes}
    cmap = {chr(cp): str(font.getGlyphID(n)) for cp, n in font.getBestCmap().items()}
    font.flavor = None
    font.save(out_dir / "font.ttf")
    (out_dir / "strokes.json").write_text(json.dumps({
        "family": font["name"].getBestFamilyName(), "unitsPerEm": upm,
        "ascender": font["hhea"].ascent, "descender": font["hhea"].descent,
        "cmap": cmap, "glyphDataById": data}, ensure_ascii=False, separators=(",", ":"), sort_keys=True) + "\n")
    print(f"{len(data)} glyphs, {sum(len(g['s']) for g in data.values())} strokes -> {out_dir}")


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    main(*sys.argv[1:])
