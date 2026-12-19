/**
 * The tools the per-issue workflow calls. Each one is safe to run twice with the same input,
 * which is what makes the pull-the-plug test pass: a step interrupted by a kill simply runs again.
 */
import { spawn } from "node:child_process";
import { jsonObjectSchema, tool, type JsonObject, type ToolDefinition } from "@future-agi/omega-core";
import type { RunStore } from "./checkpoint.js";
import type { CrewConfig } from "./config.js";
import { branchNameFor, type Git } from "./git.js";
import type { GitHubClient } from "./github.js";
import type { RunLogger } from "./log.js";
import { parseReviewDecision } from "./report.js";
import type { SonarClient } from "./sonar.js";
import { buildFixPrompt, changedFilesFromSummary, runTirion } from "./tirion.js";
import type { CrewToolSet } from "./workflow.js";

export interface ToolContext {
  config: CrewConfig;
  store: RunStore;
  log: RunLogger;
  git?: Git;
  sonar?: SonarClient;
  github?: GitHubClient;
  now?: () => Date;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const NO_APPROVAL = { mode: "never" as const, reason: "The crew runs unattended; every tool is idempotent and scoped to the work branch." };

function hashKey(key: string): number {
  let h = 0;
  for (const ch of key) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  return h;
}

export async function runShell(command: string, cwd: string, timeoutMs: number): Promise<{ code: number; tail: string; timedOut: boolean }> {
  return new Promise((resolve) => {
    const child = spawn(command, { cwd, shell: true, env: { ...process.env, CI: "1" }, stdio: ["ignore", "pipe", "pipe"] });
    let buffer = "";
    const keep = (chunk: Buffer) => {
      buffer = (buffer + chunk.toString("utf8")).slice(-6000);
    };
    child.stdout.on("data", keep);
    child.stderr.on("data", keep);
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill();
    }, timeoutMs);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code: code ?? 1, tail: buffer.trim(), timedOut });
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ code: 127, tail: String(error), timedOut: false });
    });
  });
}

export function createCrewTools(ctx: ToolContext): CrewToolSet {
  const { config, store, log } = ctx;
  const now = () => (ctx.now ? ctx.now() : new Date()).toISOString();
  const requireIssue = (key: string) => {
    const issue = store.issue(key);
    if (!issue) throw new Error(`Issue ${key} is not in the queue`);
    return issue;
  };
  const requireGit = () => {
    if (!ctx.git) throw new Error("Git is not configured (TARGET_REPO_PATH)");
    return ctx.git;
  };

  const prepareBranch: ToolDefinition = tool({
    name: "prepare_branch",
    description: "Puts the target repository on a clean work branch for one SonarQube issue. Reuses the branch if it already exists.",
    inputSchema: jsonObjectSchema({ issueKey: "string" }),
    annotations: { title: "Prepare branch", readOnly: false, destructive: false, idempotent: true, risk: "low", approval: NO_APPROVAL },
    async execute(input) {
      const key = String(input.issueKey);
      const issue = requireIssue(key);
      const branch = issue.branch ?? branchNameFor(key, issue.rule);
      store.updateIssue(key, { branch, status: "in_progress", startedAt: issue.startedAt ?? now() });
      if (config.dryRun) {
        log.event("branch.ready", `(dry run) would create ${branch} from ${config.targetDefaultBranch}`, { agent: "tools", issue: key });
        return { branch, created: true, base: config.targetDefaultBranch, simulated: true, summary: `Dry run: branch ${branch} simulated.` };
      }
      const mode = await requireGit().checkoutWorkBranch(branch, config.targetDefaultBranch);
      log.event("branch.ready", `${mode} ${branch} from ${config.targetDefaultBranch}`, { agent: "tools", issue: key, data: { branch, mode } });
      return { branch, created: mode === "created", base: config.targetDefaultBranch, simulated: false, summary: `On branch ${branch} (${mode}) from ${config.targetDefaultBranch}.` };
    }
  });

  const tirionFix: ToolDefinition = tool({
    name: "tirion_fix",
    description: "Hands the Planner's instructions to Tirion, Sonar's coding agent, which edits the code. Commits whatever Tirion changed.",
    inputSchema: jsonObjectSchema({ issueKey: "string", instructions: "string" }),
    annotations: { title: "Tirion fix", readOnly: false, destructive: false, idempotent: true, risk: "medium", approval: NO_APPROVAL },
    async execute(input) {
      const key = String(input.issueKey);
      const issue = requireIssue(key);
      if (issue.commit && !config.dryRun) {
        log.info(`commit ${issue.commit.slice(0, 8)} already exists for this issue; not calling Tirion again`, { agent: "tools", issue: key });
        return { changed: true, commit: issue.commit, files: issue.filesChanged ?? [], outcome: "already_committed", summary: `Already committed as ${issue.commit.slice(0, 8)} before the restart.` };
      }
      const attempt = issue.attempts + 1;
      store.updateIssue(key, { attempts: attempt });
      const prompt = buildFixPrompt(issue, String(input.instructions ?? ""));
      if (!config.dryRun) {
        const git = requireGit();
        await git.run(["reset", "--hard"], { allowFailure: true });
        await git.run(["clean", "-fd"], { allowFailure: true });
      }
      log.event("tirion.started", `attempt ${attempt}: handing the task to Tirion`, { agent: "planner->tirion", issue: key, data: { attempt, promptChars: prompt.length } });
      let lastProgress = 0;
      const result = await runTirion({
        bin: config.tirionBin,
        cwd: config.targetRepoPath,
        prompt,
        timeoutSeconds: config.tirionTimeoutSeconds,
        attempt,
        recordDir: store.issueDir(key),
        dryRun: config.dryRun,
        permissionMode: process.env.TIRION_PERMISSION_MODE?.trim() || undefined,
        allowNetwork: process.env.TIRION_ALLOW_NETWORK !== "0",
        extraArgs: process.env.TIRION_EXTRA_ARGS?.trim() ? process.env.TIRION_EXTRA_ARGS.trim().split(/\s+/) : undefined,
        onProgress: (line) => {
          const t = Date.now();
          if (t - lastProgress > 15_000) {
            lastProgress = t;
            log.event("tirion.progress", line.slice(0, 200), { agent: "tirion", issue: key });
          }
        }
      });
      log.event("tirion.finished", `outcome ${result.outcome}, exit ${result.exitCode}, ${Math.round(result.durationMs / 1000)}s`, { agent: "tirion", issue: key, data: { outcome: result.outcome, exitCode: result.exitCode, durationMs: result.durationMs, timedOut: result.timedOut, attempt } });

      let changed: boolean;
      let files: string[];
      let commit: string | undefined;
      if (config.dryRun) {
        await sleep(config.dryRunStepDelayMs);
        changed = hashKey(key) % 3 !== 2;
        files = changed ? [issue.component] : [];
        commit = changed ? `dryrun${hashKey(key).toString(16).padStart(8, "0")}` : undefined;
      } else {
        const git = requireGit();
        files = await git.changedFiles();
        commit = await git.commitAll(`fix(sonar): ${issue.rule} in ${issue.component} [${key}]\n\n${issue.message}\n\nMade by Tirion, driven by Night Crew.`);
        changed = commit !== undefined;
      }
      if (!changed) {
        store.updateIssue(key, { reason: result.ok ? "Tirion changed nothing (it may have judged the issue a false positive)" : `Tirion did not finish: ${result.outcome}` });
      } else {
        store.updateIssue(key, { commit, filesChanged: files, reason: undefined });
      }
      log.event(changed ? "fix.committed" : "fix.nochange", changed ? `committed ${commit?.slice(0, 8)} touching ${files.length} file(s)` : "no changes to commit", { agent: "tools", issue: key, data: { files, commit: commit ?? null } });
      const reported = changedFilesFromSummary(result.finalText);
      return {
        changed,
        commit: commit ?? null,
        files,
        outcome: result.outcome,
        summary: `${changed ? `Tirion changed ${files.length} file(s)` : "Tirion changed nothing"} (outcome: ${result.outcome}${reported.length ? `; it reported editing ${reported.join(", ")}` : ""}). ${result.finalText.slice(0, 1200)}`
      };
    }
  });

  const verifyChange: ToolDefinition = tool({
    name: "verify_change",
    description: "Runs the target repo's tests, pushes the branch, opens the pull request and waits for the SonarQube quality gate on it.",
    inputSchema: jsonObjectSchema({ issueKey: "string" }),
    annotations: { title: "Verify change", readOnly: false, destructive: false, idempotent: true, risk: "medium", approval: NO_APPROVAL },
    async execute(input) {
      const key = String(input.issueKey);
      const issue = requireIssue(key);
      if (!issue.commit) {
        log.info("nothing to verify: no commit", { agent: "tools", issue: key });
        return { skipped: true, testsPassed: null, gate: "NONE", prNumber: null, prUrl: null, failedConditions: [], summary: "Skipped: Tirion made no commit, so there is nothing to test or open a pull request for." };
      }
      if (config.dryRun) {
        await sleep(config.dryRunStepDelayMs);
        const gate = hashKey(key) % 3 === 1 ? "ERROR" : "OK";
        const prNumber = 1000 + (hashKey(key) % 900);
        const prUrl = `https://github.com/example/target/pull/${prNumber}`;
        store.updateIssue(key, { testsPassed: true, prNumber, prUrl, gate });
        log.event("gate.result", `(dry run) simulated SonarQube gate ${gate} on PR #${prNumber}`, { agent: "gatekeeper", issue: key, data: { gate, prNumber } });
        return { skipped: false, testsPassed: true, gate, prNumber, prUrl, failedConditions: gate === "ERROR" ? ["new_reliability_rating"] : [], summary: `Dry run: tests passed; PR #${prNumber} simulated; SonarQube gate ${gate}.` };
      }
      const git = requireGit();
      let testsPassed = true;
      let testTail = "";
      if (config.targetTestCommand) {
        log.event("tests.started", config.targetTestCommand, { agent: "tools", issue: key });
        const r = await runShell(config.targetTestCommand, config.targetRepoPath, 15 * 60 * 1000);
        testsPassed = r.code === 0 && !r.timedOut;
        testTail = r.tail.slice(-1500);
        log.event(testsPassed ? "tests.passed" : "tests.failed", `exit ${r.code}${r.timedOut ? " (timed out)" : ""}`, { agent: "tools", issue: key, data: { code: r.code, timedOut: r.timedOut } });
      }
      store.updateIssue(key, { testsPassed });
      if (!testsPassed) {
        return { skipped: false, testsPassed: false, gate: "NONE", prNumber: null, prUrl: null, failedConditions: [], summary: `Tests failed after the change; no pull request was opened. Output tail:\n${testTail}` };
      }
      if (!ctx.github || !ctx.sonar || !config.targetGitHubRepo) {
        throw new Error("GITHUB_TOKEN, TARGET_GITHUB_REPO and SONAR_TOKEN are needed to open a pull request and read its quality gate");
      }
      const branch = issue.branch ?? branchNameFor(key, issue.rule);
      await git.push(branch);
      const pr = await ctx.github.createPullRequest({
        head: branch,
        base: config.targetDefaultBranch,
        title: `fix(sonar): ${issue.message.slice(0, 70)}`,
        body: [
          `Fixes SonarQube issue \`${key}\` (rule \`${issue.rule}\`, ${issue.type}, ${issue.severity}) in \`${issue.component}\`${issue.line ? ` line ${issue.line}` : ""}.`,
          "",
          `> ${issue.message}`,
          "",
          "Opened by **Night Crew** while nobody was watching. The change was written by Tirion; Omega agents planned and reviewed it.",
          "It merges only if the SonarQube quality gate on this pull request passes and the Reviewer agent approves. Otherwise it waits here for a human.",
          "",
          `Night shift run: \`${store.get().runId}\``
        ].join("\n")
      });
      store.updateIssue(key, { prNumber: pr.number, prUrl: pr.html_url });
      log.event("pr.opened", `PR #${pr.number} ${pr.html_url}`, { agent: "tools", issue: key, data: { prNumber: pr.number } });
      const gate = await ctx.sonar.waitForGate(config.sonarProjectKey, { pullRequest: String(pr.number) }, {
        timeoutMs: 15 * 60 * 1000,
        intervalMs: 30 * 1000,
        onPoll: (g) => log.event("gate.poll", `SonarQube gate on PR #${pr.number}: ${g.status}`, { agent: "gatekeeper", issue: key })
      });
      const failedConditions = gate.conditions.filter((c) => c.status === "ERROR").map((c) => `${c.metric} ${c.actual ?? "?"} (limit ${c.threshold ?? "?"})`);
      store.updateIssue(key, { gate: gate.status });
      log.event("gate.result", `SonarQube gate ${gate.status} on PR #${pr.number}${failedConditions.length ? `: ${failedConditions.join("; ")}` : ""}`, { agent: "gatekeeper", issue: key, data: { gate: gate.status, failedConditions } });
      return { skipped: false, testsPassed, gate: gate.status, prNumber: pr.number, prUrl: pr.html_url, failedConditions, summary: `Tests ${config.targetTestCommand ? "passed" : "not configured"}. PR #${pr.number} opened at ${pr.html_url}. SonarQube quality gate: ${gate.status}${failedConditions.length ? ` (failing: ${failedConditions.join("; ")})` : ""}.` };
    }
  });

  const mergeOrHold: ToolDefinition = tool({
    name: "merge_or_hold",
    description: "Merges the pull request only when the Reviewer said merge AND the SonarQube gate is OK. Otherwise leaves it open with a note for a human.",
    inputSchema: jsonObjectSchema({ issueKey: "string", review: "string" }),
    annotations: { title: "Merge or hold", readOnly: false, destructive: false, idempotent: true, risk: "medium", approval: NO_APPROVAL },
    async execute(input) {
      const key = String(input.issueKey);
      const issue = requireIssue(key);
      const decision = parseReviewDecision(String(input.review ?? ""));
      const finish = (status: "merged" | "held" | "failed" | "skipped", reason: string, extra: JsonObject = {}) => {
        store.updateIssue(key, { status, verdict: decision.decision, reason, finishedAt: now() });
        log.event("issue.finished", `${status}: ${reason}`, { agent: "gatekeeper", issue: key, data: { status, gate: issue.gate ?? null, prNumber: issue.prNumber ?? null, decision: decision.decision } });
        return { action: status, decision: decision.decision, reason, gate: issue.gate ?? null, prNumber: issue.prNumber ?? null, prUrl: issue.prUrl ?? null, summary: `${status}: ${reason}`, ...extra };
      };
      if (issue.status === "merged") return finish("merged", issue.reason ?? "already merged before the restart");
      if (!issue.commit) return finish("failed", issue.reason ?? "no change was produced");
      if (issue.testsPassed === false) return finish("failed", "the target repo's tests failed after the change; branch kept locally, no pull request opened");
      if (!issue.prNumber) return finish("failed", "no pull request was opened");
      const gateOk = issue.gate === "OK";
      const canMerge = decision.decision === "merge" && gateOk && config.mergePolicy === "auto";
      if (canMerge) {
        if (!config.dryRun) {
          const r = await ctx.github!.merge(issue.prNumber);
          if (!r.merged) return finish("held", `GitHub refused the merge: ${r.message ?? "unknown"}`);
          await ctx.github!.comment(issue.prNumber, `Merged by Night Crew: SonarQube gate OK, Reviewer said: ${decision.reason}`);
        }
        return finish("merged", `gate OK and reviewer approved: ${decision.reason}`);
      }
      const why = !gateOk ? `SonarQube gate is ${issue.gate ?? "unknown"}; the crew never merges past a failing gate` : config.mergePolicy === "hold" ? `merge policy is "hold": ${decision.reason}` : `reviewer held it: ${decision.reason}`;
      if (!config.dryRun && ctx.github) {
        await ctx.github.comment(issue.prNumber, `Night Crew held this pull request for a human.\n\n- SonarQube gate: **${issue.gate ?? "unknown"}**\n- Reviewer: ${decision.decision} ("${decision.reason}")\n\nNothing merges past a failing gate or a hesitant reviewer.`);
        await ctx.github.addLabels(issue.prNumber, ["night-crew", "needs-human"]);
      }
      return finish("held", why);
    }
  });

  return { prepareBranch, tirionFix, verifyChange, mergeOrHold };
}

/** Three made-up SonarQube issues for `--dry-run`, so the whole pipeline can be exercised offline. */
export function fixtureIssues(): Array<{ key: string; rule: string; severity: string; type: string; component: string; line?: number; message: string; effort?: string }> {
  return [
    { key: "AYdryrun0001", rule: "typescript:S1854", severity: "MAJOR", type: "CODE_SMELL", component: "src/example/cache.ts", line: 42, message: "Remove this useless assignment to variable \"ttl\".", effort: "1min" },
    { key: "AYdryrun0002", rule: "typescript:S2259", severity: "CRITICAL", type: "BUG", component: "src/example/parser.ts", line: 118, message: "\"result\" may be null here; check it before dereferencing.", effort: "10min" },
    { key: "AYdryrun0003", rule: "typescript:S3776", severity: "CRITICAL", type: "CODE_SMELL", component: "src/example/router.ts", line: 7, message: "Refactor this function to reduce its Cognitive Complexity from 23 to the 15 allowed.", effort: "13min" }
  ];
}
