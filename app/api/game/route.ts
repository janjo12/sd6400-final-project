import { getMurderGameAi } from "@/lib/game/ai-contract";
import { runGameTurn } from "@/lib/game/orchestrator";
import { parseChatRequest } from "@/lib/game/validation";

export async function POST(request: Request) {
  let input;
  try {
    input = parseChatRequest(await request.json());
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "Invalid request." }, { status: 400 });
  }
  try {
    const ai = await getMurderGameAi();
    return Response.json(await runGameTurn(input, ai.invokeLLM));
  } catch (error) {
    console.error("Ollama game turn failed:", error);
    return Response.json({ error: "The narrator cannot reach Ollama. Check that Tailscale is connected and try again." }, { status: 502 });
  }
}
