import { MongoClient } from 'mongodb';
import { config } from '../src/config.js';

let client;
let connecting;

export function mongoHostFromUri(uri) {
  try { return new URL(uri).hostname; }
  catch { return 'configured MongoDB host'; }
}

export class MongoServiceError extends Error {
  constructor(host, cause) {
    super(`MongoDB operation on ${host} failed`, { cause });
    this.name = 'MongoServiceError';
    this.service = 'database';
    this.host = host;
  }
}

export async function connectMongoClient(uri, createClient = (connectionString) => new MongoClient(connectionString)) {
  const candidate = createClient(uri);
  try {
    await candidate.connect();
    return candidate;
  } catch (error) {
    throw new MongoServiceError(mongoHostFromUri(uri), error);
  }
}

async function getClient() {
  if (client) return client;
  if (!connecting) {
    connecting = connectMongoClient(config.mongoUri())
      .then((connected) => { client = connected; return connected; })
      .finally(() => { connecting = undefined; });
  }
  return connecting;
}

async function getCollection() {
  const connected = await getClient();
  return connected.db(config.database).collection(config.collection);
}

function safeHost(uriProvider) {
  try { return mongoHostFromUri(uriProvider()); }
  catch { return 'configured MongoDB host'; }
}

async function withCollection(operation, { collectionProvider = getCollection, uriProvider = config.mongoUri } = {}) {
  try {
    const collection = await collectionProvider();
    return await operation(collection);
  } catch (error) {
    if (error instanceof MongoServiceError) throw error;
    throw new MongoServiceError(safeHost(uriProvider), error);
  }
}

export async function searchVerseDocuments({ index, queryVector, limit = 20, numCandidates = Math.max(200, limit * 10) }, dependencies = {}) {
  const pipeline = [
    { $vectorSearch: { index, path: 'embedding', queryVector, numCandidates, limit } },
    { $project: { _id: 0, book: 1, chapter: 1, verse: 1, reference: 1, text: 1, score: { $meta: 'vectorSearchScore' } } },
  ];
  return withCollection((collection) => collection.aggregate(pipeline).toArray(), dependencies);
}

export async function upsertVerseDocuments(operations, { ordered = false } = {}, dependencies = {}) {
  return withCollection((collection) => collection.bulkWrite(operations, { ordered }), dependencies);
}

export async function ensureVectorSearchIndex({ name, definition }, dependencies = {}) {
  return withCollection(async (collection) => {
    const existing = await collection.listSearchIndexes().toArray();
    if (existing.some((index) => index.name === name)) return { name, created: false };
    const createdName = await collection.createSearchIndex({ name, type: 'vectorSearch', definition });
    return { name: createdName, created: true };
  }, dependencies);
}

export async function closeDatabase() {
  if (connecting) await connecting.catch(() => undefined);
  const closingClient = client;
  client = undefined;
  if (closingClient) {
    try { await closingClient.close(); }
    catch (error) { throw new MongoServiceError(mongoHostFromUri(config.mongoUri()), error); }
  }
}
