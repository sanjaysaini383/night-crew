/**
 * Night Crew configuration: read once from the environment and the command line.
 * Secrets stay in process.env; nothing here is ever written to a run folder.
 */
import { resolve } from "node:path";

export interface CrewConfig {
  readonly model: string;
  readonly modelBaseUrl?: string;
  readonly modelApiKey?: string;
  readonly sonarHostUrl: string;
  readonly sonarOrganization?: string;
  readonly sonarProjectKey: string;
  readonly sonarToken?: string;
  readonly targetRepoPath: string;
  readonly targetDefaultBranch: string;
  readonly targetGitHubRepo?: string;
  readonly githubToken?: string;
  readonly targetTestCommand?: string;
  readonly tirionBin: string;
  readonly tirionTimeoutSeconds: number;
  readonly nightShiftHours: number;
  readonly maxIssuesPerNight: number;
  readonly rescanMinutes: number;
  readonly mergePolicy: "auto" | "hold";
  readonly runsDir: string;
  readonly dryRun: boolean;
  /** How long each simulated Tirion/verify step takes in a dry run, so the pull-the-plug test can land mid-issue. */
  readonly dryRunStepDelayMs: number;
}

export interface CliArgs {
  readonly resume?: string | true;
  readonly dryRun: boolean;
  readonly hours?: number;
  readonly maxIssues?: number;
  readonly reportOnly?: string | true;
}

/** Parses `node night-shift.ts [--resume [runId]] [--dry-run] [--hours N] [--max-issues N] [--report-only [runId]]`. */
export function parseArgs(argv: readonly string[]): CliArgs {
  const args: { -readonly [K in keyof CliArgs]: CliArgs[K] } = { dryRun: false };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const next = argv[i + 1];
    const takesValue = next !== undefined && !next.startsWith("--");
    switch (flag) {
      case "--resume":
        args.resume = takesValue ? next : true;
        if (takesValue) i += 1;
        break;
      case "--report-only":
        args.reportOnly = takesValue ? next : true;
        if (takesValue) i += 1;
        break;
      case "--dry-run":
        args.dryRun = true;
        break;
      case "--hours":
        args.hours = Number(next);
        i += 1;
        break;
      case "--max-issues":
        args.maxIssues = Number(next);
        i += 1;
        break;
      default:
        throw new Error(`Unknown argument: ${flag}`);
    }
  }
  return args;
}

function num(value: string | undefined, fallback: number): number {
  const parsed = Number(value);
  return value !== undefined && value !== "" && Number.isFinite(parsed) ? parsed : fallback;
}

export function loadConfig(env: NodeJS.ProcessEnv, args: CliArgs, cwd = process.cwd()): CrewConfig {
  const dryRun = args.dryRun || env.NIGHT_CREW_DRY_RUN === "1";
  const model = env.OMEGA_MODEL?.trim() || "echo";
  const targetRepoPath = env.TARGET_REPO_PATH?.trim();
  if (!dryRun && !targetRepoPath) {
    throw new Error("TARGET_REPO_PATH is not set. Point it at a local clone of the repo the crew should work on, or pass --dry-run.");
  }
  if (!dryRun && !env.SONAR_TOKEN) {
    throw new Error("SONAR_TOKEN is not set. Create a user token in SonarQube Cloud, or pass --dry-run.");
  }
  const mergePolicy = env.MERGE_POLICY === "hold" ? "hold" : "auto";
  return {
    model,
    modelBaseUrl: env.OMEGA_MODEL_BASE_URL?.trim() || undefined,
    modelApiKey: env.OMEGA_MODEL_API_KEY?.trim() || undefined,
    sonarHostUrl: (env.SONAR_HOST_URL?.trim() || "https://sonarcloud.io").replace(/\/+$/, ""),
    sonarOrganization: env.SONAR_ORGANIZATION?.trim() || undefined,
    sonarProjectKey: env.SONAR_PROJECT_KEY?.trim() || "dry-run-project",
    sonarToken: env.SONAR_TOKEN,
    targetRepoPath: targetRepoPath ? resolve(targetRepoPath) : resolve(cwd, "runs", "dry-run-workspace"),
    targetDefaultBranch: env.TARGET_DEFAULT_BRANCH?.trim() || "main",
    targetGitHubRepo: env.TARGET_GITHUB_REPO?.trim() || undefined,
    githubToken: env.GITHUB_TOKEN,
    targetTestCommand: env.TARGET_TEST_COMMAND?.trim() || undefined,
    tirionBin: env.TIRION_BIN?.trim() || "tirion",
    tirionTimeoutSeconds: num(env.TIRION_TIMEOUT_SECONDS, 900),
    nightShiftHours: args.hours ?? num(env.NIGHT_SHIFT_HOURS, 6.5),
    maxIssuesPerNight: args.maxIssues ?? num(env.MAX_ISSUES_PER_NIGHT, 40),
    rescanMinutes: num(env.RESCAN_MINUTES, 20),
    mergePolicy,
    runsDir: resolve(cwd, "runs"),
    dryRun,
    dryRunStepDelayMs: num(env.DRY_RUN_STEP_DELAY_MS, 4000)
  };
}
