import { AIMessage, HumanMessage, SystemMessage, ToolMessage, type BaseMessage } from "@langchain/core/messages";
import { tool } from "@langchain/core/tools";
import { ChatOpenAI } from "@langchain/openai";
import type { BindToolsInput } from "@langchain/core/language_models/chat_models";
import { Annotation, END, START, StateGraph } from "@langchain/langgraph";
import { z } from "zod";
import { EVIDENCE, LOCATIONS, SUSPECTS } from "./case-data";
import { CASE_FILE, INITIAL_SUSPECT_LOCATIONS, PLAYER_CHARACTER, PUBLIC_LOCATIONS, PUBLIC_SUSPECTS } from "./case-public";
import { getEvidence, getSuspectInformation, makeSkillCheck, searchLocation } from "./tools";
import { signInvestigationState } from "./state-integrity";
import { buildPublicScene } from "./scene";
import { parseChatRequest } from "./validation";
import type { ChatRequest, GameMessage } from "./types";

const GOLEM_BASE_URL = process.env.GOLEM_BASE_URL ?? "http://golem:4000/v1";
const GOLEM_MODEL = process.env.GOLEM_MODEL ?? "Qwen3.8-Flash-Next";
const MAX_TOOL_ROUNDS = 3;
const locationIds = LOCATIONS.map(({ id }) => id) as [string, ...string[]];
const suspectIds = SUSPECTS.map(({ id }) => id) as [string, ...string[]];
const evidenceIds = EVIDENCE.map(({ id }) => id) as [string, ...string[]];

// Tools expose factual capabilities. Rule decisions and path selection live in the graph.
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
const hintTool = tool(async ({ step }) => step, {
  name: "get_investigation_hint",
  description: "Return one short, useful next step based on the player's current progress. Do not reveal the murderer or undiscovered clue contents.",
  schema: z.object({ step: z.string().min(1).max(240).describe("A concise next investigative action that does not reveal undiscovered evidence details.") }),
});
const gameTools = [searchLocationTool, moveLocationTool, moveSuspectTool, suspectInformationTool, examineEvidenceTool, skillCheckTool, playerBackgroundTool, expandStoryTool, hintTool];
const toolsByRoute: Record<Route, (typeof gameTools)[number][]> = {
  search: [searchLocationTool, moveLocationTool, moveSuspectTool],
  move: [moveLocationTool, searchLocationTool, moveSuspectTool],
  interview: [suspectInformationTool, moveLocationTool, moveSuspectTool],
  examine: [examineEvidenceTool, moveLocationTool, moveSuspectTool],
  deduction: [skillCheckTool, examineEvidenceTool, searchLocationTool, moveLocationTool, moveSuspectTool],
  conversation: [playerBackgroundTool, expandStoryTool, hintTool, moveLocationTool, moveSuspectTool],
  hint: [hintTool],
};
const invokeGameTool = async (gameTool: (typeof gameTools)[number], input: Record<string, unknown>) =>
  (gameTool as unknown as { invoke: (value: unknown) => Promise<unknown> }).invoke(input);
const toolsByName = new Map<string, (input: Record<string, unknown>) => Promise<unknown>>();
for (const gameTool of gameTools) toolsByName.set(gameTool.name, (input) => invokeGameTool(gameTool, input));

const routePrompt = `Classify the player's free-text action into exactly one graph route: search, interview, examine, deduction, move, hint, or conversation. Use hint when the player explicitly requests a hint or asks how to proceed. Use move when travel is the main requested action. For a combined action such as travel and then interview/search/examine, choose the investigation route (interview/search/examine) so both parts can be completed. Use search for finding clues in a room; interview for asking a suspect about their whereabouts, Arthur, or evidence; examine for interpreting a discovered clue; deduction for connecting clues or attempting a skill check; conversation for anything else, including explicit requests to move a suspect. Do not answer the player. Return only the route.`;
const routeDecisionTool = tool(async ({ route }) => route, {
  name: "choose_investigation_route",
  description: "Choose the single graph path that best matches the player's latest action. Always call this tool exactly once before answering.",
  schema: z.object({ route: z.enum(["search", "interview", "examine", "deduction", "move", "hint", "conversation"]).describe("Select the matching kind of investigation action.") }),
});
const narratorPrompt = `You narrate ${CASE_FILE.title}. Keep replies under 100 words. Treat tool results as the only source of private case facts. State only facts directly supported by a tool result, a persisted story detail, or the public case data below. Never invent clue contents, testimony, rolls, timelines, motives, or the murderer. Do not quote text unless a tool returned that exact quote. If a missing narrative detail is not a mystery-critical fact, call expand_story to improvise a small plausible detail and track it for continuity; clearly signal when a detail is improvised. Never imply improvised details are canonical case evidence. Never reveal the solution; accusation is resolved by application code. Public case: ${JSON.stringify(CASE_FILE)} Player character: ${JSON.stringify(PLAYER_CHARACTER)} Locations: ${JSON.stringify(PUBLIC_LOCATIONS)} Suspects: ${JSON.stringify(PUBLIC_SUSPECTS)}.`;

type PendingTool = { id: string; name: string; args: Record<string, unknown> };
export type GameRoute = "search" | "interview" | "examine" | "deduction" | "move" | "hint" | "conversation";
type Route = GameRoute;
const GraphState = Annotation.Root({
  location: Annotation<string>(),
  suspectLocations: Annotation<Record<string, string>>({ reducer: (_current, update) => update, default: () => INITIAL_SUSPECT_LOCATIONS }),
  currentAction: Annotation<string>(),
  actionHistory: Annotation<BaseMessage[]>({ reducer: (_current, update) => update, default: () => [] }),
  messages: Annotation<BaseMessage[]>({ reducer: (current, update) => current.concat(update), default: () => [] }),
  route: Annotation<Route>(),
  rounds: Annotation<number>({ reducer: (_current, update) => update, default: () => 0 }),
  discoveredEvidence: Annotation<string[]>({ reducer: (_current, update) => update, default: () => [] }),
  visitedLocations: Annotation<string[]>({ reducer: (_current, update) => update, default: () => [] }),
  questionedSuspects: Annotation<string[]>({ reducer: (_current, update) => update, default: () => [] }),
  storyDetails: Annotation<{ id: string; subject: string; detail: string; source: string }[]>({ reducer: (_current, update) => update, default: () => [] }),
  hintsUsed: Annotation<number>({ reducer: (_current, update) => update, default: () => 0 }),
  pendingTools: Annotation<PendingTool[]>({ reducer: (_current, update) => update, default: () => [] }),
  toolResults: Annotation<string[]>({ reducer: (current, update) => current.concat(update), default: () => [] }),
});

function fromGameMessage(message: GameMessage): BaseMessage {
  if (message.role === "assistant") return new AIMessage({ content: message.content });
  if (message.role === "tool") return new HumanMessage(`[Previous tool result: ${message.content}]`);
  return new HumanMessage(message.content);
}
export type GameModels = {
  router: { invoke: (messages: BaseMessage[]) => Promise<{ route: Route }> };
  narrator: { invoke: (messages: BaseMessage[]) => Promise<AIMessage> };
  bindTools: (tools: typeof gameTools) => { invoke: (messages: BaseMessage[]) => Promise<AIMessage> };
};

export function getModelConfiguration() {
  return { baseUrl: GOLEM_BASE_URL, model: GOLEM_MODEL };
}

export function createRouterForTest(model: { bindTools: (tools: BindToolsInput[], options?: { tool_choice?: string }) => { invoke: (messages: BaseMessage[]) => Promise<AIMessage> } }) {
  const boundRouter = model.bindTools([routeDecisionTool], { tool_choice: "any" });
  return {
    boundRouter,
    router: {
      invoke: async (messages: BaseMessage[]) => {
        let response = await boundRouter.invoke(messages);
        let routeCall = response.tool_calls?.find(({ name }) => name === routeDecisionTool.name);
        if (!routeCall) {
          response = await boundRouter.invoke([
            ...messages,
            new SystemMessage("Your previous response omitted the required route-selection tool. Call choose_investigation_route now with exactly one valid route."),
          ]);
          routeCall = response.tool_calls?.find(({ name }) => name === routeDecisionTool.name);
        }
        if (!routeCall) throw new Error("Routing failed: the model did not return the required route-selection tool call after retry.");
        const route = await routeDecisionTool.invoke(routeCall.args as { route: Route });
        return { route };
      },
    },
  };
}

function createGameGraph(models?: GameModels) {
  const model = models ? undefined : new ChatOpenAI({
    apiKey: process.env.GOLEM_API_KEY,
    configuration: { baseURL: GOLEM_BASE_URL },
    model: GOLEM_MODEL,
    temperature: 0,
  });
  const routerModel = models?.router ?? createRouterForTest(model!).router;
  const narratorModel = models?.narrator ?? model!;
  const routeModels = new Map<Route, { invoke: (messages: BaseMessage[]) => Promise<AIMessage> }>();
  for (const route of ["search", "interview", "examine", "deduction", "move", "hint", "conversation"] as const) {
    routeModels.set(route, models?.bindTools(toolsByRoute[route]) ?? model!.bindTools(toolsByRoute[route]));
  }
  const routeAction = async (state: typeof GraphState.State) => {
    const decision = await routerModel.invoke([new SystemMessage(routePrompt), ...state.actionHistory, new HumanMessage(state.currentAction)]);
    return { route: decision.route as Route };
  };
  const selectPath = (state: typeof GraphState.State) => state.route;
  const resolveRules = async (state: typeof GraphState.State, route: Route) => {
    const occupantsByRoom = Object.fromEntries(PUBLIC_LOCATIONS.map(({ id, name }) => [name, PUBLIC_SUSPECTS.filter(({ id: suspectId }) => state.suspectLocations[suspectId] === id).map(({ name: suspectName }) => suspectName)]));
    const context = `${narratorPrompt}\nCurrent location: ${state.location}. Suspect locations and current occupants by room: ${JSON.stringify(occupantsByRoom)}. Discovered evidence IDs: ${state.discoveredEvidence.join(", ") || "none"}. The graph selected route: ${route}. Use a tool for factual lookups. For a combined action, complete the requested movement and investigation: call move_to_location before searching/interviewing in the destination, and then continue using the updated location. For move, call move_to_location only if the player explicitly asked to travel. Call move_suspect_to_location only if the player explicitly said a suspect moves. Never claim anyone changed rooms unless the corresponding tool succeeds. Interviews require the suspect to be in the player's current room; travel to them first when the player asks to interview someone elsewhere. Search only the current location after any requested move. For examine, only examine discovered clues. For deduction, make a skill check when requested.`;
    const isBackgroundQuestion = /\b(who am i|why|reason|invitation|invite|summon|note|background|who is rowan)\b/i.test(state.currentAction);
    const isCharacterMovement = /\b(eleanor|mercer|thomas|dr\.\s*mercer|thomas reed|eleanor blackwood)\b[\s\S]{0,80}\b(move|moves|bring|brings|come|comes|go|goes|enter|enters|join|joins|follow|follows|leave|leaves|head|heads|walk|walks|return|returns)\b/i.test(state.currentAction);
    if (state.rounds >= MAX_TOOL_ROUNDS || (route === "conversation" && !isBackgroundQuestion && !isCharacterMovement)) return { messages: [], pendingTools: [] };
    const agentModel = routeModels.get(route);
    if (!agentModel) return { messages: [], pendingTools: [] };
    const response = await agentModel.invoke([new SystemMessage(context), ...state.actionHistory, new HumanMessage(`Player action: ${state.currentAction}\nResolve this action using the selected route. Call an applicable tool for factual information, then stop and let the graph narrate the result.`), ...state.messages]);
    const pendingTools = (response.tool_calls ?? []).map((call) => ({ id: call.id ?? `${call.name}_${state.rounds}`, name: call.name, args: call.args as Record<string, unknown> }));
    return { messages: [response], pendingTools };
  };
  const searchNode = (state: typeof GraphState.State) => resolveRules(state, "search");
  const interviewNode = (state: typeof GraphState.State) => resolveRules(state, "interview");
  const examineNode = (state: typeof GraphState.State) => resolveRules(state, "examine");
  const deductionNode = (state: typeof GraphState.State) => resolveRules(state, "deduction");
  const conversationNode = (state: typeof GraphState.State) => resolveRules(state, "conversation");
  const executeToolsNode = async (state: typeof GraphState.State) => {
    const toolMessages: ToolMessage[] = [];
    const discovered = new Set(state.discoveredEvidence);
    const questioned = new Set(state.questionedSuspects);
    const visited = new Set(state.visitedLocations);
    const storyDetails = [...state.storyDetails];
    const suspectLocations = { ...state.suspectLocations };
    let hintsUsed = state.hintsUsed;
    for (const call of state.pendingTools) {
      const allowedTools = toolsByRoute[state.route] ?? [];
      if (!allowedTools.some(({ name }) => name === call.name)) {
        toolMessages.push(new ToolMessage({ content: JSON.stringify({ error: `Tool ${call.name} is not available on the ${state.route} route.` }), tool_call_id: call.id, name: call.name }));
        continue;
      }
      if (call.name === "search_location" && call.args.locationId !== state.location) {
        toolMessages.push(new ToolMessage({ content: JSON.stringify({ error: "The player can only search their current location." }), tool_call_id: call.id, name: call.name }));
        continue;
      }
      if (call.name === "move_to_location") {
        const target = PUBLIC_LOCATIONS.find(({ id }) => id === call.args.locationId);
        if (!target) {
          toolMessages.push(new ToolMessage({ content: JSON.stringify({ error: "Unknown location." }), tool_call_id: call.id, name: call.name }));
          continue;
        }
        const actionText = state.currentAction.toLocaleLowerCase();
        const requestedRoom = actionText.includes(target.id) || actionText.includes(target.name.toLocaleLowerCase());
        if (!requestedRoom) {
          toolMessages.push(new ToolMessage({ content: JSON.stringify({ error: "The requested action does not name that destination." }), tool_call_id: call.id, name: call.name }));
          continue;
        }
        visited.add(target.id);
        state = { ...state, location: target.id, suspectLocations };
      }
      if (call.name === "move_suspect_to_location") {
        const suspectId = call.args.suspectId;
        const locationId = call.args.locationId;
        if (typeof suspectId !== "string" || !SUSPECTS.some(({ id }) => id === suspectId) || typeof locationId !== "string" || !PUBLIC_LOCATIONS.some(({ id }) => id === locationId)) {
          toolMessages.push(new ToolMessage({ content: JSON.stringify({ error: "Unknown suspect or location." }), tool_call_id: call.id, name: call.name }));
          continue;
        }
        const suspect = PUBLIC_SUSPECTS.find(({ id }) => id === suspectId)!;
        const target = PUBLIC_LOCATIONS.find(({ id }) => id === locationId)!;
        const actionText = state.currentAction.toLocaleLowerCase();
        const namesCharacter = actionText.includes(suspectId) || actionText.includes(suspect.name.toLocaleLowerCase());
        const asksMovement = /\b(move|moves|bring|brings|come|comes|go|goes|enter|enters|join|joins|follow|follows|leave|leaves|head|heads|walk|walks|return|returns)\b/i.test(state.currentAction);
        const namesTarget = actionText.includes(locationId) || actionText.includes(target.name.toLocaleLowerCase());
        const asksToJoinPlayer = /\b(join|follow)\s+me\b/i.test(state.currentAction) && locationId === state.location;
        if (!namesCharacter || !asksMovement || (!namesTarget && !asksToJoinPlayer)) {
          toolMessages.push(new ToolMessage({ content: JSON.stringify({ error: "The action must explicitly ask this character to move to the named room or join the player." }), tool_call_id: call.id, name: call.name }));
          continue;
        }
        suspectLocations[suspectId] = locationId;
        state = { ...state, suspectLocations };
      }
      if (call.name === "examine_evidence") {
        if (typeof call.args.evidenceId !== "string" || !discovered.has(call.args.evidenceId)) {
          toolMessages.push(new ToolMessage({ content: JSON.stringify({ error: "That evidence has not been discovered." }), tool_call_id: call.id, name: call.name }));
          continue;
        }
      }
      if (call.name === "get_suspect_information" && typeof call.args.suspectId === "string" && suspectLocations[call.args.suspectId] !== state.location) {
        toolMessages.push(new ToolMessage({ content: JSON.stringify({ error: "That suspect is not in the player's current room. Move to their current location before interviewing them." }), tool_call_id: call.id, name: call.name }));
        continue;
      }
      if (call.name === "get_suspect_information" && typeof call.args.suspectId === "string") questioned.add(call.args.suspectId);
      if (call.name === "expand_story") {
        if (typeof call.args.subject !== "string" || typeof call.args.detail !== "string" || typeof call.args.source !== "string") {
          toolMessages.push(new ToolMessage({ content: JSON.stringify({ error: "Invalid story detail." }), tool_call_id: call.id, name: call.name }));
          continue;
        }
        const entry = { id: `story_${storyDetails.length + 1}`, subject: call.args.subject.slice(0, 80), detail: call.args.detail.slice(0, 240), source: call.args.source.slice(0, 80) };
        storyDetails.push(entry);
        toolMessages.push(new ToolMessage({ content: JSON.stringify({ ...entry, provisional: true }), tool_call_id: call.id, name: call.name }));
        continue;
      }
      if (call.name === "get_investigation_hint") {
        const discoveredIds = new Set(discovered);
        const undiscoveredClue = EVIDENCE.find(({ id }) => !discoveredIds.has(id));
        const undiscoveredLocation = undiscoveredClue && LOCATIONS.find(({ id }) => id === undiscoveredClue.location);
        const unaskedSuspect = SUSPECTS.find(({ id }) => !questioned.has(id));
        const hint = undiscoveredClue && undiscoveredLocation
          ? `Your next step is to search ${undiscoveredLocation.name}. Look carefully for something connected to the case, but I won't reveal what you will find.`
          : unaskedSuspect
            ? `Question ${unaskedSuspect.name} about their whereabouts and what they know about Arthur or the evidence.`
            : "Review the clues you have gathered and examine how the physical evidence connects the suspects to the scene.";
        const rawHint = await invokeGameTool(hintTool, { step: hint });
        const content = typeof rawHint === "string" ? rawHint : JSON.stringify(rawHint);
        toolMessages.push(new ToolMessage({ content, tool_call_id: call.id, name: call.name }));
        hintsUsed += 1;
        continue;
      }
      const invokeTool = toolsByName.get(call.name);
      if (!invokeTool) {
        toolMessages.push(new ToolMessage({ content: JSON.stringify({ error: "Unknown tool requested." }), tool_call_id: call.id, name: call.name }));
        continue;
      }
      try {
        const raw = await invokeTool(call.args);
        const content = typeof raw === "string" ? raw : JSON.stringify(raw);
        if (call.name === "search_location") {
          const result = JSON.parse(content) as { evidence?: { id: string }[] };
          for (const clue of result.evidence ?? []) discovered.add(clue.id);
        }
        if (call.name === "search_location" && typeof call.args.locationId === "string") visited.add(call.args.locationId);
        toolMessages.push(new ToolMessage({ content, tool_call_id: call.id, name: call.name }));
      } catch (error) {
        toolMessages.push(new ToolMessage({ content: JSON.stringify({ error: error instanceof Error ? error.message : "Tool execution failed." }), tool_call_id: call.id, name: call.name }));
      }
    }
    const continueTools = state.route !== "hint" && state.rounds + 1 < MAX_TOOL_ROUNDS && toolMessages.some((message) => !String(message.content).includes('"error"'));
    return { messages: toolMessages, location: state.location, suspectLocations, rounds: state.rounds + 1, discoveredEvidence: [...discovered], visitedLocations: [...visited], questionedSuspects: [...questioned], storyDetails, hintsUsed, pendingTools: continueTools ? state.pendingTools : [], toolResults: toolMessages.map(({ content }) => typeof content === "string" ? content : JSON.stringify(content)) };
  };
  const narrate = async (state: typeof GraphState.State) => {
    const context = `${narratorPrompt}\nCurrent location: ${state.location}. Route: ${state.route}. Persisted improvised details: ${JSON.stringify(state.storyDetails)}. Use only the authoritative tool results provided below for case facts. Give one concise response to the player's current action. Do not say evidence was already found, do not append a menu of next actions.`;
    const toolMessages = state.messages.filter((message) => message instanceof ToolMessage);
    const result = await narratorModel.invoke([new SystemMessage(context), ...state.actionHistory, new HumanMessage(`Player action: ${state.currentAction}`), ...toolMessages]);
    return { messages: [result] };
  };
  return new StateGraph(GraphState)
    .addNode("route_action", routeAction)
    .addNode("search", searchNode)
    .addNode("interview", interviewNode)
    .addNode("examine", examineNode)
    .addNode("deduction", deductionNode)
    .addNode("conversation", conversationNode)
    .addNode("execute_tools", executeToolsNode)
    .addNode("narrate", narrate)
    .addEdge(START, "route_action")
    .addNode("move", (state) => resolveRules(state, "move"))
    .addNode("hint", (state) => resolveRules(state, "hint"))
    .addConditionalEdges("route_action", selectPath, { search: "search", interview: "interview", examine: "examine", deduction: "deduction", move: "move", hint: "hint", conversation: "conversation" })
    .addConditionalEdges("search", (state) => state.pendingTools.length ? "execute_tools" : "narrate", { execute_tools: "execute_tools", narrate: "narrate" })
    .addConditionalEdges("interview", (state) => state.pendingTools.length ? "execute_tools" : "narrate", { execute_tools: "execute_tools", narrate: "narrate" })
    .addConditionalEdges("examine", (state) => state.pendingTools.length ? "execute_tools" : "narrate", { execute_tools: "execute_tools", narrate: "narrate" })
    .addConditionalEdges("deduction", (state) => state.pendingTools.length ? "execute_tools" : "narrate", { execute_tools: "execute_tools", narrate: "narrate" })
    .addConditionalEdges("conversation", (state) => state.pendingTools.length ? "execute_tools" : "narrate", { execute_tools: "execute_tools", narrate: "narrate" })
    .addConditionalEdges("move", (state) => state.pendingTools.length ? "execute_tools" : "narrate", { execute_tools: "execute_tools", narrate: "narrate" })
    .addConditionalEdges("hint", (state) => state.pendingTools.length ? "execute_tools" : "narrate", { execute_tools: "execute_tools", narrate: "narrate" })
    .addConditionalEdges("execute_tools", (state) => state.pendingTools.length ? state.route : "narrate", { search: "search", interview: "interview", examine: "examine", deduction: "deduction", move: "move", hint: "hint", conversation: "conversation", narrate: "narrate" })
    .addEdge("narrate", END)
    .compile();
}

let gameGraph: ReturnType<typeof createGameGraph> | undefined;
export function createGameGraphForTest(models: GameModels) { return createGameGraph(models); }
export function cleanNarration(text: string) {
  const closingThink = text.toLowerCase().lastIndexOf("</think>");
  const answer = closingThink >= 0 ? text.slice(closingThink + "</think>".length) : text.replace(/<think>[\s\S]*$/gi, "");
  return answer.replace(/<\/?think>/gi, "").trim();
}
async function runGameTurn(request: ChatRequest, graph: ReturnType<typeof createGameGraph>) {
  const history = request.messages.filter(({ role }) => role !== "tool").map(fromGameMessage);
  const result = await graph.invoke({
    location: request.state.location,
    suspectLocations: request.state.suspectLocations,
    currentAction: request.message,
    actionHistory: history,
    messages: [],
    rounds: 0,
    discoveredEvidence: request.state.discoveredEvidence,
    visitedLocations: request.state.visitedLocations,
    questionedSuspects: request.state.questionedSuspects,
    storyDetails: request.state.storyDetails,
    hintsUsed: request.state.hintsUsed,
    pendingTools: [],
    toolResults: [],
  });
  const response = [...result.messages].reverse().find((message) => message instanceof AIMessage) as AIMessage | undefined;
  const notebook = EVIDENCE.filter(({ id }) => result.discoveredEvidence.includes(id)).map(({ id, name, description }) => ({ id, name, description }));
  const state = { ...request.state, discoveredEvidence: result.discoveredEvidence, visitedLocations: result.visitedLocations, questionedSuspects: result.questionedSuspects, storyDetails: result.storyDetails, hintsUsed: result.hintsUsed, suspectLocations: result.suspectLocations };
  state.location = result.location;
  state.stateToken = signInvestigationState(state);
  return {
    reply: typeof response?.content === "string" ? cleanNarration(response.content) : "The narrator has no response yet.",
    messages: [
      ...request.messages.filter((message) => message.role !== "tool"),
      { role: "user" as const, content: request.message },
      { role: "assistant" as const, content: typeof response?.content === "string" ? cleanNarration(response.content) : "The narrator has no response yet." },
    ],
    notebook,
    state,
    scene: buildPublicScene(state.location, state.suspectLocations),
  };
}

/**
 * The single application boundary for AI-backed game turns. The route handler
 * passes the parsed JSON value here; validation, graph execution, and response
 * shaping stay together behind this interface.
 */
export async function handleGameRequest(value: unknown, testModels?: GameModels): Promise<{ status: number; body: unknown }> {
  let request: ChatRequest;
  try {
    request = parseChatRequest(value);
  } catch (error) {
    return { status: 400, body: { error: error instanceof Error ? error.message : "Invalid request." } };
  }

  try {
    gameGraph ??= createGameGraph();
    return { status: 200, body: await runGameTurn(request, testModels ? createGameGraph(testModels) : gameGraph) };
  } catch (error) {
    console.error("LangGraph game turn failed:", error);
    return { status: 502, body: { error: "The narrator cannot reach the configured model service. Check GOLEM_BASE_URL, GOLEM_API_KEY, and GOLEM_MODEL." } };
  }
}
