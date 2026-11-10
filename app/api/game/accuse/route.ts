import { resolveAccusation } from "@/lib/game/accusation";
import { verifyInvestigationState } from "@/lib/game/state-integrity";

export async function POST(request: Request) {
  try {
    const body = await request.json();
    const trustedState = verifyInvestigationState(body?.stateToken);
    return Response.json(resolveAccusation(body?.suspectId, trustedState?.hintsUsed ?? 0));
  }
  catch (error) { return Response.json({ error: error instanceof Error ? error.message : "Invalid accusation." }, { status: 400 }); }
}
