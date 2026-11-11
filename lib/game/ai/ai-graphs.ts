import { AIMessage, HumanMessage, SystemMessage, ToolMessage, type BaseMessage } from "@langchain/core/messages";
import { Annotation, Command, END, interrupt, MemorySaver, START, StateGraph } from "@langchain/langgraph";

import { EVIDENCE, LOCATIONS, SUSPECTS } from "../case-data";
import { INITIAL_SUSPECT_LOCATIONS, PUBLIC_LOCATIONS, PUBLIC_SUSPECTS } from "../case-public";
import { applySuccessfulToolDecision, createRouteDecisionGraph, decisionErrorMessage, resolveToolDecision, validateToolDecision, type PendingTool, type GameRoute, type RouteDecisionRunnable } from "./ai-decision";
import { availableToolsForRoute, executeGameTool, callAgentForRoute, callAgentRouter, callAgentNarrator, bindGameTools, createGameModels, getClefDecisionRunnable, narratorPrompt, type GameModels } from "./ai-interface";
import { signInvestigationState } from "../state-integrity";
import { buildPublicScene } from "../scene";
import { parseChatRequest } from "../validation";
import type { ChatRequest, GameMessage } from "../types";
const MAX_TOOL_CALLS_PER_BATCH = 10;
const MAX_TOOL_ROUNDS = 3;
const MIN_INVESTIGATION_OPTIONS = 2;
const GRAPH_RECURSION_LIMIT = 100;
type Route = GameRoute;
type InvestigationOption = { id: string; label: string; detail: string; calls: PendingTool[] };
const checkpointSaver = new MemorySaver();

function investigationOptionCopy(call: PendingTool) {
  if (call.name === "search_location") {
    const room = PUBLIC_LOCATIONS.find(({ id }) => id === call.args.locationId)?.name ?? "this room";
    return { label: `Search ${room}`, detail: "Look for clues that have not surfaced yet." };
  }
  if (call.name === "move_to_location") {
    const room = PUBLIC_LOCATIONS.find(({ id }) => id === call.args.locationId)?.name ?? "another room";
    return { label: `Go to ${room}`, detail: "Pursue a lead elsewhere in the manor." };
  }
  if (call.name === "get_suspect_information") {
    const suspect = PUBLIC_SUSPECTS.find(({ id }) => id === call.args.suspectId)?.name ?? "a suspect";
    const topic = call.args.topic === "whereabouts" ? "their whereabouts" : call.args.topic === "victim" ? "Arthur" : "the evidence";
    return { label: `Question ${suspect}`, detail: `Ask about ${topic}.` };
  }
  if (call.name === "examine_evidence") {
    const clue = EVIDENCE.find(({ id }) => id === call.args.evidenceId)?.name ?? "a discovered clue";
    return { label: `Examine ${clue}`, detail: "Review what this clue may tell you." };
  }
  return { label: "Test a deduction", detail: "Try a skill check against a theory." };
}

function isMeaningfulInvestigationOption(state: typeof GraphState.State, call: PendingTool) {
  if (call.name === "search_location") {
    const room = LOCATIONS.find(({ id }) => id === call.args.locationId);
    return Boolean(room?.evidence.some((id) => !state.discoveredEvidence.includes(id)));
  }
  if (call.name === "move_to_location") {
    const roomId = call.args.locationId;
    const hasUnfoundClue = LOCATIONS.some(({ id, evidence }) => id === roomId && evidence.some((evidenceId) => !state.discoveredEvidence.includes(evidenceId)));
    const hasUnaskedSuspect = SUSPECTS.some(({ id }) => state.suspectLocations[id] === roomId && !state.questionedSuspects.includes(id));
    return hasUnfoundClue || hasUnaskedSuspect;
  }
  if (call.name === "get_suspect_information") return typeof call.args.suspectId === "string" && !state.questionedSuspects.includes(call.args.suspectId);
  if (call.name === "examine_evidence") return typeof call.args.evidenceId === "string" && state.discoveredEvidence.includes(call.args.evidenceId);
  return call.name === "make_skill_check";
}

function createInvestigationOptions(state: typeof GraphState.State, requested: PendingTool[]): InvestigationOption[] {
  const fallback: PendingTool[][] = requested.map((call) => [call]);
  for (const location of LOCATIONS) {
    if (!location.evidence.some((id) => !state.discoveredEvidence.includes(id))) continue;
    const search = { id: "", name: "search_location", args: { locationId: location.id } };
    fallback.push(location.id === state.location ? [search] : [
      { id: "", name: "move_to_location", args: { locationId: location.id } },
      search,
    ]);
  }
  for (const suspect of SUSPECTS) {
    if (state.questionedSuspects.includes(suspect.id)) continue;
    const interview = { id: "", name: "get_suspect_information", args: { suspectId: suspect.id, topic: "whereabouts" } };
    fallback.push(state.suspectLocations[suspect.id] === state.location ? [interview] : [
      { id: "", name: "move_to_location", args: { locationId: state.suspectLocations[suspect.id] } },
      interview,
    ]);
  }
  for (const evidenceId of state.discoveredEvidence) fallback.push([{ id: "", name: "examine_evidence", args: { evidenceId } }]);
  fallback.push([{ id: "", name: "make_skill_check", args: { difficulty: 14 } }]);

  const options: InvestigationOption[] = [];
  const seen = new Set<string>();
  for (const plan of fallback) {
    let next = { ...state, route: "investigate" as const };
    let valid = true;
    for (const call of plan) {
      if (!availableToolsForRoute("investigate").includes(call.name) || validateToolDecision(next, call)) {
        valid = false;
        break;
      }
      if (call.name === "move_to_location" && typeof call.args.locationId === "string") next = { ...next, location: call.args.locationId };
    }
    const outcome = plan.at(-1);
    if (!valid || !outcome || !isMeaningfulInvestigationOption(next, outcome)) continue;
    const key = plan.map(({ name, args }) => `${name}:${JSON.stringify(args)}`).join("|");
    if (seen.has(key)) continue;
    seen.add(key);
    const optionId = `hint-option-${options.length + 1}`;
    const copy = investigationOptionCopy(outcome);
    options.push({ id: optionId, ...copy, calls: plan.map((call, index) => ({ ...call, id: `${optionId}-step-${index + 1}` })) });
    if (options.length >= MIN_INVESTIGATION_OPTIONS) break;
  }
  return options;
}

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
  reviewOptions: Annotation<InvestigationOption[]>({ reducer: (_current, update) => update, default: () => [] }),
  decisionTrail: Annotation<string[]>({ reducer: (current, update) => current.concat(update), default: () => [] }),
  toolResults: Annotation<string[]>({ reducer: (current, update) => current.concat(update), default: () => [] }),
  approval: Annotation<{ approved: boolean; threadId: string } | null>({ reducer: (_current, update) => update, default: () => null }),
});

export function createGameGraph(models: GameModels = createGameModels(), enableCheckpoints = true, requireHumanReview = true, decisionModel?: RouteDecisionRunnable) {
  const routeDecisionGraph = createRouteDecisionGraph((messages) => callAgentRouter(models, messages), decisionModel ?? models.decision ?? (requireHumanReview ? getClefDecisionRunnable() : undefined));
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
    const routeInstruction = route === "investigate"
      ? "Propose two distinct, useful next steps as two separate, valid tool calls. Each tool call is one self-contained option for the player to choose from; do not execute a chain of actions."
      : "Resolve this action using the selected route. Call applicable tools to perform the requested work, then stop and let the graph narrate the result.";
    const decisionMessages = [new SystemMessage(context), ...state.actionHistory, new HumanMessage(`Player action: ${state.currentAction}\n${routeInstruction}`), ...state.messages];
    let response = await callAgentForRoute(models, route, decisionMessages);
    if (decision.promptForLead && !(response.tool_calls?.length)) {
      const unsearched = LOCATIONS.filter(({ evidence }) => evidence.some((id) => !state.discoveredEvidence.includes(id))).map(({ name }) => name);
      const unasked = SUSPECTS.filter(({ id }) => !state.questionedSuspects.includes(id)).map(({ name }) => name);
      const leads = [...unsearched.map((name) => `search ${name}`), ...unasked.map((name) => `question ${name}`)];
      if (leads.length) response = await callAgentForRoute(models, route, [...decisionMessages, new SystemMessage(`Useful leads remain: ${leads.join("; ")}. Return two distinct, useful one-step options as applicable tool calls. Do not narrate a plan.`)]);
    }
    const maxAllowedCalls = route === "investigate" ? MIN_INVESTIGATION_OPTIONS : MAX_TOOL_CALLS_PER_BATCH;
    const boundedResponse = (response.tool_calls?.length ?? 0) > maxAllowedCalls
      ? new AIMessage({ content: response.content, tool_calls: response.tool_calls!.slice(0, maxAllowedCalls) })
      : response;
    const requestedTools = (boundedResponse.tool_calls ?? []).map((call) => ({ id: call.id ?? `${call.name}_${state.rounds}`, name: call.name, args: call.args as Record<string, unknown> }));
    // Candidate actions are checkpointed until the player chooses one.
    const options = route === "investigate" ? createInvestigationOptions(state, requestedTools) : [];
    const pendingTools = route === "investigate" ? (requireHumanReview ? [] : options[0]?.calls ?? []) : requestedTools;
    return { messages: [boundedResponse], pendingTools, reviewOptions: requireHumanReview ? options : [], continueAgent: false };
  };
  const approvalNode = (state: typeof GraphState.State) => {
    if (!requireHumanReview || state.route !== "investigate") return { approval: { approved: true, threadId: "" } };
    const options = state.reviewOptions.map(({ id, label, detail }) => ({ choiceId: id, label, detail }));
    const response = interrupt({ kind: "investigation_choice", prompt: "Choose which useful lead to pursue.", options });
    const choiceId = typeof response === "object" && response !== null && "choiceId" in response && typeof response.choiceId === "string" ? response.choiceId : "";
    const chosenOption = state.reviewOptions.find((option) => option.id === choiceId);
    if (!chosenOption) throw new Error("The selected investigation option is invalid.");
    return { approval: { approved: true, threadId: "" }, pendingTools: chosenOption.calls, reviewOptions: [] };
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
    for (const call of state.pendingTools.slice(0, state.route === "investigate" ? 2 : MAX_TOOL_CALLS_PER_BATCH)) {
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
    .addNode("human_review", approvalNode)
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
    .addConditionalEdges("investigate", (state) => requireHumanReview ? (state.reviewOptions.length ? "human_review" : "narrate") : (state.pendingTools.length ? "execute_tools" : "narrate"), { human_review: "human_review", execute_tools: "execute_tools", narrate: "narrate" })
    .addConditionalEdges("human_review", (state) => state.approval?.approved ? "execute_tools" : "narrate", { execute_tools: "execute_tools", narrate: "narrate" })
    .addConditionalEdges("execute_tools", (state) => state.pendingTools.length ? "execute_tools" : state.continueAgent ? state.route : "narrate", { execute_tools: "execute_tools", search: "search", interview: "interview", examine: "examine", deduction: "deduction", move: "move", conversation: "conversation", investigate: "investigate", narrate: "narrate" })
    .addEdge("narrate", END)
    .compile(enableCheckpoints ? { checkpointer: checkpointSaver } : {});
}


export function cleanNarration(text: string) {
  const closingThink = text.toLowerCase().lastIndexOf("</think>");
  const answer = closingThink >= 0 ? text.slice(closingThink + "</think>".length) : text.replace(/<think>[\s\S]*$/gi, "");
  return answer.replace(/<\/?think>/gi, "").trim();
}
export function createGameGraphForTest(models: GameModels) { return createGameGraph(models, false, false); }
export async function runGameTurn(request: ChatRequest, graph: ReturnType<typeof createGameGraph>, requireApproval = true, checkpointsEnabled = true) {
  const threadId = request.state.threadId ?? (requireApproval ? crypto.randomUUID() : `test-${crypto.randomUUID()}`);
  const history = request.messages.filter(({ role }) => role !== "tool").map((message) => message.role === "assistant" ? new AIMessage({ content: message.content }) : new HumanMessage(message.content));
  const config = { configurable: { thread_id: threadId }, recursionLimit: GRAPH_RECURSION_LIMIT };
  const result = request.resume
    ? await graph.invoke(new Command({ resume: { choiceId: request.resume.choiceId } }), config)
    : await graph.invoke({ location: request.state.location, suspectLocations: request.state.suspectLocations, currentAction: request.message, actionHistory: history, messages: [], rounds: 0, discoveredEvidence: request.state.discoveredEvidence, visitedLocations: request.state.visitedLocations, questionedSuspects: request.state.questionedSuspects, storyDetails: request.state.storyDetails, hintsUsed: request.state.hintsUsed, pendingTools: [], decisionTrail: [], toolResults: [] }, config);
  const snapshot = checkpointsEnabled ? await graph.getState(config) : undefined;
  const interrupted = requireApproval && Boolean(snapshot?.tasks.some((task) => task.interrupts.length));
  const response = [...result.messages].reverse().find((message) => message instanceof AIMessage) as AIMessage | undefined;
  const notebook = EVIDENCE.filter(({ id }) => result.discoveredEvidence.includes(id)).map(({ id, name, description }) => ({ id, name, description }));
  const state = { ...request.state, discoveredEvidence: result.discoveredEvidence, visitedLocations: result.visitedLocations, questionedSuspects: result.questionedSuspects, storyDetails: result.storyDetails, hintsUsed: result.hintsUsed, suspectLocations: result.suspectLocations, location: result.location, threadId };
  state.stateToken = signInvestigationState(state);
  const reply = typeof response?.content === "string" ? cleanNarration(response.content) : "The narrator has no response yet.";
  state.stateToken = signInvestigationState({ ...state, threadId });
  const turnMessages = request.resume
    ? request.messages.filter((message) => message.role !== "tool")
    : [...request.messages.filter((message) => message.role !== "tool"), { role: "user" as const, content: request.message.startsWith("Investigate the case autonomously") ? "Investigate for me" : request.message }];
  const responseMessages = interrupted ? turnMessages : [...turnMessages, { role: "assistant" as const, content: reply }];
  return { reply: interrupted ? "" : reply, interrupted, approvalPrompt: interrupted ? snapshot?.tasks.flatMap((task) => task.interrupts.map(({ value }) => value))[0] : undefined, messages: responseMessages, notebook, state, scene: buildPublicScene(state.location, state.suspectLocations), agentDecisions: interrupted ? [] : result.decisionTrail };
}
