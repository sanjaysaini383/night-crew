/**
 * The crew's own checkpoint: the issue queue and where each issue stands.
 * Written atomically (temp file + rename) after every change, so a process killed at any
 * moment leaves either the old state or the new one, never a torn file.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

export type IssueStatus = "queued" | "in_progress" | "merged" | "held" | "failed" | "skipped";

export interface IssueRecord {
  key: string;
  rule: string;
  severity: string;
  type: string;
  component: string;
  line?: number;
  message: string;
  effort?: string;
  status: IssueStatus;
  attempts: number;
  branch?: string;
  prNumber?: number;
  prUrl?: string;
  gate?: string;
  verdict?: string;
  reason?: string;
  startedAt?: string;
  finishedAt?: string;
  checkpointPath?: string;
  workflowRunId?: string;
  commit?: string;
  filesChanged?: string[];
  testsPassed?: boolean;
}

export interface RunState {
  readonly version: 1;
  runId: string;
  startedAt: string;
  deadlineAt: string;
  dryRun: boolean;
  model: string;
  targetRepo: string;
  sonarProjectKey: string;
  resumedAt: string[];
  lastHeartbeatAt?: string;
  scans: number;
  issues: IssueRecord[];
  finishedAt?: string;
}

export function newRunId(now = new Date()): string {
  const stamp = now.toISOString().replace(/[:.]/g, "-").replace(/-\d{3}Z$/, "Z");
  const suffix = Math.random().toString(36).slice(2, 6);
  return `${stamp}-${suffix}`;
}

export function writeJsonAtomic(path: string, value: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2), "utf8");
  renameSync(tmp, path);
}

export function readJson<T>(path: string): T | undefined {
  if (!existsSync(path)) return undefined;
  return JSON.parse(readFileSync(path, "utf8")) as T;
}

export class RunStore {
  readonly path: string;
  private state: RunState;

  private constructor(readonly runDir: string, state: RunState) {
    this.path = join(runDir, "state.json");
    this.state = state;
  }

  static create(runsDir: string, init: Omit<RunState, "version" | "resumedAt" | "scans" | "issues">): RunStore {
    const runDir = join(runsDir, init.runId);
    const store = new RunStore(runDir, { version: 1, resumedAt: [], scans: 0, issues: [], ...init });
    store.save();
    return store;
  }

  static load(runsDir: string, runId: string): RunStore {
    const runDir = join(runsDir, runId);
    const state = readJson<RunState>(join(runDir, "state.json"));
    if (!state) throw new Error(`No state.json in ${runDir}`);
    return new RunStore(runDir, state);
  }

  /** The most recent run folder matching the filter: unfinished by default, and dry runs only when asked for. */
  static latestRunId(runsDir: string, options: { unfinished?: boolean; dryRun?: boolean } = {}): string | undefined {
    const unfinished = options.unfinished ?? true;
    const dryRun = options.dryRun ?? false;
    if (!existsSync(runsDir)) return undefined;
    const candidates = readdirSync(runsDir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && existsSync(join(runsDir, d.name, "state.json")))
      .map((d) => d.name)
      .sort((a, b) => a.replace(/^dry-/, "").localeCompare(b.replace(/^dry-/, "")))
      .reverse();
    for (const id of candidates) {
      const state = readJson<RunState>(join(runsDir, id, "state.json"));
      if (!state) continue;
      if (Boolean(state.dryRun) !== dryRun) continue;
      if (!unfinished || !state.finishedAt) return id;
    }
    return undefined;
  }

  get(): Readonly<RunState> {
    return this.state;
  }

  save(): void {
    writeJsonAtomic(this.path, this.state);
  }

  update(mutate: (state: RunState) => void): Readonly<RunState> {
    mutate(this.state);
    this.save();
    return this.state;
  }

  issue(key: string): IssueRecord | undefined {
    return this.state.issues.find((i) => i.key === key);
  }

  updateIssue(key: string, patch: Partial<IssueRecord>): IssueRecord {
    const issue = this.issue(key);
    if (!issue) throw new Error(`Unknown issue ${key}`);
    Object.assign(issue, patch);
    this.save();
    return issue;
  }

  /** Adds issues the queue does not hold yet; returns how many were new. */
  enqueue(issues: readonly Omit<IssueRecord, "status" | "attempts">[]): number {
    const known = new Set(this.state.issues.map((i) => i.key));
    let added = 0;
    for (const issue of issues) {
      if (known.has(issue.key)) continue;
      this.state.issues.push({ ...issue, status: "queued", attempts: 0 });
      known.add(issue.key);
      added += 1;
    }
    this.save();
    return added;
  }

  /** The issue to work on next: an interrupted one first, then the first queued one. */
  nextIssue(): IssueRecord | undefined {
    return this.state.issues.find((i) => i.status === "in_progress") ?? this.state.issues.find((i) => i.status === "queued");
  }

  counts(): Record<IssueStatus, number> {
    const counts: Record<IssueStatus, number> = { queued: 0, in_progress: 0, merged: 0, held: 0, failed: 0, skipped: 0 };
    for (const issue of this.state.issues) counts[issue.status] += 1;
    return counts;
  }

  issueDir(key: string): string {
    return join(this.runDir, "issues", key.replace(/[^A-Za-z0-9_-]/g, "_"));
  }
}
