import { Ollama } from "ollama";

export const OLLAMA_HOST = "http://golem:11434";
export const OLLAMA_MODEL = "qwen3.8:27b-nvfp4";
const ollama = new Ollama({ host: OLLAMA_HOST });

export function toOllamaMessage(message) {
  const result = { role: message.role, content: message.content };
  if (message.toolName) result.tool_name = message.toolName;
  if (message.toolCalls) result.tool_calls = message.toolCalls.map((call) => ({ function: { name: call.function.name, arguments: call.function.arguments } }));
  return result;
}

export function createInvokeLLM(client) {
  return async function invoke(messages, tools) {
    const request = { model: OLLAMA_MODEL, messages: messages.map(toOllamaMessage), tools, stream: false };
    let response;
    try {
      response = await client.chat(request);
    } catch (error) {
      const message = error instanceof Error ? error.message : "";
      if (!/fetch failed|ECONNRESET|ETIMEDOUT|EAI_AGAIN/i.test(message)) throw error;
      response = await client.chat(request);
    }
    return {
      role: "assistant",
      content: response.message.content ?? "",
      toolCalls: response.message.tool_calls?.map((call) => ({ function: { name: call.function.name, arguments: call.function.arguments ?? {} } })),
    };
  };
}

export const invokeLLM = createInvokeLLM(ollama);
