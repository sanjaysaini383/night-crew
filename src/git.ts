/**
 * Thin git wrapper over the target repository. Every operation is safe to repeat, which is
 * what lets a step re-run after a crash without duplicating work.
 */
import { execFile } from "node:child_process";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);

export class Git {
  constructor(readonly cwd: string) {}

  async run(args: readonly string[], options: { allowFailure?: boolean } = {}): Promise<{ stdout: string; stderr: string; code: number }> {
    try {
      const { stdout, stderr } = await execFileAsync("git", [...args], { cwd: this.cwd, maxBuffer: 16 * 1024 * 1024, env: { ...process.env, GIT_TERMINAL_PROMPT: "0" } });
      return { stdout: stdout.trim(), stderr: stderr.trim(), code: 0 };
    } catch (error) {
      const err = error as { stdout?: string; stderr?: string; code?: number; message: string };
      if (options.allowFailure) return { stdout: (err.stdout ?? "").trim(), stderr: (err.stderr ?? err.message).trim(), code: typeof err.code === "number" ? err.code : 1 };
      throw new Error(`git ${args.join(" ")} failed: ${(err.stderr ?? err.message).trim()}`);
    }
  }

  async currentBranch(): Promise<string> {
    return (await this.run(["rev-parse", "--abbrev-ref", "HEAD"])).stdout;
  }

  async branchExists(name: string): Promise<boolean> {
    return (await this.run(["rev-parse", "--verify", "--quiet", `refs/heads/${name}`], { allowFailure: true })).code === 0;
  }

  async hasChanges(): Promise<boolean> {
    return (await this.run(["status", "--porcelain"])).stdout.length > 0;
  }

  async changedFiles(): Promise<string[]> {
    const out = (await this.run(["status", "--porcelain"])).stdout;
    return out.split("\n").filter(Boolean).map((l) => l.slice(3).trim());
  }

  async headSha(): Promise<string> {
    return (await this.run(["rev-parse", "HEAD"])).stdout;
  }

  /** Puts the working tree on `branch`, created from `base` if it does not exist yet. Discards stray changes first. */
  async checkoutWorkBranch(branch: string, base: string): Promise<"created" | "reused"> {
    await this.run(["reset", "--hard"], { allowFailure: true });
    await this.run(["clean", "-fd"], { allowFailure: true });
    if (await this.branchExists(branch)) {
      await this.run(["checkout", branch]);
      return "reused";
    }
    await this.run(["checkout", base]);
    await this.run(["pull", "--ff-only"], { allowFailure: true });
    await this.run(["checkout", "-b", branch]);
    return "created";
  }

  async commitAll(message: string): Promise<string | undefined> {
    if (!(await this.hasChanges())) return undefined;
    await this.run(["add", "-A"]);
    await this.run(["-c", "user.name=Night Crew", "-c", "user.email=night-crew@users.noreply.github.com", "commit", "-m", message]);
    return this.headSha();
  }

  async push(branch: string): Promise<void> {
    await this.run(["push", "--set-upstream", "origin", branch, "--force-with-lease"]);
  }

  async diffStat(base: string): Promise<string> {
    return (await this.run(["diff", "--stat", `${base}...HEAD`], { allowFailure: true })).stdout;
  }

  async diff(base: string, maxChars = 12_000): Promise<string> {
    const out = (await this.run(["diff", `${base}...HEAD`], { allowFailure: true })).stdout;
    return out.length > maxChars ? `${out.slice(0, maxChars)}\n... (diff truncated)` : out;
  }
}

export function branchNameFor(issueKey: string, rule: string): string {
  const slug = `${rule}-${issueKey}`.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 60);
  return `night-crew/${slug}`;
}
