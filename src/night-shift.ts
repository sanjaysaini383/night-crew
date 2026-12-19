/**
 * Night Crew entry point.
 *
 *   npm run night                 start a new night shift
 *   npm run night:resume          continue the latest unfinished run after a crash or kill
 *   npm run smoke                 offline dry run with fixture issues and the echo model
 *   npm run report -- <runId>     rebuild MORNING_REPORT.md for a run
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { jsonObjectOutput, type AgentWorkflowCheckpoint, type AgentWorkflowRunOutput, type AgentWorkflowStepResult, type JsonObject } from "@future-agi/omega-core";
import { createCrewAgents } from "./agents.js";
import { createCrewApp, resolveModel } from "./app.js";
import { RunStore, newRunId, readJson, writeJsonAtomic, type IssueRecord } from "./checkpoint.js";
import { loadConfig, parseArgs, type CrewConfig } from "./config.js";
import { Git } from "./git.js";
import { GitHubClient } from "./github.js";
import { RunLogger, asJson, readEvents } from "./log.js";
import { renderMorningReport } from "./report.js";
import { SonarClient, prioritizeIssues, type SonarIssue } from "./sonar.js";
import { createCrewTools, fixtureIssues } from "./tools.js";
import { createIssueWorkflow } from "./workflow.js";

interface SavedCheckpoint {
  workflowRunId: string;
  savedAt: string;
  checkpoint: AgentWorkflowCheckpoint;
  steps: AgentWorkflowStepResult[];
}

/** Minimal .env loader so the crew needs no extra dependency. Existing variables win. */
export function loadDotEnv(path: string, env: NodeJS.ProcessEnv = process.env): void {
  if (!existsSync(path)) return;
  for (const raw of readFileSync(path, "utf8").split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1);
    if (env[key] === undefined || env[key] === "") env[key] = value;
  }
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function main(): Promise<void> {
  loadDotEnv(resolve(process.cwd(), ".env"));
  const args = parseArgs(process.argv.slice(2));
  const config = loadConfig(process.env, args);

  if (args.reportOnly) {
    const id = args.reportOnly === true ? RunStore.latestRunId(config.runsDir, { unfinished: false, dryRun: config.dryRun }) : args.reportOnly;
    if (!id) throw new Error("No run to report on");
    const store = RunStore.load(config.runsDir, id);
    const report = renderMorningReport({ state: store.get(), events: readEvents(store.runDir) });
    writeFileSync(join(store.runDir, "MORNING_REPORT.md"), report, "utf8");
    console.log(report);
    return;
  }

  let store: RunStore;
  let resumed = false;
  if (args.resume) {
    const id = args.resume === true ? RunStore.latestRunId(config.runsDir, { dryRun: config.dryRun }) : args.resume;
    if (!id) throw new Error("No unfinished run to resume. Start one with `npm run night`.");
    store = RunStore.load(config.runsDir, id);
    store.update((s) => s.resumedAt.push(new Date().toISOString()));
    resumed = true;
  } else {
    const startedAt = new Date();
    store = RunStore.create(config.runsDir, {
      runId: `${config.dryRun ? "dry-" : ""}${newRunId(startedAt)}`,
      startedAt: startedAt.toISOString(),
      deadlineAt: new Date(startedAt.getTime() + config.nightShiftHours * 3_600_000).toISOString(),
      dryRun: config.dryRun,
      model: resolveModel(config).description,
      targetRepo: config.dryRun ? "(dry run: fixture issues)" : config.targetGitHubRepo ?? config.targetRepoPath,
      sonarProjectKey: config.sonarProjectKey
    });
  }

  // Omega's tool journal lives in the run folder, so a resume can tell a finished tool call from an interrupted one.
  process.env.OMEGA_TOOL_JOURNAL_DIR = join(store.runDir, "omega-journal");

  const log = new RunLogger(store.runDir);
  const state = store.get();
  const deadline = new Date(state.deadlineAt).getTime();
  log.event(resumed ? "run.resumed" : "run.started", resumed ? `resuming run ${state.runId}; ${JSON.stringify(store.counts())}` : `night shift ${state.runId} until ${state.deadlineAt} (${config.nightShiftHours} h)`, {
    data: { runId: state.runId, dryRun: config.dryRun, model: resolveModel(config).description, mergePolicy: config.mergePolicy, pid: process.pid }
  });

  const { agentModel } = resolveModel(config);
  const agents = createCrewAgents(agentModel);
  const git = config.dryRun ? undefined : new Git(config.targetRepoPath);
  const sonar = config.dryRun ? undefined : new SonarClient({ hostUrl: config.sonarHostUrl, token: config.sonarToken, organization: config.sonarOrganization });
  const github = config.dryRun || !config.githubToken || !config.targetGitHubRepo ? undefined : new GitHubClient(config.targetGitHubRepo, config.githubToken);
  const tools = createCrewTools({ config, store, log, git, sonar, github });
  const app = createCrewApp(config, agents, store.runDir);
  const workflow = createIssueWorkflow(agents, tools);

  const startedAtMs = new Date(state.startedAt).getTime();
  const beat = () => {
    const counts = store.counts();
    const current = store.get().issues.find((i) => i.status === "in_progress");
    store.update((s) => {
      s.lastHeartbeatAt = new Date().toISOString();
    });
    log.heartbeat({ uptimeMinutes: Math.round((Date.now() - startedAtMs) / 60000), minutesLeft: Math.max(0, Math.round((deadline - Date.now()) / 60000)), current: current?.key ?? null, ...counts });
  };
  beat();
  const heartbeat = setInterval(beat, 60_000);

  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, () => {
      log.event("run.signal", `${signal} received; state is checkpointed, exiting. Resume with: npm run night:resume`);
      clearInterval(heartbeat);
      process.exit(130);
    });
  }

  const scout = async (): Promise<number> => {
    store.update((s) => {
      s.scans += 1;
    });
    let found: SonarIssue[];
    if (config.dryRun) {
      found = fixtureIssues();
    } else {
      found = await sonar!.openIssues(config.sonarProjectKey, { branch: config.targetDefaultBranch });
    }
    const known = new Set(store.get().issues.map((i) => i.key));
    const fresh = prioritizeIssues(found.filter((i) => !known.has(i.key))).slice(0, 50);
    log.event("scout.scanned", `${found.length} open issue(s) in SonarQube, ${fresh.length} new to the queue`, { agent: "scout", data: { found: found.length, fresh: fresh.length } });
    if (fresh.length === 0) return 0;

    let ordered = fresh;
    const skips: Array<{ key: string; reason: string }> = [];
    if (agentModel === "echo") {
      log.info("Scout is on the echo model; using deterministic priority (bugs first, then severity, then effort)", { agent: "scout" });
    } else {
      try {
        const result = await app.runJson("scout", JSON.stringify(fresh, null, 1), {
          sessionId: `scout-${state.runId}-${store.get().scans}`,
          includeRaw: true,
          output: jsonObjectOutput({ order: ["string"], skip: [{ key: "string", reason: "string" }], notes: "string" }, { description: "The order to work in, the issues to skip with a reason, and a short note." })
        });
        const value = (result as { value?: { order?: string[]; skip?: Array<{ key: string; reason: string }>; notes?: string } }).value;
        if (value?.order?.length) {
          const byKey = new Map(fresh.map((i) => [i.key, i]));
          const picked = value.order.map((k) => byKey.get(k)).filter((i): i is SonarIssue => Boolean(i));
          const rest = fresh.filter((i) => !value.order!.includes(i.key) && !value.skip?.some((s) => s.key === i.key));
          ordered = [...picked, ...rest];
          for (const s of value.skip ?? []) if (byKey.has(s.key)) skips.push(s);
          log.event("scout.planned", `Scout ordered ${picked.length} issue(s), skipped ${skips.length}: ${value.notes ?? ""}`, { agent: "scout" });
        } else {
          log.warn("Scout did not return a usable order; using deterministic priority", { agent: "scout" });
        }
      } catch (error) {
        log.warn(`Scout failed (${String(error).slice(0, 200)}); using deterministic priority`, { agent: "scout" });
      }
    }
    const added = store.enqueue([...ordered, ...skips.map((s) => fresh.find((i) => i.key === s.key)!)]);
    for (const s of skips) store.updateIssue(s.key, { status: "skipped", reason: `Scout skipped it: ${s.reason}`, finishedAt: new Date().toISOString() });
    log.event("scout.queued", `${added} issue(s) queued`, { agent: "scout->planner", data: { added, skipped: skips.length } });
    return added;
  };

  const runIssue = async (issue: IssueRecord): Promise<void> => {
    const key = issue.key;
    const ckptPath = join(store.issueDir(key), "checkpoint.json");
    store.updateIssue(key, { status: "in_progress", startedAt: issue.startedAt ?? new Date().toISOString(), checkpointPath: ckptPath });
    let steps: AgentWorkflowStepResult[] = [];
    const onEvent = async (e: { kind: string; nodeId?: string; workflowRunId: string; checkpoint?: AgentWorkflowCheckpoint; step?: AgentWorkflowStepResult; error?: string; attempt?: number }) => {
      switch (e.kind) {
        case "workflow.checkpointed":
          if (e.checkpoint) {
            steps = [...steps.filter((s) => s.nodeId !== e.step?.nodeId), ...(e.step ? [e.step] : [])];
            const saved: SavedCheckpoint = { workflowRunId: e.workflowRunId, savedAt: new Date().toISOString(), checkpoint: e.checkpoint, steps };
            writeJsonAtomic(ckptPath, saved);
            log.event("checkpoint.saved", `superstep ${e.checkpoint.superstep} (${e.checkpoint.phase}); done: ${e.checkpoint.completedNodeIds.join(",")}; next: ${e.checkpoint.nextNodeIds.join(",") || "-"}`, { issue: key, data: { superstep: e.checkpoint.superstep, phase: e.checkpoint.phase } });
          }
          break;
        case "workflow.step.started":
          log.event("step.started", e.nodeId ?? "?", { issue: key, data: { attempt: e.attempt ?? 1 } });
          break;
        case "workflow.step.finished":
          if (e.step) steps = [...steps.filter((s) => s.nodeId !== e.step!.nodeId), e.step];
          log.event("step.finished", `${e.nodeId ?? "?"}: ${e.step?.status ?? "?"}`, { issue: key });
          break;
        case "workflow.step.retrying":
          log.warn(`${e.nodeId ?? "?"} failed, retrying (attempt ${e.attempt ?? "?"}): ${e.error ?? ""}`.slice(0, 400), { issue: key });
          break;
        case "workflow.step.failed":
          log.error(`${e.nodeId ?? "?"} failed: ${(e.error ?? "").slice(0, 400)}`, { issue: key });
          break;
        default:
          break;
      }
    };

    const input = asJson(issue) as JsonObject;
    const saved = readJson<SavedCheckpoint>(ckptPath);
    let output: AgentWorkflowRunOutput;
    if (saved && saved.checkpoint.phase !== "finished") {
      steps = saved.steps ?? [];
      log.event("issue.resumed", `picking up at ${saved.checkpoint.nextNodeIds.join(",") || saved.checkpoint.scheduledNodeIds.join(",") || "(failed step)"}; already done: ${saved.checkpoint.completedNodeIds.join(",")}`, { issue: key, data: { phase: saved.checkpoint.phase, superstep: saved.checkpoint.superstep } });
      output = await app.resumeWorkflow(workflow, input, { checkpoint: saved.checkpoint, previousSteps: saved.steps, sessionId: `issue-${key}`, onEvent });
    } else {
      log.event("issue.started", `${issue.rule} in ${issue.component}: ${issue.message}`, { issue: key, agent: "planner" });
      output = await app.runWorkflow(workflow, input, { sessionId: `issue-${key}`, onEvent });
    }
    store.updateIssue(key, { workflowRunId: output.id });
    const after = store.issue(key)!;
    if (output.status !== "succeeded") {
      const failedStep = output.steps.find((s) => s.status === "failed");
      store.updateIssue(key, { status: "failed", reason: `workflow ${output.status} at ${failedStep?.nodeId ?? "?"}: ${(failedStep?.error ?? output.statusReason ?? "").slice(0, 300)}`, finishedAt: new Date().toISOString() });
      log.error(`issue ended ${output.status} at ${failedStep?.nodeId ?? "?"}`, { issue: key });
    } else if (after.status === "in_progress") {
      store.updateIssue(key, { status: "failed", reason: "workflow finished without a merge/hold decision", finishedAt: new Date().toISOString() });
    }
  };

  try {
    if (store.get().issues.length === 0) await scout();
    while (true) {
      if (Date.now() >= deadline) {
        log.event("run.deadline", "the night shift window is over");
        break;
      }
      const attempted = store.get().issues.filter((i) => i.status !== "queued").length;
      if (attempted >= config.maxIssuesPerNight) {
        log.event("run.limit", `reached MAX_ISSUES_PER_NIGHT (${config.maxIssuesPerNight})`);
        break;
      }
      const next = store.nextIssue();
      if (!next) {
        const added = await scout();
        if (added > 0) continue;
        const wake = Math.min(deadline, Date.now() + config.rescanMinutes * 60_000);
        log.event("run.idle", `queue is empty; next SonarQube scan at ${new Date(wake).toISOString()}`);
        while (Date.now() < wake) await sleep(Math.min(30_000, Math.max(1, wake - Date.now())));
        continue;
      }
      try {
        await runIssue(next);
      } catch (error) {
        store.updateIssue(next.key, { status: "failed", reason: String(error).slice(0, 300), finishedAt: new Date().toISOString() });
        log.error(`issue crashed: ${String(error).slice(0, 400)}`, { issue: next.key });
      }
    }
  } finally {
    clearInterval(heartbeat);
  }

  store.update((s) => {
    s.finishedAt = new Date().toISOString();
  });
  const events = readEvents(store.runDir);
  let narrative: string | undefined;
  if (agentModel !== "echo") {
    try {
      const draft = renderMorningReport({ state: store.get(), events });
      const out = await app.run("reporter", `Here is tonight's report data. Write the narrative.\n\n${draft}`, { sessionId: `reporter-${state.runId}` });
      narrative = typeof out.content === "string" ? out.content : out.content.map((p) => ("text" in p ? String(p.text) : "")).join("\n");
      log.event("reporter.wrote", `${narrative.length} chars of narrative`, { agent: "reporter" });
    } catch (error) {
      log.warn(`Reporter failed: ${String(error).slice(0, 200)}; the report has tables only`, { agent: "reporter" });
    }
  }
  const report = renderMorningReport({ state: store.get(), events, narrative });
  writeFileSync(join(store.runDir, "MORNING_REPORT.md"), report, "utf8");
  log.event("run.finished", `morning report written: ${join(store.runDir, "MORNING_REPORT.md")}`, { data: { ...store.counts() } });
  console.log(`\n${report}`);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.stack ?? error.message : String(error));
  process.exit(1);
});
