/**
 * Writes omega.workflow.json from the code-defined workflow, so `omega workflow validate`
 * and Studio (`omega dev`) can show the same graph the crew runs at night.
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { workflowToMermaid } from "@future-agi/omega-core";
import { createCrewAgents } from "../src/agents.js";
import { RunStore } from "../src/checkpoint.js";
import { loadConfig } from "../src/config.js";
import { RunLogger } from "../src/log.js";
import { createCrewTools } from "../src/tools.js";
import { createIssueWorkflow } from "../src/workflow.js";

const scratch = mkdtempSync(join(tmpdir(), "night-crew-export-"));
try {
  const config = loadConfig({}, { dryRun: true }, scratch);
  const store = RunStore.create(scratch, { runId: "export", startedAt: new Date().toISOString(), deadlineAt: new Date().toISOString(), dryRun: true, model: "echo", targetRepo: "-", sonarProjectKey: "-" });
  const log = new RunLogger(store.runDir, true);
  const agents = createCrewAgents("echo");
  const tools = createCrewTools({ config, store, log });
  const { workflow } = createIssueWorkflow(agents, tools);
  writeFileSync("omega.workflow.json", `${JSON.stringify(workflow, null, 2)}\n`, "utf8");
  writeFileSync("docs/workflow.mmd", `${workflowToMermaid(workflow)}\n`, "utf8");
  console.log(`wrote omega.workflow.json (${workflow.nodes.length} nodes) and docs/workflow.mmd`);
} finally {
  rmSync(scratch, { recursive: true, force: true });
}
