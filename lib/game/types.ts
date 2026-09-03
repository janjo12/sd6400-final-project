export type Role = "system" | "user" | "assistant" | "tool";
export type GameMessage = { role: Role; content: string; toolName?: string };
export type GameState = { location: string; discoveredEvidence: string[]; visitedLocations: string[]; questionedSuspects: string[]; messages: GameMessage[] };
export type ChatRequest = { message: string; messages: GameMessage[]; state: GameState };
export type CaseRecord = { title: string; location: string; timeOfDeath: string; victim: string; objective: string };
export type ToolCall = { function: { name: string; arguments: Record<string, unknown> } };
export type AiMessage = GameMessage & { toolCalls?: ToolCall[] };
export type AiCompletion = (messages: AiMessage[], tools: ToolSchema[]) => Promise<AiMessage>;
export type ToolSchema = { type: "function"; function: { name: string; description: string; parameters: { type: "object"; properties: Record<string, unknown>; required: string[] } } };
