import { describe, expect, it, vi } from "vitest";
import { runGameTurn } from "./orchestrator";
import type { AiCompletion } from "./types";
const state = { location: "study", discoveredEvidence: [], visitedLocations: ["study"], questionedSuspects: [], messages: [] };
describe("runGameTurn", () => {
  it("returns tool facts to the LLM and updates the notebook", async () => {
    const complete = vi.fn<AiCompletion>().mockResolvedValueOnce({ role: "assistant", content: "", toolCalls: [{ function: { name: "search_location", arguments: { locationId: "study" } } }] }).mockResolvedValueOnce({ role: "assistant", content: "You find glass and a torn will." });
    const result = await runGameTurn({ message: "Search the study.", messages: [{ role: "assistant", content: "Begin." }], state }, complete);
    expect(result.state.discoveredEvidence).toEqual(["broken_window", "torn_letter"]);
    expect(complete.mock.calls[0][1]).toHaveLength(4);
    expect(complete.mock.calls[1][0]).toEqual(expect.arrayContaining([expect.objectContaining({ role: "tool", toolName: "search_location", content: expect.stringContaining("broken_window") })]));
  });
  it("refuses tool access to undiscovered evidence", async () => {
    const complete = vi.fn<AiCompletion>().mockResolvedValueOnce({ role: "assistant", content: "", toolCalls: [{ function: { name: "get_evidence", arguments: { evidenceId: "medicine_bottle" } } }] }).mockResolvedValueOnce({ role: "assistant", content: "That clue is not available." });
    await runGameTurn({ message: "Examine a hidden clue.", messages: [], state }, complete);
    expect(complete.mock.calls[1][0]).toEqual(expect.arrayContaining([expect.objectContaining({ role: "tool", content: expect.stringContaining("not been discovered") })]));
  });
});
