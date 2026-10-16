import { describe, expect, it } from "vitest";
import { getEvidence, getSuspectInformation, makeSkillCheck, searchLocation } from "@/lib/game/tools";
describe("murder mystery tools", () => {
  it("retrieves fixed location, suspect, and evidence facts", () => {
    expect(searchLocation({ locationId: "study" }).evidence).toHaveLength(2);
    expect(getSuspectInformation({ suspectId: "mercer", topic: "whereabouts" })).toMatchObject({ truthful: false });
    expect(getEvidence({ evidenceId: "medicine_bottle" }).significance).toContain("fatal dose");
  });
  it("uses programmatic randomness and validates difficulty", () => {
    expect(makeSkillCheck({ difficulty: 12 }, () => 0.95)).toEqual({ roll: 20, difficulty: 12, success: true });
    expect(() => makeSkillCheck({ difficulty: 21 })).toThrow("2–20");
  });
});
