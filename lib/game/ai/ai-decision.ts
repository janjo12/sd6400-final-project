import { AIMessage, HumanMessage, SystemMessage, type BaseMessage } from "@langchain/core/messages";
import { tool } from "@langchain/core/tools";
import { Annotation, END, START, StateGraph } from "@langchain/langgraph";
import { z } from "zod";
import { SUSPECTS } from "../case-data";
import { PUBLIC_LOCATIONS, PUBLIC_SUSPECTS } from "../case-public";

export type GameRoute = "search" | "interview" | "examine" | "deduction" | "move" | "investigate" | "conversation";
export type PendingTool = { id: string; name: string; args: Record<string, unknown> };
export type StoryDetail = { id: string; subject: string; detail: string; source: string };

export type DecisionState = {
  location: string;
  suspectLocations: Record<string, string>;
  currentAction: string;
  route: GameRoute;
  rounds: number;
  discoveredEvidence: string[];
  questionedSuspects: string[];
  visitedLocations: string[];
  storyDetails: StoryDetail[];
};

export type ToolDecision = {
  shouldCallAgent: boolean;
  promptForLead: boolean;
};

const routePrompt = `Choose exactly one route that best matches the player's latest action. Use search for searching a room, interview for asking a suspect, examine for examining discovered evidence, deduction for testing a theory, move when travel is the main request, investigate when asked to take initiative and perform one useful case-solving step, and conversation for other requests. For combined travel and investigation, choose investigate.`;
const decisionRoutes: GameRoute[] = ["search", "interview", "examine", "deduction", "move", "investigate", "conversation"];

export type RouteDecisionAnswer = { type: "choice"; name: string | null; choice: string | boolean; confidence: number };
export type RouteDecisionInput = { questions: { name: string; type: "choice"; instructions: string; choices: { value: string; description: string }[] }[]; input: string };
export type RouteDecisionRunnable = (input: RouteDecisionInput) => Promise<RouteDecisionAnswer[]>;

/** Placeholder tools signal route choices; the decision graph handles them as branches. */
export const routeDecisionTools = decisionRoutes.map((route) => tool(async () => route, {
  name: route,
  description: `Select the ${route} route for the player's latest action.`,
  schema: z.object({}),
}));

/** Builds the professor-style conditional graph that turns a route tool call into a game route. */
export function createRouteDecisionGraph(invokeDecisionModel: (messages: BaseMessage[]) => Promise<AIMessage>, invokeClefDecision?: RouteDecisionRunnable) {
  const State = Annotation.Root({
    currentAction: Annotation<string>(),
    actionHistory: Annotation<BaseMessage[]>({ reducer: (_current, update) => update, default: () => [] }),
    toolCalls: Annotation<{ name: string }[]>({ reducer: (_current, update) => update, default: () => [] }),
    route: Annotation<GameRoute>(),
  });

  const chooseRoute = async (state: typeof State.State) => {
    const messages = [new SystemMessage(routePrompt), ...state.actionHistory, new HumanMessage(state.currentAction)];
    if (invokeClefDecision) {
      const questions = [{ name: "route", type: "choice" as const, instructions: routePrompt, choices: decisionRoutes.map((route) => ({ value: route, description: `Route the action to ${route}.` })) }];
      const answers = await invokeClefDecision({ questions, input: JSON.stringify({ action: state.currentAction, recentConversation: state.actionHistory.slice(-6).map((message) => ({ role: message.getType(), content: message.content })) }) });
      const answer = answers.find((item) => item.name === "route") ?? answers[0];
      const selected = answer?.type === "choice" && typeof answer.choice === "string" && decisionRoutes.includes(answer.choice as GameRoute) ? answer.choice : undefined;
      if (!selected) throw new Error("Clef decision failed to return a valid route choice.");
      return { toolCalls: [{ name: selected }] };
    }
    let response = await invokeDecisionModel(messages);
    let calls = response.tool_calls ?? [];
    if (calls.length !== 1 || !decisionRoutes.includes(calls[0]?.name as GameRoute)) {
      response = await invokeDecisionModel([...messages, new SystemMessage("Your previous response did not select exactly one valid route tool. Call one available route tool now.")]);
      calls = response.tool_calls ?? [];
    }
    return { toolCalls: calls.map(({ name }) => ({ name })) };
  };
  const selectBranch = (state: typeof State.State) => {
    const selected = state.toolCalls.at(-1)?.name;
    return decisionRoutes.includes(selected as GameRoute) ? selected! : "decision_failure";
  };
  const failedDecision = () => { throw new Error("Routing failed: the model did not return exactly one valid route tool call after retry."); };
  const workflow = new StateGraph(State)
    .addNode("choose_route", chooseRoute)
    .addNode("decision_failure", failedDecision)
    .addNode("search", () => ({ route: "search" as const }))
    .addNode("interview", () => ({ route: "interview" as const }))
    .addNode("examine", () => ({ route: "examine" as const }))
    .addNode("deduction", () => ({ route: "deduction" as const }))
    .addNode("move", () => ({ route: "move" as const }))
    .addNode("investigate", () => ({ route: "investigate" as const }))
    .addNode("conversation", () => ({ route: "conversation" as const }))
    .addEdge(START, "choose_route")
    .addConditionalEdges("choose_route", selectBranch, {
      search: "search", interview: "interview", examine: "examine", deduction: "deduction", move: "move", investigate: "investigate", conversation: "conversation", decision_failure: "decision_failure",
    })
    .addEdge("search", END)
    .addEdge("interview", END)
    .addEdge("examine", END)
    .addEdge("deduction", END)
    .addEdge("move", END)
    .addEdge("investigate", END)
    .addEdge("conversation", END)
    .addEdge("decision_failure", END)
    .compile();

  return workflow;
}

const MAX_TOOL_ROUNDS = 3;

/** Decides whether this action still needs an agent tool batch. */
export function resolveToolDecision(action: string, route: GameRoute, rounds: number, discoveredEvidence: string[], questionedSuspects: string[]): ToolDecision {
  const isBackgroundQuestion = /\b(who am i|why|reason|invitation|invite|summon|note|background|who is rowan)\b/i.test(action);
  const isCharacterMovement = /\b(eleanor|mercer|thomas|dr\.\s*mercer|thomas reed|eleanor blackwood)\b[\s\S]{0,80}\b(move|moves|bring|brings|come|comes|go|goes|enter|enters|join|joins|follow|follows|leave|leaves|head|heads|walk|walks|return|returns)\b/i.test(action);
  const shouldCallAgent = rounds < MAX_TOOL_ROUNDS && !(route === "conversation" && !isBackgroundQuestion && !isCharacterMovement);
  const promptForLead = shouldCallAgent && route === "investigate" && rounds < MAX_TOOL_ROUNDS;
  return { shouldCallAgent, promptForLead };
}

export function validateToolDecision(state: DecisionState, call: PendingTool): string | undefined {
  if (call.name === "search_location" && call.args.locationId !== state.location) return "The player can only search their current location.";

  if (call.name === "move_to_location") {
    const target = PUBLIC_LOCATIONS.find(({ id }) => id === call.args.locationId);
    if (!target) return "Unknown location.";
    const actionText = state.currentAction.toLocaleLowerCase();
    const requestedRoom = actionText.includes(target.id) || actionText.includes(target.name.toLocaleLowerCase());
    if (!requestedRoom && state.route !== "investigate") return "The requested action does not name that destination.";
  }

  if (call.name === "move_suspect_to_location") {
    const suspectId = call.args.suspectId;
    const locationId = call.args.locationId;
    if (typeof suspectId !== "string" || !SUSPECTS.some(({ id }) => id === suspectId) || typeof locationId !== "string" || !PUBLIC_LOCATIONS.some(({ id }) => id === locationId)) return "Unknown suspect or location.";
    const suspect = PUBLIC_SUSPECTS.find(({ id }) => id === suspectId)!;
    const target = PUBLIC_LOCATIONS.find(({ id }) => id === locationId)!;
    const actionText = state.currentAction.toLocaleLowerCase();
    const namesCharacter = actionText.includes(suspectId) || actionText.includes(suspect.name.toLocaleLowerCase());
    const asksMovement = /\b(move|moves|bring|brings|come|comes|go|goes|enter|enters|join|joins|follow|follows|leave|leaves|head|heads|walk|walks|return|returns)\b/i.test(state.currentAction);
    const namesTarget = actionText.includes(locationId) || actionText.includes(target.name.toLocaleLowerCase());
    const asksToJoinPlayer = /\b(join|follow)\s+me\b/i.test(state.currentAction) && locationId === state.location;
    if (!namesCharacter || !asksMovement || (!namesTarget && !asksToJoinPlayer)) return "The action must explicitly ask this character to move to the named room or join the player.";
  }

  if (call.name === "examine_evidence" && (typeof call.args.evidenceId !== "string" || !state.discoveredEvidence.includes(call.args.evidenceId))) return "That evidence has not been discovered.";

  if (call.name === "get_suspect_information" && typeof call.args.suspectId === "string" && state.suspectLocations[call.args.suspectId] !== state.location) return "That suspect is not in the player's current room. Move to their current location before interviewing them.";

  if (call.name === "expand_story" && (typeof call.args.subject !== "string" || typeof call.args.detail !== "string" || typeof call.args.source !== "string")) return "Invalid story detail.";

  return undefined;
}

export function applySuccessfulToolDecision(state: DecisionState, call: PendingTool, result: unknown): Partial<DecisionState> {
  const next: Partial<DecisionState> = {};
  if (call.name === "move_to_location" && typeof call.args.locationId === "string") {
    next.location = call.args.locationId;
    next.visitedLocations = [...new Set([...state.visitedLocations, call.args.locationId])];
  }
  if (call.name === "move_suspect_to_location" && typeof call.args.suspectId === "string" && typeof call.args.locationId === "string") {
    next.suspectLocations = { ...state.suspectLocations, [call.args.suspectId]: call.args.locationId };
  }
  if (call.name === "search_location" && typeof result === "object" && result !== null && "evidence" in result && Array.isArray(result.evidence)) {
    const found = result.evidence.filter((item): item is { id: string } => typeof item === "object" && item !== null && "id" in item && typeof item.id === "string").map(({ id }) => id);
    next.discoveredEvidence = [...new Set([...state.discoveredEvidence, ...found])];
  }
  if (call.name === "search_location" && typeof call.args.locationId === "string") next.visitedLocations = [...new Set([...(next.visitedLocations ?? state.visitedLocations), call.args.locationId])];
  if (call.name === "get_suspect_information" && typeof call.args.suspectId === "string") next.questionedSuspects = [...new Set([...state.questionedSuspects, call.args.suspectId])];
  if (call.name === "expand_story") {
    const subject = call.args.subject as string;
    const detail = call.args.detail as string;
    const source = call.args.source as string;
    next.storyDetails = [...state.storyDetails, { id: `story_${state.storyDetails.length + 1}`, subject: subject.slice(0, 80), detail: detail.slice(0, 240), source: source.slice(0, 80) }];
  }
  return next;
}

export function decisionErrorMessage(message: string) {
  return JSON.stringify({ error: message });
}
