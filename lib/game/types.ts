export type Role = "system" | "user" | "assistant" | "tool";
export type ToolCall = { function: { name: string; arguments: Record<string, unknown> } };
export type GameMessage = { role: Role; content: string; toolName?: string; toolCalls?: ToolCall[] };
export type GameState = { location: string; discoveredEvidence: string[]; visitedLocations: string[]; questionedSuspects: string[]; messages: GameMessage[] };
export type ChatRequest = { message: string; messages: GameMessage[]; state: GameState };
export type CaseRecord = { title: string; location: string; timeOfDeath: string; victim: string; objective: string };
export type AiMessage = GameMessage;
export type AiCompletion = (messages: AiMessage[], tools: ToolSchema[]) => Promise<AiMessage>;
export type ToolSchema = { type: "function"; function: { name: string; description: string; parameters: { type: "object"; properties: Record<string, unknown>; required: string[] } } };
