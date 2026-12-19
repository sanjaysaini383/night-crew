import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { RunState } from "../src/checkpoint.js";
import { parseReviewDecision, renderMorningReport } from "../src/report.js";

const state: RunState = {
  version: 1,
  runId: "2026-12-21T22-00-00Z-abcd",
  startedAt: "2026-12-21T22:00:00.000Z",
  deadlineAt: "2026-12-22T04:30:00.000Z",
  finishedAt: "2026-12-22T04:31:00.000Z",
  dryRun: false,
  model: "anthropic:claude-sonnet-4-6",
  targetRepo: "org/repo",
  sonarProjectKey: "org_repo",
  resumedAt: ["2026-12-22T01:00:00.000Z"],
  scans: 3,
  issues: [
    { key: "a", rule: "ts:S1", severity: "MAJOR", type: "BUG", component: "a.ts", line: 1, message: "fix a", status: "merged", attempts: 1, prNumber: 1, prUrl: "https://x/1", gate: "OK" },
    { key: "b", rule: "ts:S2", severity: "MINOR", type: "CODE_SMELL", component: "b.ts", message: "fix b", status: "held", attempts: 1, prNumber: 2, prUrl: "https://x/2", gate: "ERROR", reason: "gate failed" },
    { key: "c", rule: "ts:S3", severity: "MINOR", type: "CODE_SMELL", component: "c.ts", message: "fix c", status: "failed", attempts: 2, reason: "tests failed" },
    { key: "d", rule: "ts:S4", severity: "MINOR", type: "CODE_SMELL", component: "d.ts", message: "fix d", status: "queued", attempts: 0 }
  ]
};

describe("renderMorningReport", () => {
  it("reports counts, interruptions, holds and failures from the data", () => {
    const md = renderMorningReport({
      state,
      events: [
        { ts: "2026-12-21T22:00:00.000Z", kind: "heartbeat", msg: "alive" },
        { ts: "2026-12-22T04:00:00.000Z", kind: "heartbeat", msg: "alive" },
        { ts: "2026-12-21T23:00:00.000Z", kind: "tirion.finished", msg: "x", data: { durationMs: 120000 } },
        { ts: "2026-12-21T23:30:00.000Z", kind: "error", msg: "something broke", issue: "c" }
      ],
      narrative: "A quiet night."
    });
    for (const expected of [
      "# Morning report: night shift 2026-12-21T22-00-00Z-abcd",
      "| 3 | 4 | 3 | 1 | 1 | 1 | 0 | 1 |",
      "restarted 1 time(s)",
      "[#1](https://x/1)",
      "gate failed",
      "**failed** ts:S3 in c.ts: tests failed (2 attempts)",
      "something broke",
      "2 heartbeats",
      "1 Tirion call, 2 min",
      "A quiet night."
    ]) {
      assert.ok(md.includes(expected), `report should contain: ${expected}`);
    }
  });
});

describe("parseReviewDecision", () => {
  it("reads JSON, tolerates prose, and defaults to hold", () => {
    assert.deepEqual(parseReviewDecision('Sure: {"decision":"merge","reason":"small and gated"}'), { decision: "merge", reason: "small and gated" });
    assert.deepEqual(parseReviewDecision('{"decision":"HOLD","reason":"touches auth"}'), { decision: "hold", reason: "touches auth" });
    assert.equal(parseReviewDecision("I think we should merge this.").decision, "merge");
    assert.equal(parseReviewDecision("Echo: ... merge | hold ...").decision, "hold");
    assert.equal(parseReviewDecision("").decision, "hold");
  });
});
