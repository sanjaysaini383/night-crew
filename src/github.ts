/**
 * GitHub REST client for the target repository: open the pull request, read its checks,
 * merge it only when the Gatekeeper says the SonarQube gate passed.
 */
export interface PullRequest {
  number: number;
  html_url: string;
  head: { sha: string; ref: string };
  state: string;
  merged?: boolean;
}

export class GitHubClient {
  private readonly fetchImpl: typeof fetch;

  constructor(private readonly repo: string, private readonly token: string, fetchImpl?: typeof fetch) {
    this.fetchImpl = fetchImpl ?? fetch;
  }

  private async call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await this.fetchImpl(`https://api.github.com/repos/${this.repo}${path}`, {
      method,
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${this.token}`,
        "X-GitHub-Api-Version": "2022-11-28",
        ...(body ? { "Content-Type": "application/json" } : {})
      },
      body: body ? JSON.stringify(body) : undefined
    });
    if (!res.ok) throw new Error(`GitHub ${method} ${path} failed: HTTP ${res.status} ${await res.text()}`);
    return (res.status === 204 ? ({} as T) : ((await res.json()) as T));
  }

  async findOpenPullRequest(headBranch: string): Promise<PullRequest | undefined> {
    const owner = this.repo.split("/")[0];
    const prs = await this.call<PullRequest[]>("GET", `/pulls?state=open&head=${encodeURIComponent(`${owner}:${headBranch}`)}`);
    return prs[0];
  }

  async createPullRequest(input: { head: string; base: string; title: string; body: string }): Promise<PullRequest> {
    const existing = await this.findOpenPullRequest(input.head);
    if (existing) return existing;
    return this.call<PullRequest>("POST", "/pulls", input);
  }

  async comment(prNumber: number, body: string): Promise<void> {
    await this.call("POST", `/issues/${prNumber}/comments`, { body });
  }

  async addLabels(prNumber: number, labels: string[]): Promise<void> {
    try {
      await this.call("POST", `/issues/${prNumber}/labels`, { labels });
    } catch {
      // labels are decoration; a missing label must not fail the night
    }
  }

  async merge(prNumber: number, method: "squash" | "merge" | "rebase" = "squash"): Promise<{ merged: boolean; sha?: string; message?: string }> {
    return this.call("PUT", `/pulls/${prNumber}/merge`, { merge_method: method });
  }
}
