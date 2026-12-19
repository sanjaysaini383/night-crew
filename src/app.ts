/**
 * Builds the Omega app for one night: model provider, the four agents, and a trace sink that
 * writes every agent step to the run folder.
 */
import { join } from "node:path";
import { FileTraceSink, createOmega, createProviderFromModel, gatewayModel, type ModelProvider, type OmegaApp } from "@future-agi/omega-core";
import type { CrewAgents } from "./agents.js";
import type { CrewConfig } from "./config.js";

/** The model string the agents carry, and the providers that serve it. */
export function resolveModel(config: Pick<CrewConfig, "model" | "modelBaseUrl" | "modelApiKey">): { agentModel: string; providers: ModelProvider[]; description: string } {
  if (config.modelBaseUrl) {
    return {
      agentModel: "local",
      providers: [gatewayModel({ id: "local", model: config.model, baseUrl: config.modelBaseUrl, apiKey: config.modelApiKey ?? "local" })],
      description: `${config.model} via ${config.modelBaseUrl}`
    };
  }
  if (config.model === "echo") {
    return { agentModel: "echo", providers: [], description: "echo (no model; agents echo their input)" };
  }
  return { agentModel: config.model, providers: [createProviderFromModel(config.model)], description: config.model };
}

export function createCrewApp(config: CrewConfig, agents: CrewAgents, runDir: string): OmegaApp {
  const { providers } = resolveModel(config);
  return createOmega({
    providers,
    agents: [agents.scout, agents.planner, agents.reviewer, agents.reporter],
    trace: new FileTraceSink(join(runDir, "omega-trace.jsonl"))
  });
}
