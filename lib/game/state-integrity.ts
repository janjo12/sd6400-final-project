import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export type TrustedInvestigationState = {
  discoveredEvidence: string[];
  questionedSuspects: string[];
  storyDetails?: { id: string; subject: string; detail: string; source: string }[];
  hintsUsed?: number;
  suspectLocations?: Record<string, string>;
  threadId?: string;
};

const processKey = randomBytes(32);
const secret = process.env.GAME_STATE_SECRET;

function digest(payload: string) {
  return createHmac("sha256", secret ?? processKey).update(payload).digest("base64url");
}

function canonicalize(state: TrustedInvestigationState) {
  return JSON.stringify({
    discoveredEvidence: [...new Set(state.discoveredEvidence)].sort(),
    questionedSuspects: [...new Set(state.questionedSuspects)].sort(),
    storyDetails: state.storyDetails ?? [],
    hintsUsed: state.hintsUsed ?? 0,
    suspectLocations: state.suspectLocations ?? {},
    ...(state.threadId ? { threadId: state.threadId } : {}),
  });
}

export function signInvestigationState(state: TrustedInvestigationState) {
  const payload = Buffer.from(canonicalize(state)).toString("base64url");
  return `${payload}.${digest(payload)}`;
}

export function verifyInvestigationState(token: unknown): TrustedInvestigationState | null {
  if (typeof token !== "string") return null;
  const [payload, signature, extra] = token.split(".");
  if (!payload || !signature || extra !== undefined) return null;
  const expected = Buffer.from(digest(payload));
  const actual = Buffer.from(signature);
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return null;
  try {
    const parsed = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as Record<string, unknown>;
    if (!Array.isArray(parsed.discoveredEvidence) || !parsed.discoveredEvidence.every((id) => typeof id === "string")) return null;
    if (!Array.isArray(parsed.questionedSuspects) || !parsed.questionedSuspects.every((id) => typeof id === "string")) return null;
    if (parsed.storyDetails !== undefined && (!Array.isArray(parsed.storyDetails) || !parsed.storyDetails.every((entry) => entry && typeof entry === "object" && typeof entry.id === "string" && typeof entry.subject === "string" && typeof entry.detail === "string" && typeof entry.source === "string"))) return null;
    if (parsed.hintsUsed !== undefined && (!Number.isInteger(parsed.hintsUsed) || Number(parsed.hintsUsed) < 0)) return null;
    if (parsed.suspectLocations !== undefined && (!parsed.suspectLocations || typeof parsed.suspectLocations !== "object" || Array.isArray(parsed.suspectLocations) || !Object.entries(parsed.suspectLocations).every(([id, location]) => typeof id === "string" && typeof location === "string"))) return null;
    if (parsed.threadId !== undefined && typeof parsed.threadId !== "string") return null;
    return { discoveredEvidence: parsed.discoveredEvidence, questionedSuspects: parsed.questionedSuspects, storyDetails: (parsed.storyDetails ?? []) as TrustedInvestigationState["storyDetails"], hintsUsed: Number(parsed.hintsUsed ?? 0), suspectLocations: (parsed.suspectLocations ?? {}) as Record<string, string>, threadId: (parsed.threadId ?? "") as string };
  } catch {
    return null;
  }
}
