import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { loadConfig, parseArgs } from "../src/config.js";

describe("parseArgs", () => {
  it("parses flags with and without values", () => {
    assert.equal(parseArgs(["--resume"]).resume, true);
    assert.deepEqual(parseArgs(["--resume", "run-1", "--dry-run", "--hours", "0.5", "--max-issues", "3"]), { resume: "run-1", dryRun: true, hours: 0.5, maxIssues: 3 });
    assert.equal(parseArgs(["--report-only", "run-9"]).reportOnly, "run-9");
    assert.throws(() => parseArgs(["--bogus"]), /Unknown argument/);
  });
});

describe("loadConfig", () => {
  it("requires a target and a token unless dry run", () => {
    assert.throws(() => loadConfig({}, { dryRun: false }), /TARGET_REPO_PATH/);
    assert.throws(() => loadConfig({ TARGET_REPO_PATH: "/x" }, { dryRun: false }), /SONAR_TOKEN/);
    const cfg = loadConfig({ NIGHT_SHIFT_HOURS: "2", MERGE_POLICY: "hold" }, { dryRun: true, maxIssues: 5 }, "/cwd");
    assert.equal(cfg.dryRun, true);
    assert.equal(cfg.model, "echo");
    assert.equal(cfg.nightShiftHours, 2);
    assert.equal(cfg.maxIssuesPerNight, 5);
    assert.equal(cfg.mergePolicy, "hold");
    assert.equal(cfg.tirionBin, "tirion");
  });
});
