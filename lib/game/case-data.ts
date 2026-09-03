import type { CaseRecord } from "./types";
export const CASE_FILE: CaseRecord = { title: "Death at Blackwood Manor", location: "Blackwood Manor, North Yorkshire", timeOfDeath: "10:30 PM–11:00 PM", victim: "Arthur Blackwood, wealthy estate owner", objective: "Search the manor, question its occupants, and identify Arthur's killer." };
export const LOCATIONS = [
  { id: "study", name: "The Study", summary: "The murder scene. Arthur lies beside his desk beneath a broken window.", people: ["mercer"], evidence: ["broken_window", "torn_letter"] },
  { id: "library", name: "The Library", summary: "Tall shelves, dying embers, and a chair angled toward the study door.", people: ["eleanor"], evidence: ["muddy_footprint"] },
  { id: "kitchen", name: "The Kitchen", summary: "The staff have gone. A bitter scent hangs near the preparation table.", people: ["thomas"], evidence: ["missing_key"] },
  { id: "garden", name: "The Garden", summary: "Rain darkens the paths and the greenhouse door stands ajar.", people: [], evidence: ["medicine_bottle", "blue_thread"] },
];
export const SUSPECTS = [
  { id: "eleanor", name: "Eleanor Blackwood", role: "Victim's daughter", motive: "Recently removed from Arthur's will", statements: { whereabouts: "Eleanor says she read in the library and heard glass break at 10:45 PM.", victim: "She admits they argued over the will but says she wanted reconciliation.", evidence: "She recognizes the torn letter as the new will removing her inheritance." } },
  { id: "mercer", name: "Dr. Mercer", role: "Family physician", motive: "Arthur discovered falsified patient records", statements: { whereabouts: "Mercer claims he remained in the library, but Eleanor never saw him there.", victim: "He calls Arthur paranoid and denies any professional dispute.", evidence: "He says the digitalis bottle was stolen from his medical bag." } },
  { id: "thomas", name: "Thomas Reed", role: "Groundskeeper", motive: "Arthur planned to dismiss him", statements: { whereabouts: "Thomas says he secured the garden at 10:35 PM, then went directly to the kitchen.", victim: "He resented the dismissal but says Arthur had every right to make it.", evidence: "He identifies the blue thread as fabric from Mercer's evening coat." } },
];
export const EVIDENCE = [
  { id: "broken_window", name: "Broken Window", location: "study", description: "Glass lies inside the study, proving the window was broken from outdoors after the murder scene was staged.", significance: "The apparent intruder did not enter through this window." },
  { id: "torn_letter", name: "Torn Will", location: "study", description: "A torn draft removes Eleanor from Arthur's will.", significance: "It gives Eleanor a motive, but the ink was dry days before the murder." },
  { id: "muddy_footprint", name: "Muddy Footprint", location: "library", description: "A narrow medical shoe print leads from the study hall toward the garden door.", significance: "Its tread matches Dr. Mercer's shoes." },
  { id: "missing_key", name: "Missing Cabinet Key", location: "kitchen", description: "The medicine-cabinet key was returned to the wrong hook shortly before dinner.", significance: "Only Arthur and Dr. Mercer routinely used that cabinet." },
  { id: "medicine_bottle", name: "Digitalis Bottle", location: "garden", description: "An empty digitalis bottle is hidden beneath the greenhouse bench.", significance: "The prescribed bottle belongs to Dr. Mercer; a fatal dose was added to Arthur's brandy." },
  { id: "blue_thread", name: "Blue Wool Thread", location: "garden", description: "A blue wool thread is caught on the greenhouse latch.", significance: "It matches the fresh tear in Dr. Mercer's evening coat." },
];
export const MURDERER_ID = "mercer";
