// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { TextDecoder } from "node:util";
import { expect, test } from "vitest";

test("application sources and text examples are valid UTF-8", () => {
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const invalid: string[] = [];
  for (const directory of ["app", "lib", "public/examples"]) {
    for (const entry of readdirSync(directory, { recursive: true, withFileTypes: true })) {
      if (!entry.isFile() || !/\.(?:ts|tsx|js|jsx|css|json|txt)$/.test(entry.name)) continue;
      const path = join(entry.parentPath, entry.name);
      try {
        decoder.decode(readFileSync(path));
      } catch {
        invalid.push(path);
      }
    }
  }
  expect(invalid, "Save these files as UTF-8 so Next.js can compile them.").toEqual([]);
});
