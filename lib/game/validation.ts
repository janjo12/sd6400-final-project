import { INITIAL_SUSPECT_LOCATIONS, PUBLIC_LOCATIONS, PUBLIC_SUSPECTS } from "./case-public";
import { EVIDENCE, LOCATIONS, SUSPECTS } from "./case-data";
import { verifyInvestigationState } from "./state-integrity";
import type { ChatRequest, GameMessage, GameState } from "./types";
const roles = new Set(["user", "assistant", "tool"]);

export function parseChatRequest(value: unknown): ChatRequest {
  if (!value || typeof value !== "object") throw new Error("Request body must be an object.");
  const body = value as Record<string, unknown>;
  if (typeof body.message !== "string" || !body.message.trim()) throw new Error("Message is required.");
  if (body.message.trim().length > 500) throw new Error("Message must be 500 characters or fewer.");
  if (!Array.isArray(body.messages)) throw new Error("Messages must be an array.");
  const messages = body.messages.map((entry): GameMessage => {
    if (!entry || typeof entry !== "object") throw new Error("Every message must be an object.");
    const message = entry as Record<string, unknown>;
    if (typeof message.role !== "string" || !roles.has(message.role)) throw new Error("Invalid message role.");
    if (typeof message.content !== "string" || message.content.length > 4000) throw new Error("Invalid message content.");
    const parsed: GameMessage = { role: message.role as GameMessage["role"], content: message.content };
    if (typeof message.toolName === "string") parsed.toolName = message.toolName;
    if (Array.isArray(message.toolCalls)) {
      parsed.toolCalls = message.toolCalls.map((call) => {
        if (!call || typeof call !== "object" || !("function" in call) || !call.function || typeof call.function !== "object") throw new Error("Invalid tool call.");
        const fn = call.function as Record<string, unknown>;
        if (typeof fn.name !== "string" || !fn.arguments || typeof fn.arguments !== "object" || Array.isArray(fn.arguments)) throw new Error("Invalid tool call.");
        return { function: { name: fn.name, arguments: fn.arguments as Record<string, unknown> } };
      });
    }
    return parsed;
  });
  if (!body.state || typeof body.state !== "object") throw new Error("Game state is required.");
  const state = body.state as Record<string, unknown>;
  if (typeof state.location !== "string" || !PUBLIC_LOCATIONS.some(({ id }) => id === state.location)) throw new Error("Invalid current location.");
  const stringArray = (key: string) => {
    const value = state[key];
    if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) throw new Error(`Invalid ${key}.`);
    return [...new Set(value)];
  };
  stringArray("discoveredEvidence"); // Validate submitted state shape; only signed state is trusted.
  const signedState = verifyInvestigationState(state.stateToken);
  const validEvidenceIds = new Set(EVIDENCE.map(({ id }) => id));
  const validSuspectIds = new Set(SUSPECTS.map(({ id }) => id));
  const discoveredEvidence = (signedState?.discoveredEvidence ?? []).filter((id) => validEvidenceIds.has(id));
  const visitedLocations = stringArray("visitedLocations").filter((id) => LOCATIONS.some((location) => location.id === id));
  if (!visitedLocations.includes(state.location)) visitedLocations.push(state.location);
  const questionedSuspects = (signedState?.questionedSuspects ?? []).filter((id) => validSuspectIds.has(id));
  const storyDetails = (signedState?.storyDetails ?? []).slice(0, 50);
  const suspectLocations = { ...INITIAL_SUSPECT_LOCATIONS, ...Object.fromEntries(Object.entries(signedState?.suspectLocations ?? {}).filter(([id, location]) => PUBLIC_SUSPECTS.some((suspect) => suspect.id === id) && PUBLIC_LOCATIONS.some((room) => room.id === location))) };
  const gameState: GameState = { location: state.location, discoveredEvidence, visitedLocations, questionedSuspects, storyDetails, hintsUsed: signedState?.hintsUsed ?? 0, suspectLocations, messages, ...(typeof state.stateToken === "string" ? { stateToken: state.stateToken } : {}), ...(signedState?.threadId ? { threadId: signedState.threadId } : {}) };
  const resume = body.resume;
  if (resume !== undefined && (!resume || typeof resume !== "object" || typeof (resume as Record<string, unknown>).choiceId !== "string" || (resume as Record<string, unknown>).threadId !== gameState.threadId)) throw new Error("Invalid or unauthorized investigation resume request.");
  return { message: body.message.trim(), messages, state: gameState, ...(resume ? { resume: resume as { threadId: string; choiceId: string } } : {}) };
}
