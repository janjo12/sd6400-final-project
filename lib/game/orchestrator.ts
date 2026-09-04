import { EVIDENCE } from "./case-data";
import { CASE_FILE, PUBLIC_LOCATIONS, PUBLIC_SUSPECTS } from "./case-public";
import { murderMysteryTools, toolHandlers } from "./tools";
import type { AiCompletion, AiMessage, ChatRequest } from "./types";

const systemPrompt = `You are the narrator for ${CASE_FILE.title}. Keep replies under 100 words. Never invent clues, suspect knowledge, random results, or the murderer. Always call search_location for searches, get_suspect_information for questions, get_evidence for examinations, and make_skill_check when the player attempts a difficult deduction. Tool results are canonical. Never reveal the solution; accusation is resolved by application code. Public case: ${JSON.stringify(CASE_FILE)} Locations: ${JSON.stringify(PUBLIC_LOCATIONS)} Suspects: ${JSON.stringify(PUBLIC_SUSPECTS)}.`;

export async function runGameTurn(request: ChatRequest, complete: AiCompletion) {
  const messages: AiMessage[] = [{ role: "system", content: systemPrompt }, ...request.messages, { role: "user", content: request.message }];
  let response = await complete(messages, murderMysteryTools);
  messages.push(response);
  const discoveredEvidence = new Set(request.state.discoveredEvidence);
  const questionedSuspects = new Set(request.state.questionedSuspects);
  for (let round = 0; response.toolCalls?.length && round < 3; round += 1) {
    for (const call of response.toolCalls) {
      const handler = toolHandlers[call.function.name];
      let result: unknown;
      if (call.function.name === "search_location" && call.function.arguments.locationId !== request.state.location) result = { error: "The player can only search their current location." };
      else if (call.function.name === "get_evidence" && !discoveredEvidence.has(String(call.function.arguments.evidenceId))) result = { error: "That evidence has not been discovered." };
      else {
        try { result = handler ? handler(call.function.arguments) : { error: "Unknown tool requested." }; }
        catch (error) { result = { error: error instanceof Error ? error.message : "Tool execution failed." }; }
      }
      if (call.function.name === "search_location" && result && typeof result === "object" && "evidence" in result) {
        for (const item of (result as { evidence: { id: string }[] }).evidence) discoveredEvidence.add(item.id);
      }
      if (call.function.name === "get_suspect_information" && typeof call.function.arguments.suspectId === "string") questionedSuspects.add(call.function.arguments.suspectId);
      messages.push({ role: "tool", toolName: call.function.name, content: JSON.stringify(result) });
    }
    response = await complete(messages, murderMysteryTools);
    messages.push(response);
  }
  const notebook = EVIDENCE.filter(({ id }) => discoveredEvidence.has(id)).map(({ id, name, description }) => ({ id, name, description }));
  return { reply: response.content, messages: messages.slice(1), notebook, state: { ...request.state, discoveredEvidence: [...discoveredEvidence], questionedSuspects: [...questionedSuspects] } };
}
