import { AIMessage, type BaseMessage } from "@langchain/core/messages";
import { describe, expect, it, vi } from "vitest";
import { cleanNarration, createGameGraphForTest, handleGameRequest, type GameModels, type GameRoute } from "@/lib/game/ai-interface";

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
    expect(boundRoutes).toContainEqual(["search_location", "move_to_location"]);
    expect(result.discoveredEvidence).toEqual(["broken_window", "torn_letter"]);
    expect(result.messages.at(-1)).toMatchObject({ content: "Narration based on the authoritative result." });
  });

  it("binds only the interview tool on an interview route", async () => {
    const { models, boundRoutes } = makeModels("interview", [{ id: "interview-1", name: "get_suspect_information", args: { suspectId: "mercer", topic: "whereabouts" } }]);
    const result = await createGameGraphForTest(models).invoke({ ...initialState, currentAction: "Ask Mercer about his alibi" });
    expect(boundRoutes).toContainEqual(["get_suspect_information"]);
    expect(result.questionedSuspects).toEqual(["mercer"]);
  });

  it("rejects an examination until a clue has been discovered", async () => {
    const { models, boundRoutes } = makeModels("examine", [{ id: "examine-1", name: "examine_evidence", args: { evidenceId: "medicine_bottle" } }]);
    const result = await createGameGraphForTest(models).invoke({ ...initialState, currentAction: "Examine the digitalis bottle" });
    expect(boundRoutes).toContainEqual(["examine_evidence"]);
    expect(result.toolResults.join(" ")).toContain("not been discovered");
    expect(result.discoveredEvidence).toEqual([]);
  });

  it("routes a deduction to the skill-check capability", async () => {
    const { models, boundRoutes } = makeModels("deduction", [{ id: "check-1", name: "make_skill_check", args: { difficulty: 14 } }]);
    const result = await createGameGraphForTest(models).invoke({ ...initialState, currentAction: "Attempt a deduction" });
    expect(boundRoutes).toContainEqual([
      "make_skill_check", "examine_evidence", "search_location",
    ]);
    expect(result.toolResults.join(" ")).toMatch(/roll|difficulty|success/i);
  });

  it("uses the canonical player-background tool for questions about the invitation", async () => {
    const { models, boundRoutes } = makeModels("conversation", [{ id: "background-1", name: "get_player_background", args: {} }]);
    const result = await createGameGraphForTest(models).invoke({ ...initialState, currentAction: "Why did Arthur invite me?" });
    expect(boundRoutes).toContainEqual(["get_player_background"]);
    expect(result.toolResults.join(" ")).toContain("urgent, unsigned note");
    expect(result.toolResults.join(" ")).toContain("Detective Inspector Rowan Vale");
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
    expect(boundRoutes).toContainEqual(["search_location", "move_to_location"]);
    expect(result.rounds).toBe(3);
    expect(result.toolResults).toHaveLength(3);
    expect(result.messages.at(-1)).toMatchObject({ content: expect.stringContaining("enough details") });
  });
});
