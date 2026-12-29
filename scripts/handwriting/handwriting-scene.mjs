#!/usr/bin/env node
// Write a ReelForge free scene whose title draws itself by hand (Tegaki strokes, GSAP clock).
//
//   node scripts/handwriting/handwriting-scene.mjs --text "Hello" --scene s01 --out <project>/scenes-src/s01-free.html
//
// Tegaki's own SVG animates with SMIL, which runs on the wall clock. Renders here are
// seek-based, so the strokes are lifted out and driven by the scene's paused timeline.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { computeTimeline, textToSvg } from "tegaki/core";
import { createHarfbuzzShaper } from "tegaki/shaper-harfbuzz";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const LOCAL_FONTS = { chilanka: "assets/handwriting/chilanka" };
const TEGAKI_FONTS = [
  "amiri", "atma", "caveat", "ems-allure", "hershey-script", "italianno", "klee-one",
  "lxgw-wenkai", "nanum-pen-script", "parisienne", "suez-one", "tangerine", "tillana"
];
export const HANDWRITING_FONTS = [...TEGAKI_FONTS, ...Object.keys(LOCAL_FONTS)];

function toArrayBuffer(buffer) {
  return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
}

async function loadFont(name) {
  if (LOCAL_FONTS[name]) {
    const dir = path.join(REPO, LOCAL_FONTS[name]);
    const { cmap, ...font } = JSON.parse(readFileSync(path.join(dir, "strokes.json"), "utf8"));
    const glyphData = Object.fromEntries(Object.entries(cmap).map(([char, gid]) => [char, font.glyphDataById[gid]]));
    const fontUrl = pathToFileURL(path.join(dir, "font.ttf")).href;
    return { version: 1, lineCap: "round", fontFaceCSS: "", features: ["liga"], ...font, glyphData, fontUrl };
  }
  if (!TEGAKI_FONTS.includes(name)) {
    throw new Error(`unknown handwriting font "${name}". Available: ${HANDWRITING_FONTS.join(", ")}`);
  }
  return (await import(`tegaki/fonts/${name}`)).default;
}

// Tegaki 1.1.0 drops a shaped cluster that starts inside a grapheme. Unicode counts a
// Malayalam conjunct like \u0D38\u0D4D\u0D15\u0D3E as one grapheme even when the font draws it as two
// clusters, so half of it vanished. Report such clusters at their grapheme's start.
export function alignClusters(shaper) {
  const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  return {
    ...shaper,
    shape(text, options) {
      const starts = [...segmenter.segment(text)].map((s) => s.index);
      return shaper.shape(text, options).map((glyph) => ({ ...glyph, cl: starts.findLast((at) => at <= glyph.cl) ?? 0 }));
    }
  };
}

const escapeHtml = (text) =>
  text.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

/** Handwriting as an inline SVG without its own clock, plus the timing of every stroke. */
export async function handwriting(text, { font: name = "caveat", idPrefix = "hw" } = {}) {
  const font = await loadFont(name);
  const missing = [...new Set([...text])].filter((c) => /\S/u.test(c) && !/\p{Cf}/u.test(c) && !font.glyphData[c]);
  if (missing.length > 0) throw new Error(`font "${name}" has no strokes for: ${missing.join(" ")}`);

  const urls = [font.fontUrl, ...(font.extraFontUrls ?? [])];
  const shaper = alignClusters(
    await createHarfbuzzShaper(font, urls.map((url) => toArrayBuffer(readFileSync(new URL(url)))))
  );
  const inked = shaper.shape(text).filter((glyph) => shaper.glyphPath(glyph.g)).length;
  const written = computeTimeline(text, font, undefined, shaper).entries.filter((entry) => entry.hasGlyph && shaper.glyphPath(entry.glyphId)).length;
  if (written !== inked) throw new Error(`"${text}" would lose ${inked - written} of ${inked} glyphs in font "${name}"`);
  const raw = textToSvg(text, font, { mode: "once", color: "currentColor", clipText: 1.2, shaper });

  const strokes = []; // [begin, duration, dash offset from, to]
  const shows = []; // begin times of ink stamps that pop in as the pen passes
  const svg = raw
    .replace(/stroke-dashoffset="[^"]*"><animate\b([^>]*)\/>/g, (_, attrs) => {
      const attr = (key) => attrs.match(new RegExp(`\\b${key}="([^"]*)"`))[1];
      const [from, to] = attr("values").split(";").map(Number);
      strokes.push([parseFloat(attr("begin")), parseFloat(attr("dur")), from, to]);
      return `stroke-dashoffset="${from}" data-hw-stroke>`;
    })
    .replace(/<(\w+)([^<>]*)><set attributeName="opacity" to="1" begin="([\d.]+)s"[^>]*\/>/g, (_, tag, attrs, begin) => {
      shows.push(Number(begin));
      return `<${tag}${attrs} data-hw-show>`;
    })
    .replace(/\btk-/g, `${idPrefix}-`)
    .replace(/^<svg\b([^>]*?) width="[^"]*" height="[^"]*"/, "<svg$1");
  // Anything Tegaki still animates would run on the wall clock: refuse instead of shipping it.
  if (strokes.length === 0 || /<animate|@keyframes|<set\b/.test(svg)) {
    throw new Error("Tegaki's SVG output is not in the expected form; check the pinned version");
  }
  return { svg, strokes, shows, duration: Math.max(...strokes.map(([begin, dur]) => begin + dur)) };
}

export async function handwritingScene({ text, font, sceneId, start = 0.2, writeSec }) {
  if (!/^s\d+$/.test(sceneId)) throw new Error(`scene must look like s01, got "${sceneId}"`);
  const id = `free-${sceneId}`;
  const { svg, strokes, shows, duration } = await handwriting(text, { font, idPrefix: `hw-${sceneId}` });
  const speed = writeSec ? duration / writeSec : 1;
  const timed = strokes.map(([begin, dur, from, to]) =>
    [+(start + begin / speed).toFixed(3), +(dur / speed).toFixed(3), from, to]);
  const stamps = shows.map((begin) => +(start + begin / speed).toFixed(3));
  const html = `<!doctype html>
<html lang="en">
  <body>
    <template>
      <style>
        .${id} { position: absolute; inset: 0; overflow: hidden; color: var(--rf-text, #f8f7f2); }
        .${id} .hw-bg { position: absolute; inset: 0; background: var(--rf-bg, #111216); }
        .${id} .hw-title { position: absolute; inset: 14% 9%; }
        .${id} .hw-title svg { width: 100%; height: 100%; overflow: visible; }
      </style>
      <main class="${id}" data-composition-id="${id}" data-rf-fragment-version="1.0" data-width="1920" data-height="1080">
        <div class="hw-bg"></div>
        <div class="hw-title" role="img" aria-label="${escapeHtml(text)}">${svg}</div>
      </main>
      <script>
        (function () {
          const tl = gsap.timeline({ paused: true });
          const strokes = ${JSON.stringify(timed)};
          const paths = document.querySelectorAll('.${id} [data-hw-stroke]');
          strokes.forEach(([at, duration, from, to], i) => {
            if (!paths[i]) return;
            tl.fromTo(paths[i], { attr: { "stroke-dashoffset": from } },
              { attr: { "stroke-dashoffset": to }, duration, ease: "power1.out" }, at);
          });
          const stamps = ${JSON.stringify(stamps)};
          const inks = document.querySelectorAll('.${id} [data-hw-show]');
          stamps.forEach((at, i) => {
            if (inks[i]) tl.set(inks[i], { attr: { opacity: 1 } }, at);
          });
          window.__timelines = window.__timelines || {};
          window.__timelines["${id}"] = tl;
          tl.seek(0);
        })();
      </script>
    </template>
  </body>
</html>
`;
  return { html, endSec: start + duration / speed };
}

async function main(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i += 2) {
    const key = argv[i].replace(/^--/, "");
    if (!["text", "font", "scene", "out", "write-sec"].includes(key) || argv[i + 1] === undefined) {
      throw new Error("usage: handwriting-scene.mjs --text <title> --scene <sNN> --out <file.html> [--font caveat] [--write-sec <seconds>]");
    }
    args[key] = argv[i + 1];
  }
  if (!args.text || !args.scene || !args.out) throw new Error("--text, --scene and --out are required");
  const writeSec = args["write-sec"] === undefined ? undefined : Number(args["write-sec"]);
  if (writeSec !== undefined && !(writeSec > 0)) throw new Error("--write-sec must be a positive number");
  const { html, endSec } = await handwritingScene({ text: args.text, font: args.font, sceneId: args.scene, writeSec });
  mkdirSync(path.dirname(path.resolve(args.out)), { recursive: true });
  writeFileSync(args.out, html);
  console.log(`${args.out}: writing ends at ${endSec.toFixed(2)}s (make the scene longer than that)`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
