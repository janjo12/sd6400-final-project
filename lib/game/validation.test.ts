import { describe, expect, it } from "vitest";
import { parseChatRequest } from "./validation";
const state = { location: "study", discoveredEvidence: [], visitedLocations: ["study"], questionedSuspects: [], messages: [] };
describe("parseChatRequest", () => {
  it("normalizes a valid request", () => expect(parseChatRequest({ message: "  search study  ", messages: [], state }).message).toBe("search study"));
  it("rejects invalid input", () => {
    expect(() => parseChatRequest({ message: " ", messages: [], state })).toThrow("Message is required");
    expect(() => parseChatRequest({ message: "hello", messages: [], state: { ...state, location: "moon" } })).toThrow("location");
  });
  it("preserves assistant tool calls and tool result metadata", () => {
    const messages = [
      { role: "assistant", content: "", toolCalls: [{ function: { name: "search_location", arguments: { locationId: "study" } } }] },
      { role: "tool", content: "{\"evidence\":[]}", toolName: "search_location" },
    ];
    expect(parseChatRequest({ message: "continue", messages, state: { ...state, messages } }).messages).toEqual(messages);
  });
});
