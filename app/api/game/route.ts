import { getMurderGameAi } from "@/lib/game/ai-contract";
import { runGameTurn } from "@/lib/game/orchestrator";
import { parseChatRequest } from "@/lib/game/validation";

export async function POST(request: Request) {
  try {
    const input = parseChatRequest(await request.json());
    const ai = await getMurderGameAi();
    return Response.json(await runGameTurn(input, ai.invokeLLM));
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unexpected server error.";
    return Response.json({ error: message }, { status: message.startsWith("AI_NOT_CONNECTED") ? 503 : 400 });
  }
}
