// @ts-check
import { tool } from "@langchain/core/tools";
import { OpenAIEmbeddings } from "@langchain/openai";
import { z } from "zod";
import { searchVectors } from "../../mystery/store";

export const embeddingModel = () => process.env.MYSTERY_EMBEDDING_MODEL ?? "text-embedding-3-small";

export function createEmbeddings() {
  const baseURL = process.env.MYSTERY_EMBEDDING_BASE_URL;
  return new OpenAIEmbeddings({
    model: embeddingModel(),
    apiKey: process.env.MYSTERY_EMBEDDING_API_KEY ?? process.env.OPENAI_API_KEY ?? (baseURL ? "local" : undefined),
    configuration: { baseURL },
    batchSize: 32,
    maxRetries: 1,
    timeout: 30000,
  });
}

/**
 * Embed a query and retrieve passages from one uploaded text mystery.
 * The case ID is supplied by the server, outside the model's tool arguments.
 * @param {string} query
 * @param {string} caseId
 * @returns {Promise<import("../../mystery/case").Source[]>}
 */
export async function searchMystery(query, caseId, limit = 4) {
  const parsedQuery = querySchema.parse({ query }).query;
  if (!/^[A-Za-z0-9_-]{32}$/.test(caseId)) throw new Error("A valid case ID is required.");
  const queryVector = await createEmbeddings().embedQuery(parsedQuery);
  return searchVectors(caseId, queryVector, limit);
}

const querySchema = z.object({ query: z.string().trim().min(1).max(1200) });

/**
 * @param {(query: string) => Promise<import("../../mystery/case").Source[]>} search
 */
export function createMysterySearchTool(search) {
  return tool(({ query }) => search(query), {
    name: "search_case",
    description: "Search passages from the uploaded plain-text mystery by meaning. Use for clues, testimony, timelines, and theories that need case facts. Returns relevant story passages.",
    schema: querySchema,
  });
}
