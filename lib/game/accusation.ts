import { MURDERER_ID, SUSPECTS } from "./case-data";

export function resolveAccusation(suspectId: unknown, hintsUsed = 0) {
  if (typeof suspectId !== "string" || !SUSPECTS.some(({ id }) => id === suspectId)) throw new Error("Choose a valid suspect.");
  const correct = suspectId === MURDERER_ID;
  return { correct, title: correct ? "Case Solved" : "The Killer Escapes", message: correct ? `You won with ${hintsUsed} ${hintsUsed === 1 ? "hint" : "hints"}. Dr. Mercer murdered Arthur with digitalis and staged the broken window. The evidence closes around him.` : "Your accusation misses the truth. By dawn, Dr. Mercer has vanished from Blackwood Manor.", hintsUsed };
}
