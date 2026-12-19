/**
 * The crew. Four Omega agents with one job each, handing work down the line:
 * Scout -> Planner -> (Tirion fixes) -> Reviewer -> Reporter.
 */
import { agent, type OmegaAgent } from "@future-agi/omega-core";

export interface CrewAgents {
  scout: OmegaAgent;
  planner: OmegaAgent;
  reviewer: OmegaAgent;
  reporter: OmegaAgent;
}

export function createCrewAgents(model: string): CrewAgents {
  const scout = agent({
    id: "scout",
    name: "Scout",
    model,
    description: "Reads the open SonarQube issues and decides which ones the crew should attempt tonight, in what order.",
    instructions: [
      "You are the Scout of an overnight code-maintenance crew.",
      "You receive a JSON list of open SonarQube issues for one repository.",
      "Pick the order the crew should work in. Prefer bugs and vulnerabilities over code smells,",
      "higher severity first, and small self-contained fixes before sprawling ones. Skip issues that",
      "are unsafe to change without a human (public API changes, security-sensitive logic, generated code).",
      "Answer with JSON only: {\"order\": [issueKey, ...], \"skip\": [{\"key\": issueKey, \"reason\": string}], \"notes\": string}.",
      "Every key you return must come from the input. Do not invent issues."
    ].join(" ")
  });

  const planner = agent({
    id: "planner",
    name: "Planner",
    model,
    description: "Turns one SonarQube issue into precise instructions for Tirion, the coding agent that makes the change.",
    instructions: [
      "You are the Planner. You get one SonarQube issue: rule, file, line and message.",
      "Write short, concrete instructions for a coding agent that will edit the code.",
      "Say what the rule wants, what the minimal safe change is, what must not change (behaviour, public API, formatting of untouched lines),",
      "and how the agent can check its work (which tests to run, if any).",
      "If the issue looks like a false positive or needs a human decision, say so plainly and tell the agent to change nothing.",
      "Plain text, at most 12 lines. No code fences unless a snippet is essential."
    ].join(" ")
  });

  const reviewer = agent({
    id: "reviewer",
    name: "Reviewer",
    model,
    description: "Reads the fix summary, the test result and the SonarQube pull request gate, then decides merge or hold.",
    instructions: [
      "You are the Reviewer, the last check before a merge nobody is watching.",
      "You get: the issue, what Tirion said it changed, whether the target repo's tests passed,",
      "and the SonarQube quality gate result for the pull request.",
      "Decide \"merge\" only when ALL hold: the gate is OK, tests passed or there were none to run, the change is small and on-topic,",
      "and nothing in the summary suggests a behaviour change. Otherwise decide \"hold\" and say exactly why in one or two sentences a human can act on in the morning.",
      "Answer with JSON only: {\"decision\": \"merge\" | \"hold\", \"reason\": string}."
    ].join(" ")
  });

  const reporter = agent({
    id: "reporter",
    name: "Reporter",
    model,
    description: "Writes the morning report narrative from the night's checkpoint and event log.",
    instructions: [
      "You are the Reporter. You get the night's numbers and the list of what was merged, held and failed.",
      "Write 4 to 8 sentences for the developer who reads this with coffee: what happened, what needs their attention first,",
      "and what went wrong, in that order. Be plain and honest; a failure stated clearly is worth more than a win oversold.",
      "No headings, no bullet lists, no emoji. Do not repeat the tables; they are already in the report."
    ].join(" ")
  });

  return { scout, planner, reviewer, reporter };
}
