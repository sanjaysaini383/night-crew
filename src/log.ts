/**
 * Append-only run log. Every event goes to three places: `events.jsonl` (machine readable,
 * the unattended-run proof), `night-shift.log` (human readable) and stdout.
 */
import { appendFileSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { JsonObject, JsonValue } from "@future-agi/omega-core";

export interface LogEvent {
  readonly ts: string;
  readonly kind: string;
  readonly agent?: string;
  readonly issue?: string;
  readonly msg: string;
  readonly data?: JsonObject;
}

const SECRET_PATTERN = /(ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,}|sk-[A-Za-z0-9_-]{20,}|squ_[a-f0-9]{20,}|sqp_[a-f0-9]{20,}|Bearer\s+[A-Za-z0-9._-]{16,})/g;

/** Masks anything that looks like a token before it reaches disk. */
export function redact(text: string): string {
  return text.replace(SECRET_PATTERN, "[redacted]");
}

export class RunLogger {
  private readonly jsonlPath: string;
  private readonly textPath: string;

  constructor(readonly runDir: string, private readonly quiet = false) {
    mkdirSync(runDir, { recursive: true });
    this.jsonlPath = join(runDir, "events.jsonl");
    this.textPath = join(runDir, "night-shift.log");
  }

  event(kind: string, msg: string, extra: { agent?: string; issue?: string; data?: JsonObject } = {}): LogEvent {
    const event: LogEvent = {
      ts: new Date().toISOString(),
      kind,
      ...(extra.agent ? { agent: extra.agent } : {}),
      ...(extra.issue ? { issue: extra.issue } : {}),
      msg: redact(msg),
      ...(extra.data ? { data: JSON.parse(redact(JSON.stringify(extra.data))) as JsonObject } : {})
    };
    appendFileSync(this.jsonlPath, `${JSON.stringify(event)}\n`, "utf8");
    const who = [event.agent, event.issue].filter(Boolean).join(" ");
    const line = `${event.ts} [${kind}]${who ? ` (${who})` : ""} ${event.msg}`;
    appendFileSync(this.textPath, `${line}\n`, "utf8");
    if (!this.quiet) console.log(line);
    return event;
  }

  info(msg: string, extra?: { agent?: string; issue?: string; data?: JsonObject }): LogEvent {
    return this.event("info", msg, extra);
  }

  warn(msg: string, extra?: { agent?: string; issue?: string; data?: JsonObject }): LogEvent {
    return this.event("warn", msg, extra);
  }

  error(msg: string, extra?: { agent?: string; issue?: string; data?: JsonObject }): LogEvent {
    return this.event("error", msg, extra);
  }

  /** Proof-of-life line, written on a timer for the whole night. */
  heartbeat(data: JsonObject): LogEvent {
    return this.event("heartbeat", `alive; uptime ${String(data.uptimeMinutes ?? "?")} min`, { data });
  }
}

/** Reads every event of a run back, tolerating a torn last line. */
export function readEvents(runDir: string): LogEvent[] {
  let raw = "";
  try {
    raw = readFileSync(join(runDir, "events.jsonl"), "utf8");
  } catch {
    return [];
  }
  const events: LogEvent[] = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    try {
      events.push(JSON.parse(line) as LogEvent);
    } catch {
      // a process killed mid-write leaves a partial last line; that is expected and skipped
    }
  }
  return events;
}

export function asJson(value: unknown): JsonValue {
  return JSON.parse(JSON.stringify(value ?? null)) as JsonValue;
}
