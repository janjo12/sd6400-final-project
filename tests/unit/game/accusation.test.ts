import { describe, expect, it } from "vitest";
import { resolveAccusation } from "@/lib/game/accusation";
describe("resolveAccusation", () => {
  it("keeps the solution in application code", () => { expect(resolveAccusation("mercer").correct).toBe(true); expect(resolveAccusation("eleanor").correct).toBe(false); });
  it("rejects unknown suspects", () => expect(() => resolveAccusation("unknown")).toThrow("valid suspect"));
});
