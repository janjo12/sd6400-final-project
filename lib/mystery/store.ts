import { randomBytes } from "node:crypto";
import { mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { CaseView, InvestigationNote, Mystery, PendingInvestigation, Source, Turn } from "./case";

export type Session = {
  id: string;
  title: string;
  briefing: string;
  atmosphere: string;
  solution: Mystery["solution"];
  embeddingModel: string;
  turns: Turn[];
  solved: boolean;
  revision: number;
  hintsUsed: number;
  pendingInvestigation: PendingInvestigation | null;
};

let database: DatabaseSync | undefined;

function db() {
  if (database) return database;
  const configured = process.env.MYSTERY_DB_PATH ?? ".mystery-data/archive.sqlite";
  const path = configured === ":memory:" ? configured : resolve(configured);
  if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
  const connection = new DatabaseSync(path);
  connection.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS mysteries (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, briefing TEXT NOT NULL, atmosphere TEXT NOT NULL DEFAULT '',
      solution TEXT, embedding_model TEXT NOT NULL, turns TEXT NOT NULL DEFAULT '[]',
      solved INTEGER NOT NULL DEFAULT 0, revision INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE IF NOT EXISTS mystery_vectors (
      case_id TEXT NOT NULL REFERENCES mysteries(id), source_id TEXT NOT NULL,
      source TEXT NOT NULL, vector TEXT NOT NULL, PRIMARY KEY (case_id, source_id)
    );
  `);
  const mysteryColumns = connection.prepare("PRAGMA table_info(mysteries)").all() as { name: string }[];
  if (!mysteryColumns.some(({ name }) => name === "atmosphere")) {
    connection.exec("ALTER TABLE mysteries ADD COLUMN atmosphere TEXT NOT NULL DEFAULT ''");
  }
  connection.exec(`
    CREATE TABLE IF NOT EXISTS mystery_guidance (
      case_id TEXT PRIMARY KEY REFERENCES mysteries(id),
      hints_used INTEGER NOT NULL DEFAULT 0,
      pending TEXT
    );
  `);
  database = connection;
  return database;
}

export function unitVector(vector: number[]) {
  const magnitude = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
  if (!Number.isFinite(magnitude) || magnitude === 0) throw new Error("Invalid embedding vector.");
  return vector.map((value) => value / magnitude);
}

export function createSession(mystery: Mystery, sources: Source[], vectors: number[][], embeddingModel: string) {
  if (vectors.length !== sources.length || vectors.some((vector) => vector.length !== vectors[0].length)) {
    throw new Error("Embedding response does not match the case sources.");
  }
  const normalized = vectors.map(unitVector);
  const id = randomBytes(24).toString("base64url");
  const connection = db();
  connection.exec("BEGIN IMMEDIATE");
  try {
    connection.prepare("INSERT INTO mysteries (id, title, briefing, atmosphere, solution, embedding_model) VALUES (?, ?, ?, ?, ?, ?)")
      .run(id, mystery.title, mystery.briefing, mystery.atmosphere, mystery.solution ? JSON.stringify(mystery.solution) : null, embeddingModel);
    const insert = connection.prepare("INSERT INTO mystery_vectors VALUES (?, ?, ?, ?)");
    sources.forEach((source, index) => insert.run(id, source.id, JSON.stringify(source), JSON.stringify(normalized[index])));
    connection.exec("COMMIT");
  } catch (error) {
    connection.exec("ROLLBACK");
    throw error;
  }
  return loadSession(id)!;
}

export function loadSession(id: string): Session | undefined {
  const row = db().prepare("SELECT * FROM mysteries WHERE id = ?").get(id);
  if (!row) return undefined;
  const guidance = db().prepare("SELECT hints_used, pending FROM mystery_guidance WHERE case_id = ?").get(id);
  return {
    hintsUsed: Number(guidance?.hints_used ?? 0),
    pendingInvestigation: guidance?.pending ? JSON.parse(String(guidance.pending)) : null,
    id, title: String(row.title), briefing: String(row.briefing), atmosphere: String(row.atmosphere ?? ""),
    solution: row.solution ? JSON.parse(String(row.solution)) : undefined,
    embeddingModel: String(row.embedding_model),
    turns: JSON.parse(String(row.turns)), solved: Boolean(row.solved), revision: Number(row.revision),
  };
}

export function searchVectors(id: string, vector: number[], limit = 4) {
  const query = unitVector(vector);
  return db().prepare("SELECT source, vector FROM mystery_vectors WHERE case_id = ?").all(id)
    .map((row) => {
      const stored = JSON.parse(String(row.vector)) as number[];
      if (stored.length !== query.length) throw new Error("Embedding dimensions changed since this case was indexed.");
      return {
        source: JSON.parse(String(row.source)) as Source,
        score: stored.reduce((sum, value, index) => sum + value * query[index], 0),
      };
    })
    .sort((left, right) => right.score - left.score)
    .slice(0, limit)
    .map(({ source }) => source);
}

export function saveSession(session: Session, updates: Partial<Pick<Session, "turns" | "solved" | "hintsUsed" | "pendingInvestigation">>) {
  const next = { ...session, ...updates, revision: session.revision + 1 };
  const connection = db();
  connection.exec("BEGIN IMMEDIATE");
  try {
    const result = connection.prepare("UPDATE mysteries SET turns = ?, solved = ?, revision = revision + 1 WHERE id = ? AND revision = ?")
      .run(JSON.stringify(next.turns), Number(next.solved), session.id, session.revision);
    if (result.changes !== 1) {
      connection.exec("ROLLBACK");
      return undefined;
    }
    connection.prepare(`INSERT INTO mystery_guidance (case_id, hints_used, pending) VALUES (?, ?, ?)
      ON CONFLICT(case_id) DO UPDATE SET hints_used = excluded.hints_used, pending = excluded.pending`)
      .run(session.id, next.hintsUsed, next.pendingInvestigation ? JSON.stringify(next.pendingInvestigation) : null);
    connection.exec("COMMIT");
    return next;
  } catch (error) {
    connection.exec("ROLLBACK");
    throw error;
  }
}

export function saveTurn(session: Session, turn: Turn, solved = session.solved) {
  return saveSession(session, { turns: [...session.turns, turn], solved, pendingInvestigation: null });
}

export function investigationNotes(turns: Turn[]): InvestigationNote[] {
  return turns.flatMap((turn, index) => {
    if (!turn.sources.length || !turn.reply.trim()) return [];
    return [{
      id: `note-${index + 1}`,
      title: turn.action.length > 72 ? `${turn.action.slice(0, 69).trimEnd()}…` : turn.action,
      detail: turn.reply,
    }];
  });
}


export function publicSession(session: Session): CaseView {
  return {
    id: session.id, title: session.title, briefing: session.briefing, atmosphere: session.atmosphere,
    hintsUsed: session.hintsUsed, pendingInvestigation: session.pendingInvestigation,
    canAccuse: true, solved: session.solved,
    turns: session.turns.map(({ action, reply }) => ({ action, reply })),
    notebook: investigationNotes(session.turns),
  };
}

