import assert from "node:assert/strict";
import test from "node:test";
import { startCompletionTrace } from "../src/feedback/completionTrace.ts";

test("development timings separate request latency from client stages without accepting private data", () => {
  const entries = []; let clock = 100;
  const trace = startCompletionTrace(true, () => clock, entry => entries.push(entry));
  trace("tap"); clock = 101; trace("pending"); trace("request");
  clock = 221; trace("response"); clock = 223; trace("state"); trace("feedback");
  clock = 224; trace("sound"); trace("sound"); trace("presented");
  assert.equal(entries.find(entry => entry.stage === "response").networkMs, 120);
  assert.equal(entries.find(entry => entry.stage === "feedback").elapsedMs, 123);
  assert.equal(entries.filter(entry => entry.stage === "sound").length, 1);
  assert.ok(entries.every(entry => Object.keys(entry).every(key => ["stage", "elapsedMs", "networkMs"].includes(key))));
  assert.equal(startCompletionTrace(false, () => assert.fail("production must not even read the tracing clock")), undefined);
  assert.doesNotThrow(() => startCompletionTrace(true, () => 1, () => { throw new Error("development transport closed"); })("request"));
});
