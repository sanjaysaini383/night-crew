import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SonarClient, componentPath, effortMinutes, parseIssuesResponse, parseQualityGateResponse, prioritizeIssues } from "../src/sonar.js";

const issue = (over: Partial<ReturnType<typeof parseIssuesResponse>[number]>) => ({ key: "k", rule: "r", severity: "MAJOR", type: "CODE_SMELL", component: "f.ts", message: "m", ...over });

describe("sonar helpers", () => {
  it("parses effort", () => {
    assert.equal(effortMinutes("1h30min"), 90);
    assert.equal(effortMinutes("5min"), 5);
    assert.equal(effortMinutes(undefined), 9999);
  });

  it("strips the project prefix from component keys", () => {
    assert.equal(componentPath("org_repo:src/a.ts", "org_repo"), "src/a.ts");
    assert.equal(componentPath("org_repo:src/a.ts"), "src/a.ts");
  });

  it("puts bugs first, then severity, then quick wins", () => {
    const sorted = prioritizeIssues([
      issue({ key: "smell-minor", type: "CODE_SMELL", severity: "MINOR" }),
      issue({ key: "bug-major-long", type: "BUG", severity: "MAJOR", effort: "2h" }),
      issue({ key: "bug-major-short", type: "BUG", severity: "MAJOR", effort: "5min" }),
      issue({ key: "vuln-blocker", type: "VULNERABILITY", severity: "BLOCKER" }),
      issue({ key: "smell-critical", type: "CODE_SMELL", severity: "CRITICAL" })
    ]);
    assert.deepEqual(sorted.map((i) => i.key), ["bug-major-short", "bug-major-long", "vuln-blocker", "smell-critical", "smell-minor"]);
  });

  it("parses an issues response", () => {
    const parsed = parseIssuesResponse({ issues: [{ key: "AY1", rule: "ts:S1", severity: "CRITICAL", type: "BUG", component: "p:src/x.ts", line: 3, message: "boom", effort: "2min" }] }, "p");
    assert.deepEqual(parsed, [{ key: "AY1", rule: "ts:S1", severity: "CRITICAL", type: "BUG", component: "src/x.ts", line: 3, message: "boom", effort: "2min" }]);
  });

  it("parses a quality gate response", () => {
    const gate = parseQualityGateResponse({ projectStatus: { status: "ERROR", conditions: [{ metricKey: "new_coverage", status: "ERROR", actualValue: "40.0", errorThreshold: "80" }] } });
    assert.equal(gate.status, "ERROR");
    assert.deepEqual(gate.conditions[0], { metric: "new_coverage", status: "ERROR", actual: "40.0", threshold: "80" });
    assert.equal(parseQualityGateResponse({}).status, "UNKNOWN");
  });
});

describe("SonarClient", () => {
  it("sends the token and polls the gate until it is computed", async () => {
    const calls: string[] = [];
    let n = 0;
    const fetchImpl = (async (url: string | URL, init?: RequestInit) => {
      calls.push(String(url));
      assert.equal((init?.headers as Record<string, string>).Authorization, "Bearer tok");
      n += 1;
      const status = n < 2 ? "NONE" : "OK";
      return new Response(JSON.stringify({ projectStatus: { status, conditions: [] } }), { status: 200 });
    }) as unknown as typeof fetch;
    const client = new SonarClient({ hostUrl: "https://sonarcloud.io", token: "tok", organization: "org", fetchImpl });
    const gate = await client.waitForGate("proj", { pullRequest: "12" }, { timeoutMs: 5000, intervalMs: 1 });
    assert.equal(gate.status, "OK");
    assert.equal(calls.length, 2);
    assert.ok(calls[0].includes("pullRequest=12"));
    assert.ok(calls[0].includes("organization=org"));
  });
});
