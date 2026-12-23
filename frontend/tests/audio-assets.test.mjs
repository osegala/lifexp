import { Buffer } from "node:buffer";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";

test("the original creator MP3 has pinned bytes, intended title, supported encoding and recorded CC0 provenance", () => {
  const directory = new URL("../assets/audio/", import.meta.url);
  const record = JSON.parse(readFileSync(new URL("elven-companion.provenance.json", directory), "utf8"));
  const bytes = readFileSync(new URL(record.bundledFilename, directory));
  const expected = "ea9955b7f1fc61d97eca0aab5635ab1a49f94a84ed4663a2a7081ff34d3f5167";
  assert.equal(createHash("sha256").update(bytes).digest("hex"), expected);
  assert.equal(record.sha256, expected); assert.equal(bytes.length, 2440653);
  assert.equal(record.creator, "kmontesdev");
  assert.equal(record.sourceUrl, "https://kmontesdev.itch.io/7-fantasy-music-tracks");
  assert.equal(record.license, "CC0-1.0"); assert.equal(record.retrievedDate, "2026-12-04");
  assert.equal(record.originalBytesUnmodified, true);
  assert.ok(bytes.includes(Buffer.from("LoreBook - Elven Companion")));
  assert.equal(bytes.toString("ascii", 0, 3), "ID3");
  const size = [...bytes.subarray(6, 10)].reduce((sum, byte) => sum * 128 + byte, 0);
  const header = bytes.readUInt32BE(10 + size);
  assert.equal(header >>> 21, 0x7ff); assert.equal((header >>> 19) & 3, 3, "MPEG-1");
  assert.equal((header >>> 17) & 3, 1, "Layer III");
  assert.equal([0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320][(header >>> 12) & 15], 128);
  assert.equal([44100, 48000, 32000][(header >>> 10) & 3], 44100);
  assert.notEqual((header >>> 6) & 3, 3, "stereo, not mono");
  assert.ok(Math.abs(record.decodedAnalysis.decodedDurationSeconds - 152.529) < .001);
  assert.ok(record.decodedAnalysis.leadingBelowMinus60DbSeconds < .2);
  assert.ok(record.decodedAnalysis.trailingBelowMinus60DbSeconds < .5);
  assert.deepEqual(record.decodedAnalysis.loopBoundarySampleDifference, [0, 0]);
  const license = readFileSync(new URL("LICENSE.txt", directory), "utf8");
  for (const value of [record.sourceUrl, record.creator, record.retrievedDate, record.sha256]) assert.ok(license.includes(value));
});

test("production Metro supports the static bundled MP3 and runtime no longer references the retired loop", () => {
  const require = createRequire(import.meta.url);
  const { getDefaultConfig } = require("expo/metro-config");
  assert.ok(getDefaultConfig(new URL("../", import.meta.url).pathname).resolver.assetExts.includes("mp3"));
  const runtime = readFileSync(new URL("../src/feedback/nativeFeedback.ts", import.meta.url), "utf8");
  assert.match(runtime, /require\("\.\.\/\.\.\/assets\/audio\/elven-companion\.mp3"\)/);
  assert.doesNotMatch(runtime, /wayfarer\.wav/);
});
