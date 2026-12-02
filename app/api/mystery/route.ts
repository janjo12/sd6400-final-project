import { Command } from "@langchain/langgraph";
import { createLeadGraph } from "@/lib/mystery/guidance";
import { z } from "zod";
import { MAX_CASE_BYTES, caseSources, parseMysteryText } from "@/lib/mystery/case";
import { createMysteryGraph, createNarrator } from "@/lib/mystery/graph";
import { createEmbeddings, embeddingModel, searchMystery } from "@/lib/game/ai/ai-rag";
import { createSession, loadSession, publicSession, saveTurn, saveSession } from "@/lib/mystery/store";

export const runtime = "nodejs";

const noStore = { "Cache-Control": "no-store" };
const respond = (body: unknown, status = 200) => Response.json(body, { status, headers: noStore });
const fail = (error: string, status: number) => respond({ error }, status);
const idSchema = z.string().regex(/^[A-Za-z0-9_-]{32}$/);
const actionSchema = z.discriminatedUnion("kind", [
  z.object({ id: idSchema, kind: z.literal("investigate"), action: z.string().trim().min(1).max(1200) }),
  z.object({ id: idSchema, kind: z.literal("accuse"), action: z.string().trim().min(1).max(1200) }),
  z.object({ id: idSchema, kind: z.literal("hint") }),
  z.object({ id: idSchema, kind: z.literal("approve"), pendingId: z.string().uuid(), choiceId: z.string().uuid() }),
  z.object({ id: idSchema, kind: z.literal("cancel"), pendingId: z.string().uuid() }),
]);

async function readText(request: Request, limit: number): Promise<string> {
  if (Number(request.headers.get("content-length")) > limit) throw new RangeError();
  const reader = request.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0;
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      throw new RangeError();
    }
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}

export async function POST(request: Request) {
  if (request.headers.get("content-type")?.split(";")[0].trim().toLowerCase() !== "text/plain") {
    return fail("Upload a plain-text (.txt) file.", 415);
  }
  let input: string;
  try {
    input = await readText(request, MAX_CASE_BYTES);
  } catch (error) {
    return error instanceof RangeError ? fail("Case files must be 256 KB or smaller.", 413) : fail("Upload a valid UTF-8 text file.", 400);
  }
  let mystery;
  try {
    const filename = new URL(request.url).searchParams.get("filename") ?? undefined;
    mystery = parseMysteryText(input, filename);
  } catch (error) {
    return fail(error instanceof Error ? error.message : "Invalid text file.", 400);
  }
  const sources = caseSources(mystery);
  try {
    const vectors = await createEmbeddings().embedDocuments(sources.map(({ title, kind, text }) => `${title} (${kind})\n${text}`));
    return respond(publicSession(createSession(mystery, sources, vectors, embeddingModel())), 201);
  } catch (error) {
    console.error("Mystery indexing failed:", error instanceof Error ? error.name : "unknown error");
    return fail("Case indexing failed. Check the embedding service and database configuration, then retry.", 502);
  }
}

export async function GET(request: Request) {
  const id = idSchema.safeParse(new URL(request.url).searchParams.get("id"));
  if (!id.success) return fail("A valid case ID is required.", 400);
  const session = loadSession(id.data);
  return session ? respond(publicSession(session)) : fail("Case not found.", 404);
}

export async function PATCH(request: Request) {
  let input: unknown;
  try {
    input = JSON.parse(await readText(request, 8192));
  } catch {
    return fail("Invalid turn request.", 400);
  }
  const parsed = actionSchema.safeParse(input);
  if (!parsed.success) return fail("Provide a case ID, action, and valid turn kind.", 400);
  const command = parsed.data;
  const { id, kind } = command;
  const session = loadSession(id);
  if (!session) return fail("Case not found.", 404);
  if (session.turns.length >= 200) return fail("This case has reached its 200-turn limit.", 409);
  if (command.kind === "cancel") {
    if (session.pendingInvestigation?.id !== command.pendingId) return fail("That investigation choice has expired.", 409);
    const updated = saveSession(session, { pendingInvestigation: null });
    return updated ? respond(publicSession(updated)) : fail("Another turn finished first. Reload the case.", 409);
  }
  if (session.pendingInvestigation && kind !== "approve" && kind !== "hint") return fail("Choose or cancel the pending lead first.", 409);
  if (command.kind === "hint" && session.pendingInvestigation) return respond(publicSession(session));
  if (command.kind === "approve" && (session.pendingInvestigation?.id !== command.pendingId ||
    !session.pendingInvestigation.options.some(({ id }) => id === command.choiceId))) {
    return fail("That investigation choice has expired or is invalid.", 409);
  }
  if ((kind === "hint" || kind === "approve") && session.solved) return fail("This case is already solved.", 409);
  if (command.kind === "accuse") {
    const action = command.action;
    if (!session.solution || session.solved) return fail("This case cannot accept a theory.", 409);
    const normalize = (value: string) => value.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
    const solved = session.solution.answers.some((answer) => normalize(answer) === normalize(action));
    const reply = solved ? session.solution.explanation : "That theory doesn’t match the case solution. Review the evidence and try again.";
    const updated = saveTurn(session, { action, reply, sources: [], steps: [] }, solved);
    return updated ? respond(publicSession(updated)) : fail("Another turn finished first. Reload the case and retry.", 409);
  }
  try {
    if (session.embeddingModel !== embeddingModel()) return fail("The embedding model changed. Reopen the case with the original configuration or upload it again.", 409);
    if (command.kind === "hint") {
      const result = await createLeadGraph(() => searchMystery(session.turns.at(-1)?.action ?? session.briefing, id, 20)).invoke({ title: session.title, briefing: session.briefing, history: session.turns });
      const updated = saveSession(session, { pendingInvestigation: result.pending, hintsUsed: session.hintsUsed + 1 });
      return updated ? respond(publicSession(updated)) : fail("Another turn finished first. Reload the case.", 409);
    }
    const approved = command.kind === "approve";
    const graph = createMysteryGraph(createNarrator(), (query) => searchMystery(query, id), approved);
    const graphInput = { title: session.title, briefing: session.briefing, history: session.turns, action: command.kind === "investigate" ? command.action : "Investigate for me" };
    let result;
    if (command.kind === "approve") {
      // Rehydrate the durable approval boundary without rerunning lead generation.
      const config = { configurable: { thread_id: session.pendingInvestigation!.id } };
      await graph.invoke({ ...graphInput, pendingInvestigation: session.pendingInvestigation }, config);
      result = await graph.invoke(new Command({ resume: command.choiceId }), config);
    } else {
      result = await graph.invoke(graphInput);
    }
    const updated = saveTurn(session, { action: approved ? `Investigate for me - ${result.action}` : graphInput.action, reply: result.reply, sources: result.sources, steps: result.steps });
    return updated ? respond(publicSession(updated)) : fail("Another turn finished first. Reload the case and retry.", 409);
  } catch (error) {
    console.error("Mystery turn failed:", error instanceof Error ? error.stack : "unknown error");
    if (kind === "hint") return fail("The guide could not prepare leads. Check the decision and chat services, then retry.", 502);
    return fail("The investigation service couldn’t finish this turn. Check the chat and embedding configuration, then retry.", 502);
  }
}
