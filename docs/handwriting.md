# Handwritten titles

`scripts/handwriting/handwriting-scene.mjs` writes a free scene whose title draws itself
stroke by stroke. Strokes come from [Tegaki](https://github.com/gkurt/tegaki) (MIT, npm, pinned).
Tegaki animates on the wall clock, so the script moves every stroke onto the scene's paused
GSAP timeline; renders stay seek-based and deterministic.

```bash
node scripts/handwriting/handwriting-scene.mjs --text "Write it by hand" --scene s01 \
  --write-sec 3 --out <project>/scenes-src/s01-free.html
node scripts/handwriting/handwriting-scene.mjs --text "നമസ്കാരം കേരളം" --font chilanka --scene s02 \
  --write-sec 4 --out <project>/scenes-src/s02-free.html
```

- `--font`: any of Tegaki's 13 fonts (default `caveat`), or `chilanka` for Malayalam.
- `--write-sec`: how long the writing takes. Make the scene's audio longer than the end time it prints.
- Then use the file as a `layout: "free"` scene. A working project is in `demos/handwriting`.

The title is one line, scaled to fit the frame. The script stops with an error if the font
lacks a character or a glyph would be lost.

## Malayalam

Tegaki ships no Malayalam strokes. `assets/handwriting/chilanka` holds strokes traced from the
Chilanka font (OFL) by `scripts/handwriting/extract-strokes.py`; run it again to add another font,
then list the folder in `LOCAL_FONTS`. Limits:

- Stroke order is worked out from the letter shapes, not from how Malayalam writing is taught.
- This Chilanka file has no Latin letters or digits, so keep those in a separate title.
