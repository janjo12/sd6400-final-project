export type Role = "system" | "user" | "assistant" | "tool";
export type ToolCall = { function: { name: string; arguments: Record<string, unknown> } };
export type GameMessage = { role: Role; content: string; toolName?: string; toolCalls?: ToolCall[] };
export type GameState = { location: string; discoveredEvidence: string[]; visitedLocations: string[]; questionedSuspects: string[]; messages: GameMessage[]; stateToken?: string };
export type ChatRequest = { message: string; messages: GameMessage[]; state: GameState };
export type CaseRecord = { title: string; location: string; timeOfDeath: string; victim: string; objective: string };
