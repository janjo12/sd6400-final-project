import { describe, expect, it } from "vitest";
import { resolveAccusation } from "@/lib/game/accusation";
describe("resolveAccusation", () => {
  it("keeps the solution in application code and reports hints on a win", () => {
    expect(resolveAccusation("mercer", 3)).toMatchObject({ correct: true, hintsUsed: 3, message: expect.stringContaining("You won with 3 hints") });
    expect(resolveAccusation("mercer", 1).message).toContain("You won with 1 hint");
    expect(resolveAccusation("eleanor", 3).correct).toBe(false);
  });
  it("rejects unknown suspects", () => expect(() => resolveAccusation("unknown")).toThrow("valid suspect"));
});
