import { handleGameRequest } from "@/lib/game/ai/ai-interface";

export async function POST(request: Request) {
  let value: unknown;
  try {
    value = await request.json();
  } catch (error) {
    return Response.json({ error: error instanceof Error ? error.message : "Invalid JSON request." }, { status: 400 });
  }
  const result = await handleGameRequest(value);
  return Response.json(result.body, { status: result.status });
}
