/**
 * Tirion, Sonar's coding agent, is the only thing that edits code. The Omega crew hands it a
 * precise task, runs it headless through Omega's CommandSubagentRunner, and keeps a record of
 * what was asked and what came back for every attempt.
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { delimiter, isAbsolute, join } from "node:path";
import { CommandSubagentRunner, LocalSandbox, createShellSubagentProfile, type Sandbox, type SubagentRunParent } from "@future-agi/omega-core";
import type { IssueRecord } from "./checkpoint.js";

export interface TirionResult {
  ok: boolean;
  outcome: string;
  finalText: string;
  sessionId?: string;
  exitCode: number;
  durationMs: number;
  timedOut: boolean;
  usage?: Record<string, unknown>;
  stderrTail: string;
}

/** Finds `tirion` on PATH, trying the Windows extensions too. Returns the name unchanged if nothing matches. */
export function resolveBinary(bin: string, env: NodeJS.ProcessEnv = process.env, platform = process.platform): string {
  if (isAbsolute(bin) || bin.includes("/") || bin.includes("\\")) return bin;
  const exts = platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];
  for (const dir of (env.PATH ?? env.Path ?? "").split(delimiter)) {
    if (!dir) continue;
    for (const ext of exts) {
      const candidate = join(dir, `${bin}${ext}`);
      if (existsSync(candidate)) return candidate;
    }
  }
  return bin;
}

export interface TirionArgsOptions {
  cwd: string;
  timeoutSeconds: number;
  permissionMode?: string;
  extraArgs?: readonly string[];
}

/** The headless Tirion command line: the answer comes back on stdout as one JSON object. */
export function buildTirionArgs(prompt: string, options: TirionArgsOptions): string[] {
  const args = ["--prompt", prompt, "--cd", options.cwd, "--format", "result-json", "--timeout", String(Math.max(30, Math.floor(options.timeoutSeconds)))];
  if (options.permissionMode) args.push("--prompt-permission-mode", options.permissionMode);
  if (options.extraArgs?.length) args.push(...options.extraArgs);
  return args;
}

/** Pulls the final `result-json` object out of stdout, ignoring anything printed around it. */
export function parseTirionResult(stdout: string): { finalText: string; outcome: string; sessionId?: string; usage?: Record<string, unknown> } | undefined {
  const trimmed = stdout.trim();
  if (!trimmed) return undefined;
  const candidates: string[] = [];
  let depth = 0;
  let start = -1;
  for (let i = 0; i < trimmed.length; i += 1) {
    const ch = trimmed[i];
    if (ch === "{") {
      if (depth === 0) start = i;
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0 && start >= 0) {
        candidates.push(trimmed.slice(start, i + 1));
        start = -1;
      }
    }
  }
  for (const candidate of candidates.reverse()) {
    try {
      const parsed = JSON.parse(candidate) as Record<string, unknown>;
      if (typeof parsed.final_text === "string" || typeof parsed.outcome === "string") {
        return {
          finalText: typeof parsed.final_text === "string" ? parsed.final_text : "",
          outcome: typeof parsed.outcome === "string" ? parsed.outcome : "unknown",
          sessionId: typeof parsed.session_id === "string" ? parsed.session_id : undefined,
          usage: typeof parsed.usage === "object" && parsed.usage !== null ? (parsed.usage as Record<string, unknown>) : undefined
        };
      }
    } catch {
      // not the result object; keep looking
    }
  }
  return undefined;
}

/** The task Tirion gets for one SonarQube issue, built from the issue and the Planner's instructions. */
export function buildFixPrompt(issue: Pick<IssueRecord, "key" | "rule" | "severity" | "type" | "component" | "line" | "message">, planInstructions: string): string {
  const where = issue.line ? `${issue.component} (line ${issue.line})` : issue.component;
  return [
    `You are fixing one SonarQube issue in this repository. Make the smallest correct change.`,
    ``,
    `Issue key: ${issue.key}`,
    `Rule: ${issue.rule} (${issue.type}, ${issue.severity})`,
    `Location: ${where}`,
    `SonarQube says: ${issue.message}`,
    ``,
    `Plan from the Night Crew planner:`,
    planInstructions.trim() || "(no extra instructions)",
    ``,
    `Rules:`,
    `1. Change only what this issue needs. Do not refactor unrelated code or reformat files.`,
    `2. Keep behaviour the same; existing tests must still pass. Run the relevant tests if there are any.`,
    `3. Do not edit SonarQube configuration, quality profiles, or add suppression comments to silence the rule.`,
    `4. Do not commit or push; the crew commits after you finish.`,
    `5. If the issue is a false positive or unsafe to fix automatically, change nothing and say so.`,
    ``,
    `Finish with a short summary starting with "SUMMARY:" and a line "CHANGED FILES:" listing the files you edited (or "none").`
  ].join("\n");
}

export interface RunTirionOptions {
  bin: string;
  cwd: string;
  prompt: string;
  timeoutSeconds: number;
  attempt: number;
  recordDir: string;
  dryRun: boolean;
  permissionMode?: string;
  extraArgs?: readonly string[];
  runner?: CommandSubagentRunner;
  sandbox?: Sandbox;
  parent?: SubagentRunParent;
  onProgress?: (line: string) => void;
}

/** Runs one Tirion task and writes `tirion.<attempt>.json` next to the issue's checkpoint. */
export async function runTirion(options: RunTirionOptions): Promise<TirionResult> {
  mkdirSync(options.recordDir, { recursive: true });
  const recordPath = join(options.recordDir, `tirion.${options.attempt}.json`);
  const startedAt = Date.now();

  if (options.dryRun) {
    const result: TirionResult = {
      ok: true,
      outcome: "completed",
      finalText: `SUMMARY: (dry run) Tirion was not called. The prompt was recorded.\nCHANGED FILES: none`,
      exitCode: 0,
      durationMs: 5,
      timedOut: false,
      stderrTail: ""
    };
    writeFileSync(recordPath, JSON.stringify({ dryRun: true, prompt: options.prompt, result }, null, 2), "utf8");
    return result;
  }

  const runner = options.runner ?? new CommandSubagentRunner({ defaultTimeoutMs: (options.timeoutSeconds + 60) * 1000 });
  const sandbox = options.sandbox ?? new LocalSandbox(options.cwd);
  const profile = createShellSubagentProfile({
    id: "tirion",
    name: "Tirion (Sonar coding agent)",
    command: resolveBinary(options.bin),
    args: buildTirionArgs(options.prompt, { cwd: options.cwd, timeoutSeconds: options.timeoutSeconds, permissionMode: options.permissionMode, extraArgs: options.extraArgs }),
    cwd: options.cwd,
    timeoutMs: (options.timeoutSeconds + 60) * 1000,
    description: "Edits code to fix one SonarQube issue."
  });

  const run = await runner.run({
    task: options.prompt,
    profile,
    sandbox,
    parent: options.parent,
    onStderrChunk: (chunk) => {
      const line = chunk.trim().split("\n").at(-1);
      if (line && options.onProgress) options.onProgress(line);
    }
  });

  const parsed = parseTirionResult(run.stdout);
  const result: TirionResult = {
    ok: run.exitCode === 0 && !run.timedOut && (parsed?.outcome ?? "completed") !== "failed",
    outcome: run.timedOut ? "timed_out" : parsed?.outcome ?? (run.exitCode === 0 ? "completed" : `exit_${run.exitCode}`),
    finalText: parsed?.finalText ?? run.stdout.trim(),
    sessionId: parsed?.sessionId,
    exitCode: run.exitCode,
    durationMs: Date.now() - startedAt,
    timedOut: run.timedOut,
    usage: parsed?.usage,
    stderrTail: run.stderr.slice(-2000)
  };
  writeFileSync(recordPath, JSON.stringify({ prompt: options.prompt, command: run.command, args: run.args.map((a) => (a === options.prompt ? "<prompt>" : a)), result, evidence: run.evidence }, null, 2), "utf8");
  return result;
}

/** Reads the "CHANGED FILES:" line out of Tirion's summary, when it wrote one. */
export function changedFilesFromSummary(text: string): string[] {
  const match = /CHANGED FILES:\s*(.+)/i.exec(text);
  if (!match) return [];
  const list = match[1].trim();
  if (/^none\b/i.test(list)) return [];
  return list.split(/[,\n]/).map((s) => s.trim().replace(/^[-*]\s*/, "")).filter(Boolean);
}
