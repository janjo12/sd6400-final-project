import type { AiCompletion } from "./types";
import { invokeLLM } from "@/app/ai";
export type MurderGameAi = { invokeLLM: AiCompletion };

// Replace this body with an import of invokeLLM from app/ai.js after that
// protected file exports the function. No other module needs to know Ollama.
export async function getMurderGameAi(): Promise<MurderGameAi> {
  return { invokeLLM: invokeLLM as AiCompletion };
}
