export type Role = "system" | "user" | "assistant" | "tool";
export type ToolCall = { function: { name: string; arguments: Record<string, unknown> } };
export type GameMessage = { role: Role; content: string; toolName?: string; toolCalls?: ToolCall[] };
export type StoryDetail = { id: string; subject: string; detail: string; source: string };
export type GameState = { location: string; discoveredEvidence: string[]; visitedLocations: string[]; questionedSuspects: string[]; storyDetails: StoryDetail[]; hintsUsed: number; suspectLocations: Record<string, string>; messages: GameMessage[]; stateToken?: string; threadId?: string };
export type ChatRequest = { message: string; messages: GameMessage[]; state: GameState; resume?: { threadId: string; choiceId: string } };
export type CaseRecord = { title: string; location: string; timeOfDeath: string; victim: string; objective: string };
