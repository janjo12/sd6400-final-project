import { CASE_FILE, EVIDENCE, LOCATIONS, SUSPECTS } from "./case-data";
import { murderMysteryTools, toolHandlers } from "./tools";
import type { AiCompletion, AiMessage, ChatRequest } from "./types";

const systemPrompt = `You are the narrator for ${CASE_FILE.title}. Keep replies under 100 words. Never invent clues, suspect knowledge, random results, or the murderer. Always call search_location for searches, get_suspect_information for questions, get_evidence for examinations, and make_skill_check for uncertain actions. Tool results are canonical. Never reveal the solution; accusation is resolved by application code. Public case: ${JSON.stringify(CASE_FILE)} Locations: ${JSON.stringify(LOCATIONS.map(({ id, name, summary, people }) => ({ id, name, summary, people })))} Suspects: ${JSON.stringify(SUSPECTS.map(({ id, name, role, motive }) => ({ id, name, role, motive })))} Evidence notebook IDs: ${JSON.stringify(EVIDENCE.map(({ id, name }) => ({ id, name })))}`;

export async function runGameTurn(request: ChatRequest, complete: AiCompletion) {
  const messages: AiMessage[] = [{ role: "system", content: systemPrompt }, ...request.messages, { role: "user", content: request.message }];
  let response = await complete(messages, murderMysteryTools);
  messages.push(response);
  const discoveredEvidence = new Set(request.state.discoveredEvidence);
  const questionedSuspects = new Set(request.state.questionedSuspects);
  for (let round = 0; response.toolCalls?.length && round < 3; round += 1) {
    for (const call of response.toolCalls) {
      const handler = toolHandlers[call.function.name];
      const result = handler ? handler(call.function.arguments) : { error: "Unknown tool requested." };
      if (call.function.name === "search_location" && result && typeof result === "object" && "evidence" in result) {
        for (const item of (result as { evidence: { id: string }[] }).evidence) discoveredEvidence.add(item.id);
      }
      if (call.function.name === "get_suspect_information" && typeof call.function.arguments.suspectId === "string") questionedSuspects.add(call.function.arguments.suspectId);
      messages.push({ role: "tool", toolName: call.function.name, content: JSON.stringify(result) });
    }
    response = await complete(messages, murderMysteryTools);
    messages.push(response);
  }
  return { reply: response.content, messages: messages.slice(1), state: { ...request.state, discoveredEvidence: [...discoveredEvidence], questionedSuspects: [...questionedSuspects] } };
}
