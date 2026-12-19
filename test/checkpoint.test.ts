import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, it } from "node:test";
import { RunStore, newRunId, readJson, writeJsonAtomic } from "../src/checkpoint.js";

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "night-crew-"));
});
afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

const init = (runId: string, dryRun = false) => ({ runId, startedAt: "2026-12-21T22:00:00.000Z", deadlineAt: "2026-12-22T04:30:00.000Z", dryRun, model: "echo", targetRepo: "x", sonarProjectKey: "p" });
const issue = (key: string, type = "CODE_SMELL") => ({ key, rule: "r", severity: "MAJOR", type, component: "a.ts", message: "m" });

describe("writeJsonAtomic", () => {
  it("leaves no temp file behind and round-trips", () => {
    const path = join(dir, "nested", "state.json");
    writeJsonAtomic(path, { a: 1 });
    assert.deepEqual(readJson(path), { a: 1 });
    assert.deepEqual(readdirSync(join(dir, "nested")), ["state.json"]);
  });
});

describe("RunStore", () => {
  it("creates, enqueues without duplicates and reloads from disk", () => {
    const store = RunStore.create(dir, init("run-1"));
    assert.equal(store.enqueue([issue("k1"), issue("k2")]), 2);
    assert.equal(store.enqueue([issue("k1"), issue("k3")]), 1);
    store.updateIssue("k1", { status: "merged", prNumber: 7 });
    const reloaded = RunStore.load(dir, "run-1");
    assert.deepEqual(reloaded.get().issues.map((i) => [i.key, i.status]), [["k1", "merged"], ["k2", "queued"], ["k3", "queued"]]);
    assert.equal(reloaded.issue("k1")?.prNumber, 7);
    assert.equal(reloaded.counts().merged, 1);
    assert.equal(reloaded.counts().queued, 2);
  });

  it("resumes the interrupted issue before any queued one", () => {
    const store = RunStore.create(dir, init("run-2"));
    store.enqueue([issue("a"), issue("b"), issue("c")]);
    store.updateIssue("b", { status: "in_progress" });
    assert.equal(store.nextIssue()?.key, "b");
    store.updateIssue("b", { status: "held" });
    assert.equal(store.nextIssue()?.key, "a");
  });

  it("finds the latest unfinished run, keeping dry runs apart", () => {
    RunStore.create(dir, init("2026-12-20T00-00-00Z-aaaa")).update((s) => {
      s.finishedAt = "x";
    });
    RunStore.create(dir, init("2026-12-21T00-00-00Z-bbbb"));
    RunStore.create(dir, init("dry-2026-12-22T00-00-00Z-cccc", true));
    assert.equal(RunStore.latestRunId(dir), "2026-12-21T00-00-00Z-bbbb");
    assert.equal(RunStore.latestRunId(dir, { unfinished: false }), "2026-12-21T00-00-00Z-bbbb");
    assert.equal(RunStore.latestRunId(dir, { dryRun: true }), "dry-2026-12-22T00-00-00Z-cccc");
    assert.ok(existsSync(join(dir, "2026-12-21T00-00-00Z-bbbb", "state.json")));
  });

  it("makes sortable run ids", () => {
    const a = newRunId(new Date("2026-12-21T22:00:00Z"));
    const b = newRunId(new Date("2026-12-22T22:00:00Z"));
    assert.ok(a < b);
    assert.match(a, /^2026-12-21T22-00-00Z-[a-z0-9]{4}$/);
  });
});
