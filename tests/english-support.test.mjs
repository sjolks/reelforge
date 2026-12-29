#!/usr/bin/env node
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { __subtitleTestInternals as subtitles } from "../src/compiler/subtitles.mjs";
import { createStepRegistry } from "../src/pipeline/core/steps.mjs";
import { loadTtsConfig } from "../src/pipeline/tts/config.mjs";
import { runRealTtsJob } from "../src/pipeline/tts/real.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const text = "When sunlight hits the air, the short blue waves bounce around much more. Look up!";
const words = text.split(" ").map((word, index) => ({ word, start: index * 0.3, end: index * 0.3 + 0.2 }));
const data = { mode: "karaoke", text, words, style: { maxCharsPerLine: 22 } };
const plain = (html) => html.replace(/<br[^>]*>/g, "\n").replace(/<[^>]+>/g, "");
const pagesOf = (html) => html.split(/(?=<span class="rf-subtitle-page")/).map(plain);

test("English captions wrap between words and keep punctuation attached", () => {
  const html = subtitles.renderSubtitleContent(data);
  const pages = pagesOf(html);
  assert.deepEqual(pages.join(" ").split(/\s+/), text.split(" "));
  for (const page of pages) {
    const lines = page.split("\n");
    assert(lines.length <= 2, page);
    for (const line of lines) assert(line.length <= 22, line);
  }
  assert.equal(pages.at(-1), "Look up!");
  assert.equal((html.match(/data-rf-word-index=/g) ?? []).length, words.length);
});

test("caption pages turn when their first word is spoken", () => {
  const js = subtitles.karaokeTimelineJs("s01", data);
  const pageCount = pagesOf(subtitles.renderSubtitleContent(data)).length;
  assert(pageCount > 1);
  assert.equal((js.match(/display: "block"/g) ?? []).length, pageCount - 1);
  const look = words.findIndex((word) => word.word === "Look");
  assert(js.includes(`[data-rf-page-index=\\"${pageCount - 1}\\"]", { display: "block" }, ${words[look].start});`), js);
});

test("punctuation standing alone is shown once", () => {
  const sentence = "Red — not ... blue";
  const timed = sentence.split(" ").map((word, index) => ({ word, start: index, end: index + 0.5 }));
  const shown = plain(subtitles.renderSubtitleContent({ ...data, text: sentence, words: timed }));
  assert.equal(shown.replace(/\s/g, ""), sentence.replace(/\s/g, ""));
});

test("Korean captions keep their existing layout", () => {
  const html = subtitles.renderSubtitleContent({ mode: "karaoke", text: "안녕 API", words: [{ word: "안녕" }, { word: "API" }], style: {} });
  assert(!html.includes("rf-subtitle-page"));
});

test("English narration uses Kokoro and Korean narration uses edge", async () => {
  const projectDir = path.join(repoRoot, "tmp", "english-support-test");
  rmSync(projectDir, { recursive: true, force: true });
  mkdirSync(projectDir, { recursive: true });
  const spec = JSON.parse(readFileSync(path.join(repoRoot, "fixtures/golden-specs/minimal-3scene/scene_specs.json"), "utf8"));
  spec.scenes[0].narration = spec.scenes[0].narration_tts = "It's a café, open at 9.";
  writeFileSync(path.join(projectDir, "scene_specs.json"), JSON.stringify(spec));
  const fake = (provider) => ({
    async synthesize({ outputPath, config }) {
      spawnSync("ffmpeg", ["-v", "error", "-f", "lavfi", "-i", "sine=duration=1", "-y", outputPath]);
      return { provider, voice: provider === "kokoro" ? config.kokoro.voice : provider, words: [{ word: "x", start: 0, end: 0.5 }] };
    }
  });
  const run = (env) =>
    runRealTtsJob({ repoRoot, projectDir }, { env, providers: { edge: fake("edge"), kokoro: fake("kokoro") } });
  assert.equal((await run({})).generated, 3);
  const meta = JSON.parse(readFileSync(path.join(projectDir, "audio_meta.json"), "utf8"));
  assert.deepEqual(meta.scenes.map((scene) => scene.provider), ["kokoro", "edge", "edge"]);
  assert.equal((await run({})).generated, 0);
  assert.equal((await run({ VF_TTS_KOKORO_VOICE: "bm_george" })).generated, 1, "a new English voice records again");

  const step = createStepRegistry().find((item) => item.id === "tts");
  const ctx = { repoRoot, projectDir, profile: "real", state: { completedSteps: ["tts"], stepHashes: { tts: "same" } } };
  const setVoice = (voice) => writeFileSync(path.join(projectDir, "tts.config.json"), JSON.stringify({ kokoro: { voice } }));
  setVoice("bm_george");
  assert.equal(step.skipWhen(ctx, step, "same").skip, true);
  setVoice("am_michael");
  assert.deepEqual(step.skipWhen(ctx, step, "same"), { skip: false, reason: "voice-changed" });
});

test("Kokoro voice names are checked", () => {
  const load = (kokoroVoice) => loadTtsConfig({ repoRoot, projectDir: repoRoot, env: {}, overrides: { kokoroVoice } }).kokoro.voice;
  assert.equal(load(undefined), "af_heart");
  assert.equal(load("bm_george"), "bm_george");
  assert.throws(() => load("jf_alpha"), /unsupported English Kokoro voice/);
});

test("estimated word times fill the sentence and survive 30 fps rounding", () => {
  const script = `
import json, sys
sys.path.insert(0, "src/pipeline/tts")
import kokoro_synth as k
assert k.split_sentences('He said "Go." Then he left. Bye') == ['He said "Go."', "Then he left.", "Bye"]
words = "a quick, very long sentence".split()
print(json.dumps(k.time_words(words, [(2, 0), (6, 4), (5, 0), (5, 0), (9, 0)], 1.0, 3.0)))`;
  const result = spawnSync("python3", ["-B", "-c", script], { cwd: repoRoot, encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const timed = JSON.parse(result.stdout);
  assert.equal(timed[0].start, 1);
  assert(timed.at(-1).end <= 3);
  for (let i = 1; i < timed.length; i += 1) {
    assert(Math.floor(timed[i].start * 30) >= Math.ceil(timed[i - 1].end * 30), JSON.stringify(timed));
  }
});
