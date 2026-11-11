import { AIMessage, HumanMessage, SystemMessage, ToolMessage, type BaseMessage } from "@langchain/core/messages";
import { Annotation, END, START, StateGraph } from "@langchain/langgraph";

import { EVIDENCE, LOCATIONS, SUSPECTS } from "../case-data";
import { INITIAL_SUSPECT_LOCATIONS, PUBLIC_LOCATIONS, PUBLIC_SUSPECTS } from "../case-public";
import { applySuccessfulToolDecision, createRouteDecisionGraph, decisionErrorMessage, resolveToolDecision, validateToolDecision, type PendingTool, type GameRoute } from "./ai-decision";
import { availableToolsForRoute, executeGameTool, callAgentForRoute, callAgentRouter, callAgentNarrator, bindGameTools, createGameModels, narratorPrompt, type GameModels } from "./ai-interface";
import { signInvestigationState } from "../state-integrity";
import { buildPublicScene } from "../scene";
import { parseChatRequest } from "../validation";
import type { ChatRequest, GameMessage } from "../types";
const MAX_TOOL_CALLS_PER_BATCH = 10;
const MAX_TOOL_ROUNDS = 3;
const GRAPH_RECURSION_LIMIT = 100;
type Route = GameRoute;

function describeToolOutcome(message: ToolMessage): string | undefined {
  const raw = typeof message.content === "string" ? message.content : String(message.content);
  let result: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return undefined;
    result = parsed as Record<string, unknown>;
  } catch {
    return undefined;
  }
  if ("error" in result) return `The ${message.name ?? "requested action"} action could not be completed: ${String(result.error)}`;
  if (message.name === "get_suspect_information") {
    return typeof result.suspect === "string" && typeof result.claim === "string"
      ? `${result.suspect} said: “${result.claim}”`
      : undefined;
  }
  if (message.name === "search_location") {
    const location = PUBLIC_LOCATIONS.find(({ id }) => id === result.location)?.name ?? String(result.location ?? "the room");
    const evidence = Array.isArray(result.evidence) ? result.evidence : [];
    const findings = evidence.flatMap((item) => typeof item === "object" && item !== null && "name" in item && "description" in item
      ? [`${String(item.name)}: ${String(item.description)}`]
      : []);
    return findings.length ? `Searching ${location} revealed ${findings.join("; ")}.` : `Searching ${location} revealed no case evidence.`;
  }
  if (message.name === "move_to_location") {
    const location = typeof result.location === "object" && result.location !== null && "name" in result.location ? String(result.location.name) : "the requested room";
    return `You moved to ${location}.`;
  }
  if (message.name === "move_suspect_to_location") return typeof result.suspect === "string" && typeof result.location === "string" ? `${result.suspect} moved to ${result.location}.` : undefined;
  if (message.name === "examine_evidence") return typeof result.name === "string" && typeof result.description === "string" ? `Examining ${result.name} revealed: ${result.description}` : undefined;
  if (message.name === "make_skill_check") return typeof result.roll === "number" && typeof result.difficulty === "number" ? `The check rolled ${result.roll} against ${result.difficulty} and ${result.success ? "succeeded" : "failed"}.` : undefined;
  if (message.name === "get_player_background") return `Your background: ${raw}`;
  if (message.name === "expand_story" && typeof result.detail === "string") return `An improvised detail: ${result.detail}`;
  return undefined;
}

const GraphState = Annotation.Root({
  location: Annotation<string>(),
  suspectLocations: Annotation<Record<string, string>>({ reducer: (_current, update) => update, default: () => INITIAL_SUSPECT_LOCATIONS }),
  currentAction: Annotation<string>(),
  actionHistory: Annotation<BaseMessage[]>({ reducer: (_current, update) => update, default: () => [] }),
  messages: Annotation<BaseMessage[]>({ reducer: (current, update) => current.concat(update), default: () => [] }),
  route: Annotation<Route>(),
  rounds: Annotation<number>({ reducer: (_current, update) => update, default: () => 0 }),
  continueAgent: Annotation<boolean>({ reducer: (_current, update) => update, default: () => false }),
  discoveredEvidence: Annotation<string[]>({ reducer: (_current, update) => update, default: () => [] }),
  visitedLocations: Annotation<string[]>({ reducer: (_current, update) => update, default: () => [] }),
  questionedSuspects: Annotation<string[]>({ reducer: (_current, update) => update, default: () => [] }),
  storyDetails: Annotation<{ id: string; subject: string; detail: string; source: string }[]>({ reducer: (_current, update) => update, default: () => [] }),
  hintsUsed: Annotation<number>({ reducer: (_current, update) => update, default: () => 0 }),
  pendingTools: Annotation<PendingTool[]>({ reducer: (_current, update) => update, default: () => [] }),
  decisionTrail: Annotation<string[]>({ reducer: (current, update) => current.concat(update), default: () => [] }),
  toolResults: Annotation<string[]>({ reducer: (current, update) => current.concat(update), default: () => [] }),
});

export function createGameGraph(models: GameModels = createGameModels()) {
  const routeDecisionGraph = createRouteDecisionGraph((messages) => callAgentRouter(models, messages));
  const routeModels = new Map<Route, { invoke: (messages: BaseMessage[]) => Promise<AIMessage> }>();
  for (const route of ["search", "interview", "examine", "deduction", "move", "investigate", "conversation"] as const) routeModels.set(route, bindGameTools(models, route));
  const routeAction = async (state: typeof GraphState.State) => {
    const decision = await routeDecisionGraph.invoke({ currentAction: state.currentAction, actionHistory: state.actionHistory });
    return { route: decision.route, ...(decision.route === "investigate" ? { hintsUsed: state.hintsUsed + 1 } : {}) };
  };
  const selectPath = (state: typeof GraphState.State) => state.route;
  const resolveRules = async (state: typeof GraphState.State, route: Route) => {
    const occupantsByRoom = Object.fromEntries(PUBLIC_LOCATIONS.map(({ id, name }) => [name, PUBLIC_SUSPECTS.filter(({ id: suspectId }) => state.suspectLocations[suspectId] === id).map(({ name: suspectName }) => suspectName)]));
    const context = `${narratorPrompt}\nCurrent location: ${state.location}. Suspect locations and current occupants by room: ${JSON.stringify(occupantsByRoom)}. Discovered evidence IDs: ${state.discoveredEvidence.join(", ") || "none"}. The graph selected route: ${route}. Use a tool for factual lookups. For a combined action, complete the requested movement and investigation: call move_to_location before searching/interviewing in the destination, and then continue using the updated location. For move, call move_to_location only if the player explicitly asked to travel. Call move_suspect_to_location only if the player explicitly said a suspect moves. Never claim anyone changed rooms unless the corresponding tool succeeds. Interviews require the suspect to be in the player's current room; travel to them first when the player asks to interview someone elsewhere. Search only the current location after any requested move. For examine, only examine discovered clues. For deduction, make a skill check when requested.`;
    const decision = resolveToolDecision(state.currentAction, route, state.rounds, state.discoveredEvidence, state.questionedSuspects);
    if (!decision.shouldCallAgent) return { messages: [], pendingTools: [], continueAgent: false };
    const agentModel = routeModels.get(route);
    if (!agentModel) return { messages: [], pendingTools: [], continueAgent: false };
    const decisionMessages = [new SystemMessage(context), ...state.actionHistory, new HumanMessage(`Player action: ${state.currentAction}\nResolve this action using the selected route. Call applicable tools to perform the requested work, then stop and let the graph narrate the result.`), ...state.messages];
    let response = await callAgentForRoute(models, route, decisionMessages);
    if (decision.promptForLead && !(response.tool_calls?.length)) {
      const unsearched = LOCATIONS.filter(({ evidence }) => evidence.some((id) => !state.discoveredEvidence.includes(id))).map(({ name }) => name);
      const unasked = SUSPECTS.filter(({ id }) => !state.questionedSuspects.includes(id)).map(({ name }) => name);
      const leads = [...unsearched.map((name) => `search ${name}`), ...unasked.map((name) => `question ${name}`)];
      if (leads.length) response = await callAgentForRoute(models, route, [...decisionMessages, new SystemMessage(`Useful leads remain: ${leads.join("; ")}. Perform the single highest-priority next lead now with an applicable tool. Do not narrate a plan.`)]);
    }
    const maxAllowedCalls = route === "investigate" ? 1 : MAX_TOOL_CALLS_PER_BATCH;
    const boundedResponse = (response.tool_calls?.length ?? 0) > maxAllowedCalls
      ? new AIMessage({ content: response.content, tool_calls: response.tool_calls!.slice(0, maxAllowedCalls) })
      : response;
    const requestedTools = (boundedResponse.tool_calls ?? []).map((call) => ({ id: call.id ?? `${call.name}_${state.rounds}`, name: call.name, args: call.args as Record<string, unknown> }));
    // Autonomous investigation advances one tool action at a time. This gives
    // the narrator a completed result to report before the player chooses again.
    const pendingTools = route === "investigate" ? requestedTools.slice(0, 1) : requestedTools;
    return { messages: [boundedResponse], pendingTools, continueAgent: false };
  };
  const searchNode = (state: typeof GraphState.State) => resolveRules(state, "search");
  const interviewNode = (state: typeof GraphState.State) => resolveRules(state, "interview");
  const examineNode = (state: typeof GraphState.State) => resolveRules(state, "examine");
  const deductionNode = (state: typeof GraphState.State) => resolveRules(state, "deduction");
  const conversationNode = (state: typeof GraphState.State) => resolveRules(state, "conversation");
  const executeToolsNode = async (state: typeof GraphState.State) => {
    const toolMessages: ToolMessage[] = [];
    let decisionState = {
      location: state.location,
      suspectLocations: { ...state.suspectLocations },
      currentAction: state.currentAction,
      route: state.route,
      rounds: state.rounds,
      discoveredEvidence: [...state.discoveredEvidence],
      questionedSuspects: [...state.questionedSuspects],
      visitedLocations: [...state.visitedLocations],
      storyDetails: [...state.storyDetails],
    };
    for (const call of state.pendingTools.slice(0, state.route === "investigate" ? 1 : MAX_TOOL_CALLS_PER_BATCH)) {
      if (!availableToolsForRoute(state.route).includes(call.name)) {
        toolMessages.push(new ToolMessage({ content: decisionErrorMessage(`Tool ${call.name} is not available on the ${state.route} route.`), tool_call_id: call.id, name: call.name }));
        continue;
      }
      const error = validateToolDecision(decisionState, call);
      if (error) {
        toolMessages.push(new ToolMessage({ content: decisionErrorMessage(error), tool_call_id: call.id, name: call.name }));
        continue;
      }
      try {
        const raw = await executeGameTool(call.name, call.args);
        const parsedResult: unknown = typeof raw === "string" ? JSON.parse(raw) : raw;
        decisionState = { ...decisionState, ...applySuccessfulToolDecision(decisionState, call, parsedResult) };
        toolMessages.push(new ToolMessage({ content: typeof raw === "string" ? raw : JSON.stringify(raw), tool_call_id: call.id, name: call.name }));
      } catch (error) {
        toolMessages.push(new ToolMessage({ content: JSON.stringify({ error: error instanceof Error ? error.message : "Tool execution failed." }), tool_call_id: call.id, name: call.name }));
      }
    }
    return {
      messages: toolMessages,
      location: decisionState.location,
      suspectLocations: decisionState.suspectLocations,
      discoveredEvidence: decisionState.discoveredEvidence,
      visitedLocations: decisionState.visitedLocations,
      questionedSuspects: decisionState.questionedSuspects,
      storyDetails: decisionState.storyDetails,
      hintsUsed: state.hintsUsed,
      pendingTools: [],
      rounds: state.rounds + (toolMessages.length ? 1 : 0),
      continueAgent: state.route !== "investigate" && state.rounds + 1 < MAX_TOOL_ROUNDS && toolMessages.some(({ content }) => !String(content).includes('"error"')),
      decisionTrail: toolMessages.filter(({ content }) => !String(content).includes('"error"')).map(({ name }) => name ?? "unknown_tool"),
      toolResults: toolMessages.map(({ content }) => typeof content === "string" ? content : JSON.stringify(content)),
    };
  };
  const narrate = async (state: typeof GraphState.State) => {
    const context = `${narratorPrompt}\nCurrent location: ${state.location}. Route: ${state.route}. Persisted improvised details: ${JSON.stringify(state.storyDetails)}. Use only the authoritative tool results provided below for case facts. Report the outcome of every successful tool result in this reply. In particular, if a suspect interview succeeded, state the substance of what the suspect said; never stop at saying the player questioned or interviewed them. Only describe actions confirmed by successful tool results. If a tool failed or returned an error, say it could not be completed and why. Never imply a requested or planned action happened without its result. End at this completed outcome so the player can choose what to do next; do not advance the investigation further or append a menu of next actions.`;
    const toolMessages = state.messages.filter((message) => message instanceof ToolMessage);
    if (state.route === "investigate" && toolMessages.length === 0) {
      return { messages: [new AIMessage({ content: "I haven't completed an investigative step yet. Give me a specific lead or action to pursue." })] };
    }
    const result = await callAgentNarrator(models, [new SystemMessage(context), ...state.actionHistory, new HumanMessage(`Player action: ${state.currentAction}`), ...toolMessages]);
    const outcomeLines = toolMessages.map(describeToolOutcome).filter((line): line is string => Boolean(line));
    const content = typeof result.content === "string" ? result.content.trim() : "";
    const completedReply = outcomeLines.length ? `${content}${content ? "\n\n" : ""}${outcomeLines.join("\n")}` : content;
    return { messages: [new AIMessage({ content: completedReply })] };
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
    .addNode("investigate", (state) => resolveRules(state, "investigate"))
    .addConditionalEdges("route_action", selectPath, { search: "search", interview: "interview", examine: "examine", deduction: "deduction", move: "move", investigate: "investigate", conversation: "conversation" })
    .addConditionalEdges("search", (state) => state.pendingTools.length ? "execute_tools" : "narrate", { execute_tools: "execute_tools", narrate: "narrate" })
    .addConditionalEdges("interview", (state) => state.pendingTools.length ? "execute_tools" : "narrate", { execute_tools: "execute_tools", narrate: "narrate" })
    .addConditionalEdges("examine", (state) => state.pendingTools.length ? "execute_tools" : "narrate", { execute_tools: "execute_tools", narrate: "narrate" })
    .addConditionalEdges("deduction", (state) => state.pendingTools.length ? "execute_tools" : "narrate", { execute_tools: "execute_tools", narrate: "narrate" })
    .addConditionalEdges("conversation", (state) => state.pendingTools.length ? "execute_tools" : "narrate", { execute_tools: "execute_tools", narrate: "narrate" })
    .addConditionalEdges("move", (state) => state.pendingTools.length ? "execute_tools" : "narrate", { execute_tools: "execute_tools", narrate: "narrate" })
    .addConditionalEdges("investigate", (state) => state.pendingTools.length ? "execute_tools" : "narrate", { execute_tools: "execute_tools", narrate: "narrate" })
    .addConditionalEdges("execute_tools", (state) => state.pendingTools.length ? "execute_tools" : state.continueAgent ? state.route : "narrate", { execute_tools: "execute_tools", search: "search", interview: "interview", examine: "examine", deduction: "deduction", move: "move", conversation: "conversation", investigate: "investigate", narrate: "narrate" })
    .addEdge("narrate", END)
    .compile();
}


export function cleanNarration(text: string) {
  const closingThink = text.toLowerCase().lastIndexOf("</think>");
  const answer = closingThink >= 0 ? text.slice(closingThink + "</think>".length) : text.replace(/<think>[\s\S]*$/gi, "");
  return answer.replace(/<\/?think>/gi, "").trim();
}
export function createGameGraphForTest(models: GameModels) { return createGameGraph(models); }
export async function runGameTurn(request: ChatRequest, graph: ReturnType<typeof createGameGraph>) {
  const history = request.messages.filter(({ role }) => role !== "tool").map((message) => message.role === "assistant" ? new AIMessage({ content: message.content }) : new HumanMessage(message.content));
  const result = await graph.invoke({ location: request.state.location, suspectLocations: request.state.suspectLocations, currentAction: request.message, actionHistory: history, messages: [], rounds: 0, discoveredEvidence: request.state.discoveredEvidence, visitedLocations: request.state.visitedLocations, questionedSuspects: request.state.questionedSuspects, storyDetails: request.state.storyDetails, hintsUsed: request.state.hintsUsed, pendingTools: [], decisionTrail: [], toolResults: [] }, { recursionLimit: GRAPH_RECURSION_LIMIT });
  const response = [...result.messages].reverse().find((message) => message instanceof AIMessage) as AIMessage | undefined;
  const notebook = EVIDENCE.filter(({ id }) => result.discoveredEvidence.includes(id)).map(({ id, name, description }) => ({ id, name, description }));
  const state = { ...request.state, discoveredEvidence: result.discoveredEvidence, visitedLocations: result.visitedLocations, questionedSuspects: result.questionedSuspects, storyDetails: result.storyDetails, hintsUsed: result.hintsUsed, suspectLocations: result.suspectLocations, location: result.location };
  state.stateToken = signInvestigationState(state);
  const reply = typeof response?.content === "string" ? cleanNarration(response.content) : "The narrator has no response yet.";
  return { reply, messages: [...request.messages.filter((message) => message.role !== "tool"), { role: "user" as const, content: request.message }, { role: "assistant" as const, content: reply }], notebook, state, scene: buildPublicScene(state.location, state.suspectLocations), agentDecisions: result.decisionTrail };
}
