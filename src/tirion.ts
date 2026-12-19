/**
 * Tirion, Sonar's coding agent, is the only thing that edits code. The Omega crew hands it a
 * precise task, runs it headless through Omega's CommandSubagentRunner, and keeps a record of
 * what was asked and what came back for every attempt.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { delimiter, isAbsolute, join, posix, win32 } from "node:path";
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
  /** --prompt-permission-mode: allow-and-record (Tirion's default), auto-approve-ask, or fail-on-ask. */
  permissionMode?: string;
  /** Pass --allow-network (default true). Headless Tirion denies network requests without it, which breaks Vortex and package installs. */
  allowNetwork?: boolean;
  /** --result-file: where Tirion writes the result-json aggregate, whatever stdout holds. */
  resultFile?: string;
  /** --output-last-message: where Tirion writes the final assistant message. */
  answerFile?: string;
  /** Anything else, e.g. ["--access", "auto", "--build-base-model", "<model>"]. */
  extraArgs?: readonly string[];
}

/**
 * The headless Tirion command line (Tirion 0.5: `tirion help headless`). The answer comes back as one
 * JSON object on stdout and, when `resultFile` is set, in that file too. Exit 143 means the timeout hit.
 */
export function buildTirionArgs(prompt: string, options: TirionArgsOptions): string[] {
  const args = ["--prompt", prompt, "--cd", options.cwd, "--format", "result-json", "--quiet", "--timeout", String(Math.max(30, Math.floor(options.timeoutSeconds)))];
  if (options.allowNetwork ?? true) args.push("--allow-network");
  if (options.permissionMode) args.push("--prompt-permission-mode", options.permissionMode);
  if (options.resultFile) args.push("--result-file", options.resultFile);
  if (options.answerFile) args.push("--output-last-message", options.answerFile);
  if (options.extraArgs?.length) args.push(...options.extraArgs);
  return args;
}

export interface ParsedTirionResult {
  finalText: string;
  /** `completed`, `failed`, `cancelled` ... : Tirion's outcome status. */
  outcome: string;
  sessionId?: string;
  usage?: Record<string, unknown>;
  /** Tirion's own error line, when the run failed before or during the work. */
  error?: string;
  exitCode?: number;
  modelSteps?: number;
  toolCalls?: number;
}

const TEXT_FIELDS = ["final_text", "final_message", "answer", "text", "result"];

function firstString(obj: Record<string, unknown>, keys: readonly string[]): string | undefined {
  for (const key of keys) {
    const value = obj[key];
    if (typeof value === "string" && value.trim()) return value;
  }
  return undefined;
}

/**
 * Pulls Tirion's `result-json` aggregate out of stdout or the result file, ignoring anything printed
 * around it. Understands the schema_version 1 shape (`outcome: { status }`, `exit_code`, `error`) and
 * the flat shape (`outcome: "completed"`, `final_text`).
 */
export function parseTirionResult(stdout: string): ParsedTirionResult | undefined {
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
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(candidate) as Record<string, unknown>;
    } catch {
      continue;
    }
    const looksLikeResult = "schema_version" in parsed || "outcome" in parsed || "exit_code" in parsed || typeof parsed.final_text === "string";
    if (!looksLikeResult) continue;
    const outcomeRaw = parsed.outcome;
    const outcomeObj = typeof outcomeRaw === "object" && outcomeRaw !== null ? (outcomeRaw as Record<string, unknown>) : undefined;
    const outcome = typeof outcomeRaw === "string" ? outcomeRaw : typeof outcomeObj?.status === "string" ? outcomeObj.status : "unknown";
    const error = typeof parsed.error === "string" ? parsed.error : typeof outcomeObj?.error === "string" ? outcomeObj.error : undefined;
    const finalText = firstString(parsed, TEXT_FIELDS) ?? (outcomeObj ? firstString(outcomeObj, TEXT_FIELDS) : undefined) ?? (error ? `Tirion error: ${error}` : "");
    const result: ParsedTirionResult = { finalText, outcome };
    if (typeof parsed.session_id === "string") result.sessionId = parsed.session_id;
    if (typeof parsed.usage === "object" && parsed.usage !== null) result.usage = parsed.usage as Record<string, unknown>;
    if (error) result.error = error;
    if (typeof parsed.exit_code === "number") result.exitCode = parsed.exit_code;
    if (typeof parsed.model_steps === "number") result.modelSteps = parsed.model_steps;
    const tools = parsed.tools as Record<string, unknown> | undefined;
    if (tools && typeof tools.calls === "number") result.toolCalls = tools.calls;
    return result;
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
  allowNetwork?: boolean;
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
  const resultFile = join(options.recordDir, `tirion.${options.attempt}.result.json`);
  const answerFile = join(options.recordDir, `tirion.${options.attempt}.answer.md`);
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

  const tirionEnv = tirionEnvironment(process.env);
  const runner = options.runner ?? new CommandSubagentRunner({ defaultTimeoutMs: (options.timeoutSeconds + 60) * 1000 });
  const sandbox = options.sandbox ?? new LocalSandbox(options.cwd);
  const profile = createShellSubagentProfile({
    id: "tirion",
    name: "Tirion (Sonar coding agent)",
    command: resolveBinary(options.bin),
    args: buildTirionArgs(options.prompt, { cwd: options.cwd, timeoutSeconds: options.timeoutSeconds, permissionMode: options.permissionMode, allowNetwork: options.allowNetwork, resultFile, answerFile, extraArgs: options.extraArgs }),
    cwd: options.cwd,
    env: tirionEnv,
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

  // Prefer the result file Tirion wrote; fall back to whatever reached stdout.
  let fileText = "";
  try {
    fileText = readFileSync(resultFile, "utf8");
  } catch {
    // no result file: the run may have died before writing it
  }
  const parsed = parseTirionResult(fileText) ?? parseTirionResult(run.stdout);
  let answer = "";
  try {
    answer = readFileSync(answerFile, "utf8").trim();
  } catch {
    // no answer file: Tirion produced no final message
  }
  const failedStatus = parsed?.outcome === "failed" || parsed?.outcome === "cancelled";
  const finalText = answer || parsed?.finalText || (parsed?.error ? `Tirion error: ${parsed.error}` : run.stdout.trim());
  const result: TirionResult = {
    ok: run.exitCode === 0 && !run.timedOut && !failedStatus,
    outcome: run.timedOut ? "timed_out" : parsed?.outcome && parsed.outcome !== "unknown" ? parsed.outcome : run.exitCode === 0 ? "completed" : `exit_${run.exitCode}`,
    finalText,
    sessionId: parsed?.sessionId,
    exitCode: run.exitCode,
    durationMs: Date.now() - startedAt,
    timedOut: run.timedOut,
    usage: parsed?.usage,
    stderrTail: run.stderr.slice(-2000)
  };
  writeFileSync(recordPath, JSON.stringify({ prompt: options.prompt, command: run.command, args: run.args.map((a) => (a === options.prompt ? "<prompt>" : a)), result, tirion: parsed ?? null, evidence: run.evidence }, null, 2), "utf8");
  return result;
}

/** The OS variables a child process needs to start at all; everything else from this process is kept out. */
const BASE_ENV_KEYS = ["PATH", "Path", "PATHEXT", "SystemRoot", "SYSTEMROOT", "ComSpec", "COMSPEC", "windir", "TEMP", "TMP", "TMPDIR", "HOME", "USERPROFILE", "HOMEDRIVE", "HOMEPATH", "APPDATA", "LOCALAPPDATA", "ProgramData", "USERNAME", "USER", "LOGNAME", "SHELL", "LANG", "LC_ALL", "TERM", "ProgramFiles", "ProgramFiles(x86)", "CommonProgramFiles", "NUMBER_OF_PROCESSORS", "PROCESSOR_ARCHITECTURE", "SSL_CERT_FILE", "HTTPS_PROXY", "HTTP_PROXY", "NO_PROXY", "https_proxy", "http_proxy", "no_proxy"];

/**
 * The environment the Tirion subprocess gets: the OS basics, every TIRION_* variable (provider profile,
 * base model, offline mode), and an explicit TIRION_HOME so Tirion finds its settings and credentials
 * even when the sandbox does not inherit the parent's environment. API keys of this process are not passed on.
 */
export function tirionEnvironment(env: NodeJS.ProcessEnv, platform = process.platform): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of BASE_ENV_KEYS) if (env[key]) out[key] = env[key] as string;
  for (const [key, value] of Object.entries(env)) if (key.startsWith("TIRION_") && value) out[key] = value;
  if (!out.TIRION_HOME) {
    const home = platform === "win32" ? env.LOCALAPPDATA && win32.join(env.LOCALAPPDATA, "Tirion") : env.HOME && posix.join(env.HOME, ".tirion");
    if (home) out.TIRION_HOME = home;
  }
  return out;
}

/** Reads the "CHANGED FILES:" line out of Tirion's summary, when it wrote one. */
export function changedFilesFromSummary(text: string): string[] {
  const match = /CHANGED FILES:\s*(.+)/i.exec(text);
  if (!match) return [];
  const list = match[1].trim();
  if (/^none\b/i.test(list)) return [];
  return list.split(/[,\n]/).map((s) => s.trim().replace(/^[-*]\s*/, "")).filter(Boolean);
}
