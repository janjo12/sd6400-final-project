import { AIMessage, type BaseMessage } from "@langchain/core/messages";
import { tool } from "@langchain/core/tools";
import { ChatOpenAI } from "@langchain/openai";
import { RunnableLambda } from "@langchain/core/runnables";
import OpenAI from "openai";
import { z } from "zod";
import { EVIDENCE, LOCATIONS, SUSPECTS } from "../case-data";
import { CASE_FILE, PLAYER_CHARACTER, PUBLIC_LOCATIONS, PUBLIC_SUSPECTS } from "../case-public";
import { getEvidence, getSuspectInformation, makeSkillCheck, searchLocation } from "../tools";
import { routeDecisionTools, type GameRoute } from "./ai-decision";
import type { RouteDecisionAnswer, RouteDecisionInput, RouteDecisionRunnable } from "./ai-decision";
import { createGameGraph, createGameGraphForTest, runGameTurn } from "./ai-graphs";
export type { GameRoute } from "./ai-decision";
export { cleanNarration, createGameGraphForTest } from "./ai-graphs";

type Route = GameRoute;
const GOLEM_BASE_URL = process.env.GOLEM_BASE_URL ?? "http://golem:4000/v1";
const GOLEM_MODEL = process.env.GOLEM_MODEL ?? "Qwen3.8-Flash-Next";
const DECISION_BASE_URL = process.env.DECISION_BASE_URL ?? GOLEM_BASE_URL;
const DECISION_API_KEY = process.env.DECISION_API_KEY ?? process.env.GOLEM_API_KEY;
const DECISION_MODEL = process.env.DECISION_MODEL ?? "Clef";
let defaultDecisionRunnable: RouteDecisionRunnable | undefined;
const locationIds = LOCATIONS.map(({ id }) => id) as [string, ...string[]];
const suspectIds = SUSPECTS.map(({ id }) => id) as [string, ...string[]];
const evidenceIds = EVIDENCE.map(({ id }) => id) as [string, ...string[]];

const searchLocationTool = tool(async ({ locationId }) => JSON.stringify(searchLocation({ locationId })), {
  name: "search_location",
  description: "Return the fixed clues hidden in the requested manor room. This tool is authoritative and never invents evidence.",
  schema: z.object({ locationId: z.enum(locationIds).describe("Exact location ID to search.") }),
});
const moveLocationTool = tool(async ({ locationId }) => JSON.stringify({ location: PUBLIC_LOCATIONS.find(({ id }) => id === locationId) }), {
  name: "move_to_location",
  description: "Move the player to the requested public manor location when they explicitly ask to go there.",
  schema: z.object({ locationId: z.enum(locationIds).describe("Exact location ID the player wants to enter.") }),
});
const moveSuspectTool = tool(async ({ suspectId, locationId }) => JSON.stringify({ suspect: PUBLIC_SUSPECTS.find(({ id }) => id === suspectId)?.name, location: PUBLIC_LOCATIONS.find(({ id }) => id === locationId)?.name }), {
  name: "move_suspect_to_location",
  description: "Update a suspect's location only when the player's described action explicitly has that character move. Multiple suspects may occupy one room.",
  schema: z.object({ suspectId: z.enum(suspectIds).describe("The suspect who moves."), locationId: z.enum(locationIds).describe("The room the suspect moves to.") }),
});
const suspectInformationTool = tool(async ({ suspectId, topic }) => JSON.stringify(getSuspectInformation({ suspectId, topic })), {
  name: "get_suspect_information",
  description: "Return the suspect's canonical statement for the selected topic. This tool is authoritative; the claim and truth flag come from private case data.",
  schema: z.object({
    suspectId: z.enum(suspectIds).describe("Exact ID of the suspect being interviewed."),
    topic: z.enum(["whereabouts", "victim", "evidence"]).describe("Choose whereabouts for an alibi, victim for Arthur, or evidence for a clue question."),
  }),
});
const examineEvidenceTool = tool(async ({ evidenceId }) => JSON.stringify(getEvidence({ evidenceId })), {
  name: "examine_evidence",
  description: "Return the authoritative description and significance of a clue. The graph checks whether the clue was discovered before this tool can run.",
  schema: z.object({ evidenceId: z.enum(evidenceIds).describe("Exact ID of a clue in the investigation notebook.") }),
});
const skillCheckTool = tool(async ({ difficulty }) => JSON.stringify(makeSkillCheck({ difficulty })), {
  name: "make_skill_check",
  description: "Generate a genuine random d20 result for a difficult deduction. Never fabricate a roll.",
  schema: z.object({ difficulty: z.number().int().min(2).max(20).describe("Target number from 2–20; ordinary deductions use 14.") }),
});
const playerBackgroundTool = tool(async () => JSON.stringify(PLAYER_CHARACTER), {
  name: "get_player_background",
  description: "Return the canonical player character identity, reason for being at Blackwood Manor, and personal stake. Use this when the player asks who they are, why they came, or what Arthur's note said.",
  schema: z.object({}),
});
const expandStoryTool = tool(async ({ subject, detail, source }) => JSON.stringify({ subject, detail, source, provisional: true }), {
  name: "expand_story",
  description: "When the player asks for an unknown narrative detail, create one small, plausible, non-mystery detail about how the established people or objects fit together. Keep it compatible with all canonical facts. Never decide guilt, motives, timelines, clues, or hidden facts. Clearly mark this as an improvised story detail and provide a short stable source label. The game persists the result for continuity.",
  schema: z.object({ subject: z.string().min(1).max(80), detail: z.string().min(1).max(240), source: z.string().min(1).max(80) }),
});
const gameTools = [searchLocationTool, moveLocationTool, moveSuspectTool, suspectInformationTool, examineEvidenceTool, skillCheckTool, playerBackgroundTool, expandStoryTool];
const toolsByRoute: Record<GameRoute, (typeof gameTools)[number][]> = {
  search: [searchLocationTool, moveLocationTool, moveSuspectTool],
  move: [moveLocationTool, searchLocationTool, moveSuspectTool],
  interview: [suspectInformationTool, moveLocationTool, moveSuspectTool],
  examine: [examineEvidenceTool, moveLocationTool, moveSuspectTool],
  deduction: [skillCheckTool, examineEvidenceTool, searchLocationTool, moveLocationTool, moveSuspectTool],
  conversation: [playerBackgroundTool, expandStoryTool, moveLocationTool, moveSuspectTool],
  investigate: [moveLocationTool, searchLocationTool, suspectInformationTool, examineEvidenceTool, skillCheckTool],
};
const invokeGameTool = async (gameTool: (typeof gameTools)[number], input: Record<string, unknown>) =>
  (gameTool as unknown as { invoke: (value: unknown) => Promise<unknown> }).invoke(input);
export const narratorPrompt = `You narrate ${CASE_FILE.title}. Keep replies under 100 words. Treat tool results as the only source of private case facts. State only facts directly supported by a tool result, a persisted story detail, or the public case data below. Never invent clue contents, testimony, rolls, timelines, motives, or the murderer. Do not quote text unless a tool returned that exact quote. If a missing narrative detail is not a mystery-critical fact, call expand_story to improvise a small plausible detail and track it for continuity; clearly signal when a detail is improvised. Never imply improvised details are canonical case evidence. Never reveal the solution; accusation is resolved by application code. Public case: ${JSON.stringify(CASE_FILE)} Player character: ${JSON.stringify(PLAYER_CHARACTER)} Locations: ${JSON.stringify(PUBLIC_LOCATIONS)} Suspects: ${JSON.stringify(PUBLIC_SUSPECTS)}.`;

export type GameModels = {
  decision?: RouteDecisionRunnable;
  router: { invoke: (messages: BaseMessage[]) => Promise<AIMessage> };
  narrator: { invoke: (messages: BaseMessage[]) => Promise<AIMessage> };
  bindTools: (tools: typeof gameTools) => { invoke: (messages: BaseMessage[]) => Promise<AIMessage> };
  bindToolsForRoute?: (route: GameRoute) => { invoke: (messages: BaseMessage[]) => Promise<AIMessage> };
};

export async function handleGameRequest(value: unknown, testModels?: GameModels): Promise<{ status: number; body: unknown }> {
  let request: import("../types").ChatRequest;
  try {
    const { parseChatRequest } = await import("../validation");
    request = parseChatRequest(value);
  } catch (error) {
    return { status: 400, body: { error: error instanceof Error ? error.message : "Invalid request." } };
  }
  try {
    const models = testModels ?? createGameModels();
    const result = await runGameTurn(request, createGameGraph(models, !testModels, !testModels), !testModels, !testModels);
    return { status: 200, body: result };
  } catch (error) {
    console.error("LangGraph game turn failed:", error);
    if (error instanceof Error && error.message.includes("CLEF_DECISION_SERVICE:")) {
      return { status: 502, body: { error: "The Clef decision service could not be reached or rejected the request. Check DECISION_BASE_URL, DECISION_API_KEY, DECISION_MODEL, and whether the configured service supports POST /decisions." } };
    }
    return { status: 502, body: { error: "The narrator cannot reach the configured model service. Check GOLEM_BASE_URL, GOLEM_API_KEY, and GOLEM_MODEL." } };
  }
}

export function getModelConfiguration() {
  return { baseUrl: GOLEM_BASE_URL, model: GOLEM_MODEL };
}

const defaultBoundTools = new WeakMap<GameModels, Map<GameRoute, { invoke: (messages: BaseMessage[]) => Promise<AIMessage> }>>();
function bindToolsForRoute(models: GameModels, route: GameRoute) {
  if (models.bindToolsForRoute) return models.bindToolsForRoute(route);
  let byRoute = defaultBoundTools.get(models);
  if (!byRoute) {
    byRoute = new Map();
    defaultBoundTools.set(models, byRoute);
  }
  let bound = byRoute.get(route);
  if (!bound) {
    bound = models.bindTools(toolsByRoute[route]);
    byRoute.set(route, bound);
  }
  return bound;
}

export function createGameModels() {
  const model = new ChatOpenAI({ apiKey: process.env.GOLEM_API_KEY, configuration: { baseURL: GOLEM_BASE_URL }, model: GOLEM_MODEL, temperature: 0 });
  return { decision: getClefDecisionRunnable(), router: model.bindTools(routeDecisionTools, { tool_choice: "any" }), narrator: model, bindTools: (tools: typeof gameTools) => model.bindTools(tools), bindToolsForRoute: (route: GameRoute) => model.bindTools(toolsByRoute[route]) } satisfies GameModels;
}
export function bindGameTools(models: GameModels, route: GameRoute) { return bindToolsForRoute(models, route); }
export async function callAgentRouter(models: GameModels, messages: BaseMessage[]) { return models.router.invoke(messages); }
export async function callAgentForRoute(models: GameModels, route: GameRoute, messages: BaseMessage[]) { return bindGameTools(models, route).invoke(messages); }
export async function callAgentNarrator(models: GameModels, messages: BaseMessage[]) { return models.narrator.invoke(messages); }

export function getClefDecisionRunnable(): RouteDecisionRunnable {
  if (!defaultDecisionRunnable) {
    const client = new OpenAI({ baseURL: DECISION_BASE_URL, apiKey: DECISION_API_KEY ?? "missing-decision-api-key" });
    const runnable = RunnableLambda.from(async ({ questions, input }: RouteDecisionInput) => {
      try {
        const response = await client.decisions.create({ model: DECISION_MODEL, questions, input });
        return response.answers as RouteDecisionAnswer[];
      } catch (error) {
        throw new Error(`CLEF_DECISION_SERVICE: ${error instanceof Error ? error.message : "Decision request failed."}`);
      }
    }).withConfig({ runName: "OpenAIDecisions" });
    defaultDecisionRunnable = async (input) => await runnable.invoke(input) as RouteDecisionAnswer[];
  }
  return defaultDecisionRunnable;
}

export async function executeGameTool(name: string, input: Record<string, unknown>) {
  const gameTool = gameTools.find(({ name: toolName }) => toolName === name);
  if (!gameTool) throw new Error(`Unknown tool: ${name}`);
  return invokeGameTool(gameTool, input);
}
export function availableToolsForRoute(route: GameRoute): string[] { return toolsByRoute[route].map(({ name }) => name); }
