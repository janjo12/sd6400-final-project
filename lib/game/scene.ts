import { INITIAL_SUSPECT_LOCATIONS, PUBLIC_LOCATIONS, PUBLIC_SUSPECTS } from "./case-public";

export function buildPublicScene(locationId: string, suspectLocations: Record<string, string> = INITIAL_SUSPECT_LOCATIONS) {
  const location = PUBLIC_LOCATIONS.find(({ id }) => id === locationId);
  if (!location) return null;
  return {
    id: location.id,
    name: location.name,
    summary: location.summary,
    nearby: PUBLIC_SUSPECTS.filter(({ id }) => (suspectLocations[id] ?? INITIAL_SUSPECT_LOCATIONS[id]) === location.id).map(({ name, role }) => ({ name, role })),
    updatedAt: new Date().toISOString(),
  };
}
