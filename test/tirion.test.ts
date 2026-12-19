import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { buildFixPrompt, buildTirionArgs, changedFilesFromSummary, parseTirionResult, resolveBinary, tirionEnvironment } from "../src/tirion.js";

describe("tirion", () => {
  it("builds a headless command line", () => {
    const args = buildTirionArgs("do it", { cwd: "/repo", timeoutSeconds: 600, permissionMode: "fail-on-ask", resultFile: "/r/out.json", answerFile: "/r/answer.md", extraArgs: ["--access", "auto"] });
    assert.deepEqual(args, ["--prompt", "do it", "--cd", "/repo", "--format", "result-json", "--quiet", "--timeout", "600", "--allow-network", "--prompt-permission-mode", "fail-on-ask", "--result-file", "/r/out.json", "--output-last-message", "/r/answer.md", "--access", "auto"]);
    assert.ok(!buildTirionArgs("x", { cwd: "/r", timeoutSeconds: 60, allowNetwork: false }).includes("--allow-network"));
    assert.equal(buildTirionArgs("x", { cwd: "/r", timeoutSeconds: 5 })[8], "30", "timeout is clamped to at least 30 s");
  });

  it("finds the result object even with noise around it", () => {
    const stdout = 'warming up {"not":"it"}\n{"final_text":"SUMMARY: done\\nCHANGED FILES: a.ts","outcome":"completed","session_id":"s1","usage":{"input":10}}\ntrailing';
    assert.deepEqual(parseTirionResult(stdout), { finalText: "SUMMARY: done\nCHANGED FILES: a.ts", outcome: "completed", sessionId: "s1", usage: { input: 10 } });
    assert.equal(parseTirionResult(""), undefined);
    assert.equal(parseTirionResult("plain text answer"), undefined);
  });

  it("understands Tirion 0.5's schema_version 1 aggregate", () => {
    const real = '{"schema_version":1,"outcome":{"status":"failed"},"exit_code":1,"exit_classification":"failure","tools":{"calls":0,"successes":0,"errors":0,"denials":0},"permissions":{"mode":"allow-and-record","auto_approved":0,"denied":0},"usage":{},"model_steps":0,"sandbox_degraded":false,"approval_bypass":false,"error":"Choose primary credentials in this Provider profile\'s Authentication settings"}';
    const parsed = parseTirionResult(real);
    assert.equal(parsed?.outcome, "failed");
    assert.equal(parsed?.exitCode, 1);
    assert.equal(parsed?.toolCalls, 0);
    assert.equal(parsed?.modelSteps, 0);
    assert.match(parsed?.error ?? "", /primary credentials/);
    assert.match(parsed?.finalText ?? "", /^Tirion error: /);
    const ok = parseTirionResult('{"schema_version":1,"outcome":{"status":"completed"},"exit_code":0,"tools":{"calls":4},"model_steps":6,"usage":{"input_tokens":1200}}');
    assert.equal(ok?.outcome, "completed");
    assert.equal(ok?.toolCalls, 4);
    assert.equal(ok?.finalText, "");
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

  it("gives the subprocess the OS basics and TIRION_* only, with an explicit home", () => {
    const env = tirionEnvironment({ PATH: "/bin", LOCALAPPDATA: "C:\\Users\\x\\AppData\\Local", TIRION_BUILD_BASE_MODEL: "m", ANTHROPIC_API_KEY: "secret", SONAR_TOKEN: "secret" }, "win32");
    assert.equal(env.PATH, "/bin");
    assert.equal(env.TIRION_BUILD_BASE_MODEL, "m");
    assert.ok(env.TIRION_HOME.endsWith("Tirion"));
    assert.equal(env.ANTHROPIC_API_KEY, undefined);
    assert.equal(env.SONAR_TOKEN, undefined);
    assert.equal(tirionEnvironment({ HOME: "/home/u" }, "linux").TIRION_HOME, "/home/u/.tirion");
    assert.equal(tirionEnvironment({ TIRION_HOME: "/custom" }, "linux").TIRION_HOME, "/custom");
  });

  it("resolves binaries with Windows extensions and leaves paths alone", () => {
    assert.equal(resolveBinary("C:\\tools\\tirion.exe"), "C:\\tools\\tirion.exe");
    assert.equal(resolveBinary("nonexistent-binary-xyz", { PATH: "" }, "win32"), "nonexistent-binary-xyz");
  });
});
