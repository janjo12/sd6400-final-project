import { PUBLIC_LOCATIONS, PUBLIC_SUSPECTS } from "@/lib/game/case-public";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  const locationId = new URL(request.url).searchParams.get("location");
  const location = PUBLIC_LOCATIONS.find(({ id }) => id === locationId);
  if (!location) return Response.json({ error: "Unknown location." }, { status: 400 });
  return Response.json({
    ...location,
    nearby: location.people.map((id) => {
      const { name, role } = PUBLIC_SUSPECTS.find((suspect) => suspect.id === id)!;
      return { name, role };
    }),
    updatedAt: new Date().toISOString(),
  }, { headers: { "Cache-Control": "no-store, max-age=0" } });
}
