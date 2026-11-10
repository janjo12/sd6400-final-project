import { describe, expect, it } from "vitest";
import { GET } from "@/app/api/game/scene/route";
import { signInvestigationState } from "@/lib/game/state-integrity";

describe("GET /api/game/scene", () => {
  it("returns the current public scene and nearby occupants without caching", async () => {
    const response = await GET(new Request("http://localhost/api/game/scene?location=study"));
    const scene = await response.json();
    expect(response.status).toBe(200);
    expect(response.headers.get("Cache-Control")).toContain("no-store");
    expect(scene).toMatchObject({ id: "study", name: "The Study", nearby: [{ name: "Dr. Mercer", role: "Family physician" }] });
    expect(new Date(scene.updatedAt).toISOString()).toBe(scene.updatedAt);
  });

  it("rejects unknown locations", async () => {
    const response = await GET(new Request("http://localhost/api/game/scene?location=attic"));
    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({ error: "Unknown location." });
  });

  it("uses signed suspect positions and returns multiple occupants in the current room", async () => {
    const stateToken = signInvestigationState({ discoveredEvidence: [], questionedSuspects: [], suspectLocations: { eleanor: "study", mercer: "study", thomas: "kitchen" } });
    const response = await GET(new Request(`http://localhost/api/game/scene?location=study&stateToken=${encodeURIComponent(stateToken)}`));
    await expect(response.json()).resolves.toMatchObject({ nearby: [{ name: "Eleanor Blackwood", role: "Victim's daughter" }, { name: "Dr. Mercer", role: "Family physician" }] });
  });
});
