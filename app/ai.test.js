import { describe, expect, it, vi } from "vitest";
import { createInvokeLLM, OLLAMA_HOST, OLLAMA_MODEL } from "./ai";

describe("Ollama adapter", () => {
  it("uses the required host, model, history, tools, and non-streaming mode", async () => {
    const chat = vi.fn().mockResolvedValue({ message: { content: "", tool_calls: [{ function: { name: "search_location", arguments: { locationId: "study" } } }] } });
    const invoke = createInvokeLLM({ chat });
    const tools = [{ type: "function", function: { name: "search_location", description: "Search", parameters: { type: "object", properties: {}, required: [] } } }];
    const result = await invoke([{ role: "system", content: "Follow the facts." }, { role: "user", content: "Search." }], tools);
    expect(OLLAMA_HOST).toBe("http://golem:11434");
    expect(chat).toHaveBeenCalledWith(expect.objectContaining({ model: OLLAMA_MODEL, tools, stream: false, messages: expect.arrayContaining([expect.objectContaining({ role: "system" })]) }));
    expect(result.toolCalls[0].function).toEqual({ name: "search_location", arguments: { locationId: "study" } });
  });

  it("retries one transient transport failure", async () => {
    const chat = vi.fn().mockRejectedValueOnce(new TypeError("fetch failed")).mockResolvedValueOnce({ message: { content: "Mercer answers cautiously." } });
    const result = await createInvokeLLM({ chat })([{ role: "user", content: "Question Mercer." }], []);
    expect(chat).toHaveBeenCalledTimes(2);
    expect(result.content).toBe("Mercer answers cautiously.");
  });
});
