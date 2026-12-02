// @vitest-environment node
import { AIMessage } from "@langchain/core/messages";
import { expect, test, vi } from "vitest";
import { GET, PATCH, POST } from "@/app/api/mystery/route";

const { embedDocuments, embedQuery, plan, narrate, decide, generateLeads } = vi.hoisted(() => ({
  embedDocuments: vi.fn(),
  embedQuery: vi.fn(),
  plan: vi.fn(),
  narrate: vi.fn(),
  decide: vi.fn(),
  generateLeads: vi.fn(),
}));

vi.mock("@langchain/openai", () => ({
  OpenAIEmbeddings: class {
    embedDocuments = embedDocuments;
    embedQuery = embedQuery;
  },
  ChatOpenAI: class {
    bindTools() { return { invoke: plan }; }
    invoke = narrate;
    withStructuredOutput() { return { invoke: generateLeads }; }
  },
}));

vi.mock("openai", () => ({
  default: class {
    decisions = { create: decide };
  },
}));

const url = "http://localhost/api/mystery";
const request = (method: string, body: unknown) => new Request(url, { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

test("indexes only case documents, routes tool calls, persists turns, and checks theories", async () => {
  vi.stubEnv("MYSTERY_DB_PATH", ":memory:");
  embedDocuments.mockImplementation(async (documents: string[]) => documents.map((document) => document.includes("Locks") ? [1, 0] : [0, 1]));
  embedQuery.mockResolvedValue([1, 0]);
  narrate.mockResolvedValue(new AIMessage("The latch was intact."));
  const mystery = "# Missing map\n\nThe room was dark.\n\nLocks inspection found the latch was intact.\n\nA coded air-gun manual named Straubenzee.\n\n## Solution\nMara\nMara borrowed the map.";
  const upload = (text: string) => POST(new Request(url, { method: "POST", headers: { "Content-Type": "text/plain" }, body: text }));
  try {
    expect((await upload("  ")).status).toBe(400);
    expect((await POST(request("POST", {}))).status).toBe(415);
    expect((await upload("x".repeat(256 * 1024 + 1))).status).toBe(413);
    const opened = await upload(mystery);
    expect(opened.status).toBe(201);
    const { id, solution, notebook } = await opened.json();
    expect(solution).toBeUndefined();
    expect(notebook).toEqual([]);
    const opening = await (await GET(new Request(`${url}?id=${id}`))).json();
    expect(opening.briefing).toContain("The room was dark.");
    expect(opening.briefing).not.toContain("Mara");
    expect(opening.briefing).not.toContain("air-gun");
    expect(JSON.stringify(embedDocuments.mock.calls)).not.toContain("Mara");

    const other = await upload("Unrelated private evidence.");
    const { id: otherId } = await other.json();
    const turn = (action: string, kind = "investigate") => PATCH(request("PATCH", { id, kind, action }));

    plan.mockResolvedValueOnce(new AIMessage({ content: "", tool_calls: [{ name: "search_case", args: { query: "forced entry" } }] }));
    const investigated = await turn("Could someone have forced the lock?");
    expect(investigated.status).toBe(200);
    const investigation = await investigated.json();
    expect(investigation.notebook[0]).toMatchObject({ id: "note-1", title: "Could someone have forced the lock?" });
    expect(investigation.notebook).toHaveLength(1);
    expect(embedQuery).toHaveBeenCalledWith("forced entry");
    expect(narrate.mock.calls[0][0].at(-1).content).toContain("the latch was intact.");
    expect(JSON.stringify(investigation)).not.toContain("air-gun");

    plan.mockResolvedValueOnce(new AIMessage({ content: "", tool_calls: [{ name: "review_notebook", args: { topic: "Locks" } }] }));
    const review = await (await turn("Review my notes about locks")).json();
    expect(review.turns[1]).toEqual({ action: "Review my notes about locks", reply: "The latch was intact." });
    expect(JSON.stringify(review)).not.toContain("air-gun");
    plan.mockResolvedValueOnce(new AIMessage("No tool needed"));
    narrate.mockResolvedValueOnce(new AIMessage("You're welcome."));
    expect((await (await turn("Thank you")).json()).turns[2]).toEqual({ action: "Thank you", reply: "You're welcome." });
    expect(embedQuery).toHaveBeenCalledTimes(1);

    expect((await (await turn("Someone else", "accuse")).json()).solved).toBe(false);
    expect((await (await turn("  MARA ", "accuse")).json()).solved).toBe(true);
    const restored = await (await GET(new Request(`${url}?id=${id}`))).json();
    expect(restored.turns).toHaveLength(5);
    expect(restored.turns[4].reply).toBe("Mara borrowed the map.");
    expect(restored.turns[0].steps).toBeUndefined();
    expect((await (await GET(new Request(`${url}?id=${otherId}`))).json()).turns).toEqual([]);
  } finally {
    vi.unstubAllEnvs();
  }
});

test("rejects invalid UTF-8 uploads before embedding", async () => {
  const callsBefore = embedDocuments.mock.calls.length;
  const response = await POST(new Request(url, {
    method: "POST",
    headers: { "Content-Type": "text/plain" },
    body: new Uint8Array([0x41, 0x92, 0x42]),
  }));
  expect(response.status).toBe(400);
  expect(await response.json()).toEqual({ error: "Upload a valid UTF-8 text file." });
  expect(embedDocuments.mock.calls.length).toBe(callsBefore);
});


test("guided investigation routes through Clef and grounds lead options in known facts", async () => {
  embedDocuments.mockImplementation(async (documents: string[]) => documents.map((_, index) => index % 2 ? [0, 1] : [1, 0]));
  embedQuery.mockResolvedValue([1, 0]);
  const story = [
    "The conservator arrived before dawn and found the gallery door locked from the inside. A wet footprint crossed the marble floor.",
    "A brass key was missing from the porter’s desk. The night guard heard a bell ring shortly after midnight.",
    "The curator claimed to be in the east wing, but a fresh coat of blue paint marked the service stairs.",
    "Straubenzee hid an air-gun beside the window facing Baker Street.",
  ].join("\n\n");
  const opened = await POST(new Request(url, { method: "POST", headers: { "Content-Type": "text/plain" }, body: story }));
  const { id } = await opened.json();
  const send = (body: Record<string, unknown>) => PATCH(request("PATCH", { id, ...body }));
  const reload = async () => (await GET(new Request(`${url}?id=${id}`))).json();
  generateLeads.mockResolvedValue({ leads: [
    { label: "Inspect the wet footprint", action: "Inspect the wet footprint and compare its path across the marble floor." },
    { label: "Trace the missing brass key", action: "Trace the missing brass key from the porter's desk." },
  ] });
  decide.mockResolvedValueOnce({ answers: [{ name: "route", type: "choice", choice: "search" }] });
  const pendingResponse = await send({ kind: "hint" });
  expect(pendingResponse.status).toBe(200);
  const pending = await pendingResponse.json();
  expect(pending.hintsUsed).toBe(1);
  expect(pending.turns).toEqual([]);
  expect(pending.pendingInvestigation.options).toHaveLength(2);
  expect(pending.pendingInvestigation.options.map((option: { tool: string }) => option.tool)).toEqual(["search_case", "search_case"]);
  expect(plan).not.toHaveBeenCalled();
  expect(narrate).not.toHaveBeenCalled();
  expect(decide).toHaveBeenCalledTimes(1);
  expect(decide.mock.calls[0][0].input).toContain("gallery door");
  expect(decide.mock.calls[0][0].input).not.toContain("Straubenzee");
  expect(decide.mock.calls[0][0].input).not.toContain("air-gun");
  expect(JSON.stringify(generateLeads.mock.calls[0])).not.toContain("Straubenzee");
  expect(JSON.stringify(generateLeads.mock.calls[0])).not.toContain("air-gun");
  expect((await reload()).pendingInvestigation).toEqual(pending.pendingInvestigation);
  expect((await (await send({ kind: "hint" })).json()).hintsUsed).toBe(1);
  expect((await send({ kind: "investigate", action: "Skip approval" })).status).toBe(409);
  expect((await send({ kind: "approve", pendingId: pending.pendingInvestigation.id, choiceId: "00000000-0000-4000-8000-000000000000" })).status).toBe(409);

  plan.mockResolvedValueOnce(new AIMessage({ content: "", tool_calls: [{ name: "search_case", args: { query: "wet footprint marble floor" } }] }));
  narrate.mockResolvedValueOnce(new AIMessage("The wet footprint crosses the marble floor."));
  const approval = { kind: "approve", pendingId: pending.pendingInvestigation.id, choiceId: pending.pendingInvestigation.options[0].id };
  const result = await send(approval);
  expect(result.status).toBe(200);
  const completed = await result.json();
  expect(completed.hintsUsed).toBe(1);
  expect(completed.pendingInvestigation).toBeNull();
  expect(completed.turns).toHaveLength(1);
  expect(pending.pendingInvestigation.options[0].label).toBe("Inspect the wet footprint");
  expect(pending.pendingInvestigation.options[0].input).toMatch(/^Inspect the wet footprint/);
  expect(pending.pendingInvestigation.options[0].input).not.toContain("The conservator arrived");
  expect(embedQuery).toHaveBeenLastCalledWith(pending.pendingInvestigation.options[0].input);
  expect((await send(approval)).status).toBe(409);

  decide.mockResolvedValueOnce({ answers: [{ name: "route", type: "choice", choice: "review" }] });
  const review = await (await send({ kind: "hint" })).json();
  expect(review.hintsUsed).toBe(2);
  expect(review.pendingInvestigation.options[0].tool).toBe("review_notebook");
  plan.mockResolvedValueOnce(new AIMessage({ content: "", tool_calls: [{ name: "review_notebook", args: { topic: review.pendingInvestigation.options[0].input } }] }));
  narrate.mockResolvedValueOnce(new AIMessage("Your notes place the guard by the gallery."));
  expect((await send({ kind: "approve", pendingId: review.pendingInvestigation.id, choiceId: review.pendingInvestigation.options[0].id })).status).toBe(200);

  expect((await reload()).hintsUsed).toBe(2);
  decide.mockResolvedValueOnce({ answers: [{ name: "route", type: "choice", choice: "search" }] });
  const another = await (await send({ kind: "hint" })).json();
  expect(new Set(another.pendingInvestigation.options.map((option: { input: string }) => option.input)).size).toBe(2);
  expect((await send({ kind: "cancel", pendingId: another.pendingInvestigation.id })).status).toBe(200);
  expect((await reload()).pendingInvestigation).toBeNull();
  expect((await send({ kind: "approve", pendingId: another.pendingInvestigation.id, choiceId: another.pendingInvestigation.options[0].id })).status).toBe(409);
});
