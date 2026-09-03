import { resolveAccusation } from "@/lib/game/accusation";

export async function POST(request: Request) {
  try { const body = await request.json(); return Response.json(resolveAccusation(body?.suspectId)); }
  catch (error) { return Response.json({ error: error instanceof Error ? error.message : "Invalid accusation." }, { status: 400 }); }
}
