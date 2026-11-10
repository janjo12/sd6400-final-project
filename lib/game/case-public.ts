import type { CaseRecord } from "./types";

export const CASE_FILE: CaseRecord = {
  title: "Death at Blackwood Manor",
  location: "Blackwood Manor, North Yorkshire",
  timeOfDeath: "10:30 PM–11:00 PM",
  victim: "Arthur Blackwood, wealthy estate owner",
  objective: "Search the manor, question its occupants, and identify Arthur's killer.",
};

export const PLAYER_CHARACTER = {
  name: "Detective Inspector Rowan Vale",
  role: "Detective Inspector and longtime friend of Arthur Blackwood",
  reasonForVisit: "Arthur sent Rowan an urgent, unsigned note asking for a private meeting at Blackwood Manor that evening.",
  personalStake: "The note warned that someone in the household was in danger, but gave no name or details.",
  arrival: "Rowan arrived shortly before 10:30 PM. Arthur was found dead in his study soon after.",
};

export const PUBLIC_LOCATIONS = [
  { id: "study", name: "The Study", summary: "The murder scene. Arthur lies beside his desk beneath a broken window.", people: ["mercer"] },
  { id: "library", name: "The Library", summary: "Tall shelves, dying embers, and a chair angled toward the study door.", people: ["eleanor"] },
  { id: "kitchen", name: "The Kitchen", summary: "The staff have gone. A bitter scent hangs near the preparation table.", people: ["thomas"] },
  { id: "garden", name: "The Garden", summary: "Rain darkens the paths and the greenhouse door stands ajar.", people: [] },
];

export const PUBLIC_SUSPECTS = [
  { id: "eleanor", name: "Eleanor Blackwood", role: "Victim's daughter" },
  { id: "mercer", name: "Dr. Mercer", role: "Family physician" },
  { id: "thomas", name: "Thomas Reed", role: "Groundskeeper" },
];

export const INITIAL_SUSPECT_LOCATIONS: Record<string, string> = Object.fromEntries(
  PUBLIC_LOCATIONS.flatMap(({ id: locationId, people }) => people.map((suspectId) => [suspectId, locationId])),
);

export const EVIDENCE_COUNT = 6;
export type NotebookEvidence = { id: string; name: string; description: string };
