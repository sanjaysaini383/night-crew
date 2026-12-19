/**
 * The morning report: what the crew did, what it merged, what it held back, and what went wrong.
 * The tables are generated from the checkpoint and the event log, so they cannot drift from the
 * truth; the Reporter agent only adds a narrative on top.
 */
import type { IssueRecord, RunState } from "./checkpoint.js";
import type { LogEvent } from "./log.js";

export interface ReviewDecision {
  decision: "merge" | "hold";
  reason: string;
}

/** Reads the Reviewer's answer leniently: JSON anywhere in the text, else a keyword, else hold. */
export function parseReviewDecision(text: string): ReviewDecision {
  const match = /\{[\s\S]*\}/.exec(text);
  if (match) {
    try {
      const parsed = JSON.parse(match[0]) as { decision?: unknown; reason?: unknown };
      const decision = String(parsed.decision ?? "").toLowerCase();
      if (decision === "merge" || decision === "hold") {
        return { decision, reason: String(parsed.reason ?? "").trim() || "(no reason given)" };
      }
    } catch {
      // fall through to the keyword scan
    }
  }
  if (/\bmerge\b/i.test(text) && !/\b(do not|don't|should not|hold)\b/i.test(text)) {
    return { decision: "merge", reason: text.trim().slice(0, 300) };
  }
  return { decision: "hold", reason: text.trim() ? `Reviewer did not give a clear decision: ${text.trim().slice(0, 300)}` : "Reviewer gave no answer" };
}

function fmtMinutes(ms: number): string {
  const minutes = Math.round(ms / 60000);
  if (minutes < 60) return `${minutes} min`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

function row(cells: readonly (string | number | undefined)[]): string {
  return `| ${cells.map((c) => String(c ?? "").replace(/\|/g, "\\|").replace(/\n/g, " ")).join(" | ")} |`;
}

function issueLink(issue: IssueRecord): string {
  return issue.prUrl ? `[#${issue.prNumber}](${issue.prUrl})` : "";
}

export interface ReportInput {
  state: Readonly<RunState>;
  events: readonly LogEvent[];
  narrative?: string;
}

export function renderMorningReport({ state, events, narrative }: ReportInput): string {
  const issues = state.issues;
  const byStatus = (status: IssueRecord["status"]) => issues.filter((i) => i.status === status);
  const merged = byStatus("merged");
  const held = byStatus("held");
  const failed = byStatus("failed");
  const skipped = byStatus("skipped");
  const notStarted = byStatus("queued");
  const attempted = issues.filter((i) => i.attempts > 0).length;

  const heartbeats = events.filter((e) => e.kind === "heartbeat");
  const errors = events.filter((e) => e.kind === "error");
  const tirionCalls = events.filter((e) => e.kind === "tirion.finished");
  const tirionMs = tirionCalls.reduce((sum, e) => sum + Number(e.data?.durationMs ?? 0), 0);
  const start = new Date(state.startedAt).getTime();
  const end = new Date(state.finishedAt ?? heartbeats.at(-1)?.ts ?? state.startedAt).getTime();

  const lines: string[] = [];
  lines.push(`# Morning report: night shift ${state.runId}`);
  lines.push("");
  lines.push(`Ran unattended from ${state.startedAt} to ${state.finishedAt ?? "(still running)"} (${fmtMinutes(end - start)}).`);
  lines.push(`Target: \`${state.targetRepo}\` · SonarQube project: \`${state.sonarProjectKey}\` · Model: \`${state.model}\`${state.dryRun ? " · **DRY RUN** (no Tirion, no SonarQube, no GitHub calls)" : ""}`);
  lines.push("");
  lines.push("## Headline");
  lines.push("");
  lines.push(row(["SonarQube scans", "Issues queued", "Attempted", "Merged", "Held for a human", "Failed", "Skipped", "Not reached"]));
  lines.push(row(["---", "---", "---", "---", "---", "---", "---", "---"]));
  lines.push(row([state.scans, issues.length, attempted, merged.length, held.length, failed.length, skipped.length, notStarted.length]));
  lines.push("");

  if (state.resumedAt.length > 0) {
    lines.push("## Interruptions");
    lines.push("");
    lines.push(`The process was stopped and restarted ${state.resumedAt.length} time(s). Each restart picked up from the saved checkpoint; no finished step was repeated.`);
    for (const ts of state.resumedAt) lines.push(`- resumed at ${ts}`);
    lines.push("");
  }

  lines.push("## Merged");
  lines.push("");
  if (merged.length === 0) {
    lines.push("Nothing was merged tonight.");
  } else {
    lines.push(row(["Issue", "Rule", "File", "Gate", "PR"]));
    lines.push(row(["---", "---", "---", "---", "---"]));
    for (const i of merged) lines.push(row([i.message, i.rule, i.line ? `${i.component}:${i.line}` : i.component, i.gate, issueLink(i)]));
  }
  lines.push("");

  lines.push("## Held for a human");
  lines.push("");
  if (held.length === 0) {
    lines.push("Nothing is waiting on you.");
  } else {
    lines.push("These have an open pull request. The crew did not merge them, and says why:");
    lines.push("");
    lines.push(row(["Issue", "Rule", "Gate", "PR", "Why it was held"]));
    lines.push(row(["---", "---", "---", "---", "---"]));
    for (const i of held) lines.push(row([i.message, i.rule, i.gate, issueLink(i), i.reason]));
  }
  lines.push("");

  lines.push("## What went wrong");
  lines.push("");
  if (failed.length === 0 && skipped.length === 0 && errors.length === 0) {
    lines.push("No failures were recorded. (If that seems too good, check `events.jsonl`.)");
  } else {
    for (const i of [...failed, ...skipped]) lines.push(`- **${i.status}** ${i.rule} in ${i.component}: ${i.reason ?? "no reason recorded"} (${i.attempts} attempt${i.attempts === 1 ? "" : "s"})`);
    for (const e of errors.slice(0, 20)) lines.push(`- error at ${e.ts}${e.issue ? ` (${e.issue})` : ""}: ${e.msg}`);
    if (errors.length > 20) lines.push(`- ...and ${errors.length - 20} more errors in events.jsonl`);
  }
  lines.push("");

  lines.push("## Proof of life");
  lines.push("");
  lines.push(`- ${heartbeats.length} heartbeats${heartbeats.length ? `, first ${heartbeats[0].ts}, last ${heartbeats.at(-1)?.ts}` : ""}`);
  lines.push(`- ${tirionCalls.length} Tirion call${tirionCalls.length === 1 ? "" : "s"}, ${fmtMinutes(tirionMs)} of Tirion time in total`);
  lines.push(`- ${events.length} events in \`events.jsonl\``);
  lines.push("");

  if (narrative?.trim()) {
    lines.push("## In the crew's words");
    lines.push("");
    lines.push(narrative.trim());
    lines.push("");
  }

  lines.push("---");
  lines.push("Every number above comes from `state.json` and `events.jsonl` in this folder. Nothing merged without the SonarQube quality gate passing on the pull request.");
  lines.push("");
  return lines.join("\n");
}
