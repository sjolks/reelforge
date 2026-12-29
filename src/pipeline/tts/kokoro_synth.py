#!/usr/bin/env python3
"""Speak English text with Kokoro and estimate when each word is said.

Kokoro does not report word times. Each sentence is spoken on its own, so its start
and end are exact; words inside it get time in proportion to their phoneme count.
"""
import json
import re
import sys
import wave

FRAME = 1 / 30
SENTENCE_GAP_SEC = 0.28
TAIL_SEC = 0.35
PAUSE_WEIGHT = {",": 4, ";": 5, ":": 5, "-": 3, "\u2014": 5}


def split_sentences(text):
    return [part for part in re.split(r"(?<=[.!?])\s+|(?<=[.!?][\"'\u201d\u2019)])\s+", text.strip()) if part]


def time_words(words, weights, start, end):
    """Share start..end between words by weight, leaving a gap that survives 30 fps rounding."""
    total = sum(speech + pause for speech, pause in weights) or 1
    cursor = start
    timed = []
    for word, (speech, pause) in zip(words, weights):
        spoken_end = cursor + (end - start) * speech / total
        slot_end = spoken_end + (end - start) * pause / total
        word_end = max(cursor + FRAME / 2, min(spoken_end, slot_end - 2 * FRAME))
        timed.append({"word": word, "start": round(cursor, 3), "end": round(word_end, 3)})
        cursor = slot_end
    return timed


def trim(samples, np):
    loud = np.where(np.abs(samples) > 0.01)[0]
    return samples[max(0, loud[0] - 240) : loud[-1] + 1200] if len(loud) else samples


def main():
    payload = json.load(sys.stdin)
    import numpy as np
    from kokoro_onnx import Kokoro

    voice = payload["voice"]
    lang = "en-gb" if voice.startswith("b") else "en-us"
    kokoro = Kokoro(payload["modelPath"], payload["voicesPath"])
    sentences = split_sentences(payload["text"])
    if not sentences:
        raise RuntimeError("Kokoro needs non-empty text")

    chunks, timed, cursor, rate = [], [], 0.0, 24000
    for index, sentence in enumerate(sentences):
        samples, rate = kokoro.create(sentence, voice=voice, speed=float(payload.get("speed", 1.0)), lang=lang)
        samples = trim(np.asarray(samples, dtype=np.float32).reshape(-1), np)
        words = sentence.split()
        weights = [
            (len(re.sub(r"[\s\u02c8\u02cc]", "", kokoro.tokenizer.phonemize(word, lang))) + 1, PAUSE_WEIGHT.get(word[-1], 0))
            for word in words
        ]
        duration = len(samples) / rate
        timed += time_words(words, weights, cursor, cursor + duration)
        gap = np.zeros(int(rate * (SENTENCE_GAP_SEC if index + 1 < len(sentences) else TAIL_SEC)), dtype=np.float32)
        chunks += [samples, gap]
        cursor += duration + len(gap) / rate

    pcm = (np.clip(np.concatenate(chunks), -1, 1) * 32767).astype("<i2")
    with wave.open(payload["outputPath"], "wb") as output:
        output.setnchannels(1)
        output.setsampwidth(2)
        output.setframerate(rate)
        output.writeframes(pcm.tobytes())
    json.dump({"provider": "kokoro", "voice": voice, "words": timed}, sys.stdout, ensure_ascii=False)


if __name__ == "__main__":
    main()
