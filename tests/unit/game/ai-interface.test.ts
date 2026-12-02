import { AIMessage, ToolMessage, type BaseMessage } from "@langchain/core/messages";
import { describe, expect, it, vi } from "vitest";
import { cleanNarration, createGameGraphForTest, getModelConfiguration, handleGameRequest, type GameModels, type GameRoute } from "@/lib/game/ai/ai-interface";
import { createRouteDecisionGraph } from "@/lib/game/ai/ai-decision";

function makeModels(route: GameRoute, toolCalls: { id: string; name: string; args: Record<string, unknown> }[] = [], repeatToolCall = false) {
  const router = { invoke: vi.fn(async () => new AIMessage({ content: "", tool_calls: [{ id: "route-1", name: route, args: {}, type: "tool_call" }] })) };
  const narrator = { invoke: vi.fn(async (messages: BaseMessage[]) => { void messages; return new AIMessage("Narration based on the authoritative result."); }) };
  const boundRoutes: string[][] = [];
  let boundModelInvocations = 0;
  const bindTools = vi.fn((tools: Parameters<GameModels["bindTools"]>[0]) => {
    boundRoutes.push(tools.map(({ name }) => name));
    let called = false;
    return { invoke: vi.fn(async () => {
      boundModelInvocations += 1;
      if (called && !repeatToolCall) return new AIMessage({ content: "", tool_calls: [] });
      called = true;
      return new AIMessage({ content: "", tool_calls: toolCalls.map((call) => ({ ...call, type: "tool_call" as const })) });
    }) };
  });
  return { models: { router, narrator, bindTools }, boundRoutes, getBoundModelInvocations: () => boundModelInvocations };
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
  it.each(["search", "interview", "examine", "deduction", "move", "investigate", "conversation"] as const)("routes the %s decision tool to its matching branch", async (route) => {
    const graph = createRouteDecisionGraph(async () => new AIMessage({ content: "", tool_calls: [{ id: "route-1", name: route, args: {}, type: "tool_call" }] }));
    await expect(graph.invoke({ currentAction: "Choose the next action" })).resolves.toMatchObject({ route });
  });

  it("uses the currently configured Golem model instead of the retired default", () => {
    expect(getModelConfiguration()).toEqual({
      baseUrl: process.env.GOLEM_BASE_URL ?? "http://golem:4000/v1",
      model: process.env.GOLEM_MODEL ?? "Qwen3.8-Flash-Next",
    });
    expect(getModelConfiguration().model).not.toBe("Qwen3.8-27B");
  });

  it("retries route selection when the model omits the required decision tool", async () => {
    const routeCall = new AIMessage({ content: "", tool_calls: [{ id: "route-1", name: "search", args: {}, type: "tool_call" }] });
    const invoke = vi.fn().mockResolvedValueOnce(new AIMessage("I will search the current room.")).mockResolvedValueOnce(routeCall);
    const graph = createRouteDecisionGraph(invoke);

    await expect(graph.invoke({ currentAction: "Search the study" })).resolves.toMatchObject({ route: "search" });
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(invoke.mock.calls[1][0].at(-1)?.content).toContain("did not select exactly one valid route tool");
  });

  it("retries ambiguous route decisions that contain more than one branch tool", async () => {
    const invoke = vi.fn()
      .mockResolvedValueOnce(new AIMessage({ content: "", tool_calls: [
        { id: "search-1", name: "search", args: {}, type: "tool_call" },
        { id: "interview-1", name: "interview", args: {}, type: "tool_call" },
      ] }))
      .mockResolvedValueOnce(new AIMessage({ content: "", tool_calls: [{ id: "deduction-1", name: "deduction", args: {}, type: "tool_call" }] }));
    const graph = createRouteDecisionGraph(invoke);
    await expect(graph.invoke({ currentAction: "Test a deduction" })).resolves.toMatchObject({ route: "deduction" });
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it("returns a clear routing error after both decision tool attempts are omitted", async () => {
    const invoke = vi.fn().mockResolvedValue(new AIMessage("No tool call."));
    const graph = createRouteDecisionGraph(invoke);

    await expect(graph.invoke({ currentAction: "Search the study" })).rejects.toThrow("Routing failed: the model did not return exactly one valid route tool call after retry.");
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
    expect(result.messages.at(-1)?.content).toContain("Narration based on the authoritative result.");
    expect(result.messages.at(-1)?.content).toContain("Searching The Study revealed");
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
    expect(result.messages.at(-1)?.content).toContain("Eleanor Blackwood said: “Eleanor says she read in the library and heard glass break at 10:45 PM.”");
  });

  it("stops autonomous investigation after one completed action", async () => {
    const { models, boundRoutes } = makeModels("investigate", [
      { id: "auto-move", name: "move_to_location", args: { locationId: "garden" } },
      { id: "auto-search", name: "search_location", args: { locationId: "garden" } },
    ]);
    const result = await createGameGraphForTest(models).invoke({ ...initialState, currentAction: "Investigate autonomously and take useful next steps" });
    const autonomousTools = boundRoutes.find((names) => names.includes("make_skill_check") && names.includes("move_to_location") && names.includes("get_suspect_information"));
    expect(autonomousTools).toContain("move_to_location");
    expect(autonomousTools).toContain("get_suspect_information");
    expect(result.location).toBe("garden");
    expect(result.discoveredEvidence).toEqual([]);
    expect(result.decisionTrail).toEqual(["move_to_location"]);
    expect(result.messages.at(-1)?.content).toContain("You moved to The Garden.");
  });

  it("caps oversized tool batches without leaving unmatched tool-call IDs in graph state", async () => {
    const toolCalls = Array.from({ length: 11 }, (_, index) => ({
      id: `search-${index + 1}`,
      name: "search_location",
      args: { locationId: "study" },
    }));
    const { models } = makeModels("search", toolCalls);
    const result = await createGameGraphForTest(models).invoke(initialState);
    const assistantToolCall = result.messages.find((message): message is AIMessage => message instanceof AIMessage && Boolean(message.tool_calls?.length));
    const executedToolIds = result.messages.filter((message): message is ToolMessage => message instanceof ToolMessage).map(({ tool_call_id }) => tool_call_id);

    expect(assistantToolCall?.tool_calls).toHaveLength(10);
    expect(executedToolIds).toHaveLength(10);
    expect(new Set(executedToolIds)).toEqual(new Set(assistantToolCall?.tool_calls?.map(({ id }) => id)));
  });

  it("falls back to a deterministic lead when the model stops despite unresolved leads", async () => {
    const { models, getBoundModelInvocations } = makeModels("investigate");
    const result = await createGameGraphForTest(models).invoke({ ...initialState, currentAction: "Investigate the case autonomously" });
    expect(getBoundModelInvocations()).toBe(2);
    expect(result.decisionTrail).toEqual(["search_location"]);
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
    expect(boundRoutes.some((names) => names.includes("get_player_background") && names.includes("expand_story"))).toBe(true);
    expect(result.toolResults.join(" ")).toContain("urgent, unsigned note");
    expect(result.toolResults.join(" ")).toContain("Detective Inspector Rowan Vale");
  });

  it("counts Investigate for Me as a hint", async () => {
    const { models, boundRoutes } = makeModels("investigate", [{ id: "search-1", name: "search_location", args: { locationId: "study" } }]);
    const result = await createGameGraphForTest(models).invoke({ ...initialState, currentAction: "Investigate the case autonomously", hintsUsed: 2 });
    expect(boundRoutes.some((names) => names.includes("search_location"))).toBe(true);
    expect(result.hintsUsed).toBe(3);
    expect(result.decisionTrail).toEqual(["search_location"]);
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
