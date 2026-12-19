import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildFixPrompt, buildTirionArgs, changedFilesFromSummary, parseTirionResult, resolveBinary } from "../src/tirion.js";

describe("tirion", () => {
  it("builds a headless command line", () => {
    const args = buildTirionArgs("do it", { cwd: "/repo", timeoutSeconds: 600, permissionMode: "fail-on-ask", resultFile: "/r/out.json", extraArgs: ["--access", "auto"] });
    assert.deepEqual(args, ["--prompt", "do it", "--cd", "/repo", "--format", "result-json", "--quiet", "--timeout", "600", "--allow-network", "--prompt-permission-mode", "fail-on-ask", "--result-file", "/r/out.json", "--access", "auto"]);
    assert.ok(!buildTirionArgs("x", { cwd: "/r", timeoutSeconds: 60, allowNetwork: false }).includes("--allow-network"));
    assert.equal(buildTirionArgs("x", { cwd: "/r", timeoutSeconds: 5 })[8], "30", "timeout is clamped to at least 30 s");
  });

  it("finds the result object even with noise around it", () => {
    const stdout = 'warming up {"not":"it"}\n{"final_text":"SUMMARY: done\\nCHANGED FILES: a.ts","outcome":"completed","session_id":"s1","usage":{"input":10}}\ntrailing';
    assert.deepEqual(parseTirionResult(stdout), { finalText: "SUMMARY: done\nCHANGED FILES: a.ts", outcome: "completed", sessionId: "s1", usage: { input: 10 } });
    assert.equal(parseTirionResult(""), undefined);
    assert.equal(parseTirionResult("plain text answer"), undefined);
  });

  it("reads the changed files line", () => {
    assert.deepEqual(changedFilesFromSummary("SUMMARY: x\nCHANGED FILES: src/a.ts, src/b.ts"), ["src/a.ts", "src/b.ts"]);
    assert.deepEqual(changedFilesFromSummary("CHANGED FILES: none"), []);
    assert.deepEqual(changedFilesFromSummary("nothing here"), []);
  });

  it("writes a prompt that names the issue and the rules", () => {
    const prompt = buildFixPrompt({ key: "AY1", rule: "ts:S1", severity: "MAJOR", type: "BUG", component: "src/x.ts", line: 9, message: "boom" }, "Null-check result.");
    assert.ok(prompt.includes("src/x.ts (line 9)"));
    assert.ok(prompt.includes("ts:S1"));
    assert.ok(prompt.includes("Null-check result."));
    assert.ok(prompt.includes("Do not commit"));
  });

  it("resolves binaries with Windows extensions and leaves paths alone", () => {
    assert.equal(resolveBinary("C:\\tools\\tirion.exe"), "C:\\tools\\tirion.exe");
    assert.equal(resolveBinary("nonexistent-binary-xyz", { PATH: "" }, "win32"), "nonexistent-binary-xyz");
  });
});
