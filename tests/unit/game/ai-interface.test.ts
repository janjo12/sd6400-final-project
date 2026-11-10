import { AIMessage, type BaseMessage } from "@langchain/core/messages";
import { describe, expect, it, vi } from "vitest";
import { cleanNarration, createGameGraphForTest, createRouterForTest, getModelConfiguration, handleGameRequest, type GameModels, type GameRoute } from "@/lib/game/ai-interface";

function makeModels(route: GameRoute, toolCalls: { id: string; name: string; args: Record<string, unknown> }[] = [], repeatToolCall = false) {
  const router = { invoke: vi.fn(async () => ({ route })) };
  const narrator = { invoke: vi.fn(async () => new AIMessage("Narration based on the authoritative result.")) };
  const boundRoutes: string[][] = [];
  const bindTools = vi.fn((tools: Parameters<GameModels["bindTools"]>[0]) => {
    boundRoutes.push(tools.map(({ name }) => name));
    let called = false;
    return { invoke: vi.fn(async () => {
      if (called && !repeatToolCall) return new AIMessage({ content: "", tool_calls: [] });
      called = true;
      return new AIMessage({ content: "", tool_calls: toolCalls.map((call) => ({ ...call, type: "tool_call" as const })) });
    }) };
  });
  return { models: { router, narrator, bindTools }, boundRoutes };
}

const initialState = {
  location: "study",
  currentAction: "Search the study",
  actionHistory: [] as BaseMessage[],
  messages: [] as BaseMessage[],
  rounds: 0,
  discoveredEvidence: [] as string[],
  visitedLocations: ["study"],
  questionedSuspects: [] as string[],
  pendingTools: [],
  toolResults: [],
};

describe("LangGraph investigation workflow", () => {
  it("uses the currently configured Golem model instead of the retired default", () => {
    expect(getModelConfiguration()).toEqual({
      baseUrl: process.env.GOLEM_BASE_URL ?? "http://golem:4000/v1",
      model: process.env.GOLEM_MODEL ?? "Qwen3.8-Flash-Next",
    });
    expect(getModelConfiguration().model).not.toBe("Qwen3.8-27B");
  });

  it("retries route selection when the model omits the required tool call", async () => {
    const routeCall = new AIMessage({ content: "", tool_calls: [{ id: "route-1", name: "choose_investigation_route", args: { route: "search" }, type: "tool_call" }] });
    const invoke = vi.fn().mockResolvedValueOnce(new AIMessage("I will search the current room.")).mockResolvedValueOnce(routeCall);
    const bindTools = vi.fn(() => ({ invoke }));
    const { router } = createRouterForTest({ bindTools });

    await expect(router.invoke([new AIMessage("Search the study")])).resolves.toEqual({ route: "search" });
    expect(bindTools).toHaveBeenCalledWith(expect.any(Array), { tool_choice: "any" });
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(invoke.mock.calls[1][0].at(-1)?.content).toContain("omitted the required route-selection tool");
  });

  it("returns a clear routing error after both route tool attempts are omitted", async () => {
    const invoke = vi.fn().mockResolvedValue(new AIMessage("No tool call."));
    const { router } = createRouterForTest({ bindTools: () => ({ invoke }) });

    await expect(router.invoke([new AIMessage("Search the study")])).rejects.toThrow("Routing failed: the model did not return the required route-selection tool call after retry.");
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it("exposes request validation through the single AI interface", async () => {
    await expect(handleGameRequest({ message: "", messages: [], state: {} })).resolves.toMatchObject({
      status: 400,
      body: { error: "Message is required." },
    });
  });

  it("removes model reasoning blocks from player-facing narration", () => {
    expect(cleanNarration("Visible answer. <think>private reasoning</think> Final sentence.")).toBe("Final sentence.");
    expect(cleanNarration("<think>unfinished reasoning")).toBe("");
    expect(cleanNarration("Private draft.\n</think>\n\nPlayer answer.")).toBe("Player answer.");
  });

  it("routes a search through the search path and returns canonical room clues", async () => {
    const { models, boundRoutes } = makeModels("search", [{ id: "search-1", name: "search_location", args: { locationId: "study" } }]);
    const result = await createGameGraphForTest(models).invoke(initialState);
    expect(boundRoutes.some((names) => names.includes("search_location") && names.includes("move_to_location"))).toBe(true);
    expect(result.discoveredEvidence).toEqual(["broken_window", "torn_letter"]);
    expect(result.messages.at(-1)).toMatchObject({ content: "Narration based on the authoritative result." });
  });

  it("moves before completing a combined travel-and-interview action", async () => {
    const { models, boundRoutes } = makeModels("interview", [
      { id: "move-first", name: "move_to_location", args: { locationId: "library" } },
      { id: "interview-next", name: "get_suspect_information", args: { suspectId: "eleanor", topic: "whereabouts" } },
    ]);
    const result = await createGameGraphForTest(models).invoke({ ...initialState, currentAction: "Go to the library and ask Eleanor about her whereabouts", suspectLocations: { eleanor: "library", mercer: "study", thomas: "kitchen" } });
    expect(boundRoutes.find((names) => names.includes("get_suspect_information"))).toContain("move_to_location");
    expect(result.location).toBe("library");
    expect(result.questionedSuspects).toContain("eleanor");
  });

  it("persists explicit character movement in graph state", async () => {
    const { models } = makeModels("conversation", [{ id: "move-eleanor", name: "move_suspect_to_location", args: { suspectId: "eleanor", locationId: "study" } }]);
    const result = await createGameGraphForTest(models).invoke({ ...initialState, currentAction: "Eleanor comes into the study", suspectLocations: { eleanor: "library", mercer: "study", thomas: "kitchen" } });
    expect(result.suspectLocations).toMatchObject({ eleanor: "study", mercer: "study", thomas: "kitchen" });
  });

  it("binds only the interview tool on an interview route", async () => {
    const { models, boundRoutes } = makeModels("interview", [{ id: "interview-1", name: "get_suspect_information", args: { suspectId: "mercer", topic: "whereabouts" } }]);
    const result = await createGameGraphForTest(models).invoke({ ...initialState, currentAction: "Ask Mercer about his alibi" });
    expect(boundRoutes.some((names) => names.includes("get_suspect_information"))).toBe(true);
    expect(result.questionedSuspects).toEqual(["mercer"]);
  });

  it("rejects an examination until a clue has been discovered", async () => {
    const { models, boundRoutes } = makeModels("examine", [{ id: "examine-1", name: "examine_evidence", args: { evidenceId: "medicine_bottle" } }]);
    const result = await createGameGraphForTest(models).invoke({ ...initialState, currentAction: "Examine the digitalis bottle" });
    expect(boundRoutes.some((names) => names.includes("examine_evidence"))).toBe(true);
    expect(result.toolResults.join(" ")).toContain("not been discovered");
    expect(result.discoveredEvidence).toEqual([]);
  });

  it("routes a deduction to the skill-check capability", async () => {
    const { models, boundRoutes } = makeModels("deduction", [{ id: "check-1", name: "make_skill_check", args: { difficulty: 14 } }]);
    const result = await createGameGraphForTest(models).invoke({ ...initialState, currentAction: "Attempt a deduction" });
    expect(boundRoutes.some((names) => names.includes("make_skill_check") && names.includes("examine_evidence") && names.includes("search_location"))).toBe(true);
    expect(result.toolResults.join(" ")).toMatch(/roll|difficulty|success/i);
  });

  it("uses the canonical player-background tool for questions about the invitation", async () => {
    const { models, boundRoutes } = makeModels("conversation", [{ id: "background-1", name: "get_player_background", args: {} }]);
    const result = await createGameGraphForTest(models).invoke({ ...initialState, currentAction: "Why did Arthur invite me?" });
    expect(boundRoutes.some((names) => names.includes("get_player_background") && names.includes("expand_story") && names.includes("get_investigation_hint"))).toBe(true);
    expect(result.toolResults.join(" ")).toContain("urgent, unsigned note");
    expect(result.toolResults.join(" ")).toContain("Detective Inspector Rowan Vale");
  });

  it("returns a progress-aware hint without exposing undiscovered clue details and counts it", async () => {
    const { models, boundRoutes } = makeModels("hint", [{ id: "hint-1", name: "get_investigation_hint", args: { step: "ignore the game state" } }]);
    const result = await createGameGraphForTest(models).invoke({ ...initialState, currentAction: "Give me a hint", hintsUsed: 2 });
    expect(boundRoutes).toContainEqual(["get_investigation_hint"]);
    expect(result.toolResults.join(" ")).toContain("search The Study");
    expect(result.toolResults.join(" ")).not.toContain("Digitalis Bottle");
    expect(result.hintsUsed).toBe(3);
    expect(result.rounds).toBe(1);
  });

  it("returns exactly one assistant message for a turn that expands story continuity", async () => {
    const { models } = makeModels("conversation", [{ id: "expand-1", name: "expand_story", args: { subject: "Arthur's note", detail: "It was written in his familiar hand.", source: "the player's longstanding friendship" } }]);
    const response = await handleGameRequest({ message: "How did I recognize the unsigned note?", messages: [], state: { location: "study", discoveredEvidence: [], visitedLocations: ["study"], questionedSuspects: [], storyDetails: [], messages: [] } }, models);
    expect(response.status).toBe(200);
    const body = response.body as { messages: { role: string; content: string }[]; state: { storyDetails: unknown[] } };
    expect(body.messages.filter(({ role }) => role === "assistant")).toHaveLength(1);
    expect(body.state.storyDetails).toHaveLength(1);
  });

  it("lets the conversation route answer ordinary chat without requesting private background facts", async () => {
    const { models } = makeModels("conversation");
    const result = await createGameGraphForTest(models).invoke({ ...initialState, currentAction: "The storm is loud." });
    expect(result.toolResults).toEqual([]);
    expect(result.rounds).toBe(0);
  });

  it("blocks a tool call that does not belong to the selected route", async () => {
    const { models } = makeModels("search", [{ id: "wrong-route-1", name: "get_suspect_information", args: { suspectId: "mercer", topic: "whereabouts" } }]);
    const result = await createGameGraphForTest(models).invoke(initialState);
    expect(result.toolResults.join(" ")).toContain("not available on the search route");
    expect(result.questionedSuspects).toEqual([]);
  });

  it("stops a model that keeps requesting tools after three rounds", async () => {
    const { models, boundRoutes } = makeModels("search", [{ id: "repeat-search", name: "search_location", args: { locationId: "study" } }], true);
    const result = await createGameGraphForTest(models).invoke(initialState);
    expect(boundRoutes.some((names) => names.includes("search_location") && names.includes("move_to_location"))).toBe(true);
    expect(result.rounds).toBe(3);
    expect(result.toolResults).toHaveLength(3);
    expect(result.messages.filter((message) => message instanceof AIMessage && !message.tool_calls?.length)).toHaveLength(1);
  });
});
