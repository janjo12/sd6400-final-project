import { expect, test } from "@playwright/test";

test("Next.js compiles the mystery API and rejects malformed text", async ({ request }) => {
  const response = await request.post("/api/mystery", {
    headers: { "Content-Type": "text/plain" },
    data: Buffer.from([0x41, 0x92, 0x42]),
  });
  expect(response.status()).toBe(400);
  expect(response.headers()["content-type"]).toContain("application/json");
  expect(await response.json()).toEqual({ error: "Upload a valid UTF-8 text file." });

  const example = await request.get("/examples/missing-meridian.txt");
  expect(example.status()).toBe(200);
  expect(await example.text()).toContain("# The Missing Meridian");
});
