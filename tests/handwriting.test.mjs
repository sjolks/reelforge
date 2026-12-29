import assert from "node:assert/strict";
import test from "node:test";
import { handwriting, handwritingScene } from "../scripts/handwriting/handwriting-scene.mjs";

const outlines = (svg) => svg.match(/<mask id="hw-clip"[\s\S]*?<\/mask>/)[0].match(/<path/g).length;

test("English title: strokes run on the scene clock, none on the wall clock", async () => {
  const { html, endSec } = await handwritingScene({ text: "Write <it> & go", sceneId: "s01", writeSec: 2 });
  assert.ok(Math.abs(endSec - 2.2) < 1e-6);
  assert.match(html, /gsap\.timeline\(\{ paused: true \}\)/);
  assert.doesNotMatch(html, /<animate|<set\b|@keyframes|Math\.random|Date\.now|fetch\(/);
  assert.match(html, /aria-label="Write &lt;it&gt; &amp; go"/);
});

test("Malayalam conjuncts keep every glyph", async () => {
  // "സ്കാ" is one grapheme but two shaped clusters: Tegaki alone loses the "കാ"
  for (const [text, glyphs] of [["സ്കാ", 4], ["നമസ്കാരം കേരളം", 13]]) {
    const { svg } = await handwriting(text, { font: "chilanka" });
    assert.equal(outlines(svg), glyphs, text);
  }
});

test("text the font cannot write is refused", async () => {
  await assert.rejects(handwriting("മലയാളം"), /no strokes for/);
  await assert.rejects(handwriting("Hi", { font: "nope" }), /unknown handwriting font/);
});
