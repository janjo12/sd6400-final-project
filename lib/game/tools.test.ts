import { describe, expect, it } from "vitest";
import { getEvidence, getSuspectInformation, makeSkillCheck, murderMysteryTools, searchLocation } from "./tools";
describe("murder mystery tools", () => {
  it("exposes the four assignment tools", () => expect(murderMysteryTools.map((tool) => tool.function.name)).toEqual(["search_location", "get_suspect_information", "get_evidence", "make_skill_check"]));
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
