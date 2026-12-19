/**
 * The per-issue Omega workflow. One run of this graph takes an issue from "queued" to
 * merged / held / failed. Every superstep is checkpointed, so a crash mid-issue resumes at
 * the step that was running, not at the start.
 */
import { agentStep, defineWorkflow, inputStep, outputStep, toolStep, type OmegaWorkflow, type ToolDefinition } from "@future-agi/omega-core";
import type { CrewAgents } from "./agents.js";

export interface CrewToolSet {
  prepareBranch: ToolDefinition;
  tirionFix: ToolDefinition;
  verifyChange: ToolDefinition;
  mergeOrHold: ToolDefinition;
}

export const ISSUE_WORKFLOW_ID = "night-crew-fix-issue";

export function createIssueWorkflow(agents: CrewAgents, tools: CrewToolSet): OmegaWorkflow {
  return defineWorkflow({
    id: ISSUE_WORKFLOW_ID,
    name: "Night Crew: fix one SonarQube issue",
    description: "Planner writes the task, Tirion makes the change, the gate and the Reviewer decide, and nothing merges unless SonarQube passes it.",
    steps: [
      inputStep("input", { label: "SonarQube issue", description: "One issue record from the crew's queue." }),
      agentStep("plan", agents.planner, {
        label: "Planner writes the task",
        input: [
          "Write instructions for the coding agent to fix this SonarQube issue.",
          "Issue key: {{input.key}}",
          "Rule: {{input.rule}} ({{input.type}}, {{input.severity}})",
          "File: {{input.component}} line {{input.line}}",
          "Message: {{input.message}}",
          "Estimated effort: {{input.effort}}"
        ].join("\n"),
        retry: { maxAttempts: 3, backoffMs: 2000, backoffFactor: 2 }
      }),
      toolStep("branch", tools.prepareBranch, {
        label: "Prepare a work branch",
        arguments: { issueKey: "{{input.key}}" },
        retry: { maxAttempts: 2, backoffMs: 1000 }
      }),
      toolStep("fix", tools.tirionFix, {
        label: "Tirion makes the change",
        arguments: { issueKey: "{{input.key}}", instructions: "{{nodes.plan.content}}" },
        retry: { maxAttempts: 2, backoffMs: 5000 }
      }),
      toolStep("verify", tools.verifyChange, {
        label: "Tests, pull request, SonarQube gate",
        arguments: { issueKey: "{{input.key}}" },
        failOnError: false
      }),
      agentStep("review", agents.reviewer, {
        label: "Reviewer decides",
        input: [
          "Decide whether this change can merge unattended.",
          "Issue: {{input.rule}} in {{input.component}}: {{input.message}}",
          "What Tirion reported: {{nodes.fix.content.summary}}",
          "Verification: {{nodes.verify.content.summary}}",
          "Answer with JSON only: {\"decision\": \"merge\" | \"hold\", \"reason\": string}"
        ].join("\n"),
        retry: { maxAttempts: 3, backoffMs: 2000, backoffFactor: 2 }
      }),
      toolStep("decide", tools.mergeOrHold, {
        label: "Merge or hold",
        arguments: { issueKey: "{{input.key}}", review: "{{nodes.review.content}}" },
        retry: { maxAttempts: 2, backoffMs: 2000 }
      }),
      outputStep("final", { label: "Outcome", inputFrom: "nodes.decide.content" })
    ]
  });
}
