/**
 * SonarQube Cloud client: the Scout reads open issues from here, and the Gatekeeper refuses to
 * merge anything until the pull request's quality gate says OK.
 */
export interface SonarIssue {
  key: string;
  rule: string;
  severity: string;
  type: string;
  component: string;
  line?: number;
  message: string;
  effort?: string;
}

export interface QualityGateCondition {
  metric: string;
  status: string;
  actual?: string;
  threshold?: string;
}

export interface QualityGate {
  status: "OK" | "ERROR" | "NONE" | "UNKNOWN";
  conditions: QualityGateCondition[];
}

const TYPE_RANK: Record<string, number> = { BUG: 0, VULNERABILITY: 1, SECURITY_HOTSPOT: 2, CODE_SMELL: 3 };
const SEVERITY_RANK: Record<string, number> = { BLOCKER: 0, CRITICAL: 1, MAJOR: 2, MINOR: 3, INFO: 4 };

export function effortMinutes(effort: string | undefined): number {
  if (!effort) return 9999;
  let minutes = 0;
  const hours = /(\d+)h/.exec(effort);
  const mins = /(\d+)min/.exec(effort);
  if (hours) minutes += Number(hours[1]) * 60;
  if (mins) minutes += Number(mins[1]);
  return minutes || 9999;
}

/** Bugs before smells, blockers before minors, quick wins before long ones. Deterministic. */
export function prioritizeIssues(issues: readonly SonarIssue[]): SonarIssue[] {
  return [...issues].sort((a, b) => {
    const t = (TYPE_RANK[a.type] ?? 9) - (TYPE_RANK[b.type] ?? 9);
    if (t !== 0) return t;
    const s = (SEVERITY_RANK[a.severity] ?? 9) - (SEVERITY_RANK[b.severity] ?? 9);
    if (s !== 0) return s;
    const e = effortMinutes(a.effort) - effortMinutes(b.effort);
    if (e !== 0) return e;
    return a.key.localeCompare(b.key);
  });
}

/** Strips the `projectKey:` prefix SonarQube puts in front of file paths. */
export function componentPath(component: string, projectKey?: string): string {
  if (projectKey && component.startsWith(`${projectKey}:`)) return component.slice(projectKey.length + 1);
  const idx = component.indexOf(":");
  return idx >= 0 ? component.slice(idx + 1) : component;
}

export function parseIssuesResponse(json: unknown, projectKey?: string): SonarIssue[] {
  const body = json as { issues?: Array<Record<string, unknown>> };
  return (body.issues ?? []).map((raw) => ({
    key: String(raw.key),
    rule: String(raw.rule ?? ""),
    severity: String(raw.severity ?? "MAJOR"),
    type: String(raw.type ?? "CODE_SMELL"),
    component: componentPath(String(raw.component ?? ""), projectKey),
    line: typeof raw.line === "number" ? raw.line : undefined,
    message: String(raw.message ?? ""),
    effort: typeof raw.effort === "string" ? raw.effort : undefined
  }));
}

export function parseQualityGateResponse(json: unknown): QualityGate {
  const body = json as { projectStatus?: { status?: string; conditions?: Array<Record<string, unknown>> } };
  const status = body.projectStatus?.status;
  return {
    status: status === "OK" || status === "ERROR" || status === "NONE" ? status : "UNKNOWN",
    conditions: (body.projectStatus?.conditions ?? []).map((c) => ({
      metric: String(c.metricKey ?? c.metric ?? ""),
      status: String(c.status ?? ""),
      actual: c.actualValue === undefined ? undefined : String(c.actualValue),
      threshold: c.errorThreshold === undefined ? undefined : String(c.errorThreshold)
    }))
  };
}

export interface SonarClientOptions {
  hostUrl: string;
  token?: string;
  organization?: string;
  fetchImpl?: typeof fetch;
}

export class SonarClient {
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly options: SonarClientOptions) {
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private async get(path: string, params: Record<string, string | undefined>): Promise<unknown> {
    const url = new URL(`${this.options.hostUrl}${path}`);
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== "") url.searchParams.set(k, v);
    const headers: Record<string, string> = { Accept: "application/json" };
    if (this.options.token) headers.Authorization = `Bearer ${this.options.token}`;
    const res = await this.fetchImpl(url, { headers });
    if (!res.ok) throw new Error(`SonarQube ${path} failed: HTTP ${res.status} ${await res.text()}`);
    return res.json();
  }

  async openIssues(projectKey: string, options: { branch?: string; pageSize?: number } = {}): Promise<SonarIssue[]> {
    const json = await this.get("/api/issues/search", {
      componentKeys: projectKey,
      organization: this.options.organization,
      branch: options.branch,
      resolved: "false",
      statuses: "OPEN,CONFIRMED,REOPENED",
      types: "BUG,VULNERABILITY,CODE_SMELL",
      ps: String(options.pageSize ?? 200),
      s: "SEVERITY",
      asc: "false"
    });
    return prioritizeIssues(parseIssuesResponse(json, projectKey));
  }

  async qualityGate(projectKey: string, ref: { pullRequest?: string; branch?: string }): Promise<QualityGate> {
    const json = await this.get("/api/qualitygates/project_status", {
      projectKey,
      organization: this.options.organization,
      pullRequest: ref.pullRequest,
      branch: ref.branch
    });
    return parseQualityGateResponse(json);
  }

  /** Polls until the gate is computed (status is not NONE) or the time is up. */
  async waitForGate(projectKey: string, ref: { pullRequest?: string; branch?: string }, options: { timeoutMs: number; intervalMs: number; onPoll?: (gate: QualityGate) => void }): Promise<QualityGate> {
    const deadline = Date.now() + options.timeoutMs;
    let last: QualityGate = { status: "NONE", conditions: [] };
    while (Date.now() < deadline) {
      try {
        last = await this.qualityGate(projectKey, ref);
      } catch (error) {
        last = { status: "UNKNOWN", conditions: [{ metric: "error", status: String(error) }] };
      }
      options.onPoll?.(last);
      if (last.status === "OK" || last.status === "ERROR") return last;
      await new Promise((r) => setTimeout(r, options.intervalMs));
    }
    return last;
  }
}
