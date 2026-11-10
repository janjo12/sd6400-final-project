import { PUBLIC_LOCATIONS } from "@/lib/game/case-public";
import { verifyInvestigationState } from "@/lib/game/state-integrity";
import { buildPublicScene } from "@/lib/game/scene";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const locationId = new URL(request.url).searchParams.get("location");
  if (!PUBLIC_LOCATIONS.some(({ id }) => id === locationId)) return Response.json({ error: "Unknown location." }, { status: 400 });
  const state = verifyInvestigationState(new URL(request.url).searchParams.get("stateToken"));
  return Response.json(buildPublicScene(locationId!, state?.suspectLocations), { headers: { "Cache-Control": "no-store, max-age=0" } });
}
