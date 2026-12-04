# Mystery Archive

Mystery Archive turns an uploaded fictional case into a playable investigation. Ask about a suspicious timeline, follow a witness’s claim, or compare clues. The case guide searches the uploaded evidence by meaning, narrates its findings, and keeps an investigation notebook. An optional answer key lets players submit a theory and receive the author’s explanation when they solve the case.

## Run locally

Use Node.js 24 or later for the bundled SQLite runtime.

```bash
npm ci
```

Add an OpenAI API key to `.env.local` before starting the app.

```dotenv
OPENAI_API_KEY=your-key
```

The default chat model is `gpt-4.1-mini`, and the default embedding model is `text-embedding-3-small`. To use OpenAI-compatible services, set `GOLEM_BASE_URL`, `GOLEM_MODEL`, and `GOLEM_API_KEY` for tool-capable chat, and `MYSTERY_EMBEDDING_BASE_URL`, `MYSTERY_EMBEDDING_MODEL`, and `MYSTERY_EMBEDDING_API_KEY` for embeddings. Each custom base URL should include the provider’s version path when required. Changing embedding providers or models requires re-uploading the case to rebuild its vectors.

Run `npm run dev` and open [Mystery Archive](http://localhost:3000).

## Write and play a case

Download [The Missing Meridian](public/examples/missing-meridian.txt) and upload it on the home page. After indexing, try asking how someone could reach the compass without entering the gallery. Review your investigation notes, then compare the guard’s account with the maintenance records. To submit a theory, enter the answer as a short name or phrase.

Upload a UTF-8 plain-text (.txt) file of up to 256 KB. Write the story as ordinary prose. The filename becomes the case title, or you can put an optional `# Case title` heading on the first line.

Stories do not need a `## Solution` section. Players can declare a solution at any time. The case guide retrieves relevant passages from the full story and judges whether the proposed explanation fits the clues, accepting close paraphrases and asking for clarification when the evidence is not enough to judge fairly. An optional `## Solution` answer key can still be used for deterministic matching.

```text
# The Missing Map

The map vanished during the blackout. The latch was intact.

## Solution
Mara | Mara Bell
Mara borrowed the map using her spare key.
```

The solution section is excluded from embeddings and retrieval. Everything in the story can surface during play. Theory matching ignores case and repeated whitespace.

The investigation link restores your transcript and notebook after a reload. Anyone with that link can access and play that session. The downloadable example includes its solution.

## Guided investigation

The case opens with a short premise followed by the story's opening scene in the same briefing. **Investigate for me** asks the Clef decision model whether the player needs new story evidence or a review of facts already uncovered. For example, after finding a wet footprint, the player might ask “Compare the footprint with the curator’s account.” The chat model receives the premise and narrated history, then proposes two grounded actions such as “Check whether the curator mentioned crossing the gallery” and “Trace where the footprint leads.” It does not receive unrevealed story passages while proposing leads. The player approves one action before it runs, or cancels and investigates manually.

## What the AI receives

The investigation graph has separate planning and narration requests. A player asking “Could someone reach the display without entering the gallery?” gives the planner the case title, spoiler-safe premise, recent detective and guide turns, and that question. Its system instruction is to call `search_case` for questions that need story facts, `review_notebook` to revisit surfaced findings, both for comparisons, or neither for ordinary conversation. A search call might request “service hatch access from another room.” The retrieval tool embeds that query and returns the closest passages from this case only.

The narrator then receives the same recent conversation and the retrieved passages. It must answer in the voice of a case guide, distinguish a witness's claim from established fact, stay within the provided evidence, and avoid disclosing the solution. For example, the hatch question can surface the story passage about the service hatch and map room, while a question about an unrelated location should receive an in-character suggestion for a relevant lead instead of invented details.

When a player declares a solution without an answer key, the server retrieves passages using the proposed theory, the case premise, and a query about the ending and resolution. The judge is asked to accept substantially correct explanations and close paraphrases, reject contradictions, and request clarification when those passages are insufficient. This is a model judgment grounded in retrieved passages, so retrieval quality affects how reliably it can assess implicit or distributed clues. With an optional `## Solution` section, matching uses the authored accepted answers instead.

The server stores the hint count, proposed tool arguments, and pending approval in SQLite. Reloading the page or restarting the server restores the same options. Approval rehydrates a LangGraph `interrupt` boundary and resumes it with `Command`, executing only the selected tool before narration. Revision checks reject stale or simultaneous updates, and completed or cancelled choices cannot be reused.

Configure `DECISION_BASE_URL`, `DECISION_API_KEY`, and `DECISION_MODEL` if needed. They default to the Golem service URL and key, with model `Clef`. The service must support `POST /decisions`. Set `DECISION_TIMEOUT_MS` to change the decision request timeout, which defaults to 15 seconds. Failed lead preparation leaves the hint count unchanged.

## Agent architecture

```mermaid
flowchart LR
    UI[Upload and investigation UI] --> API[Next.js route handler]
    API -->|Upload| Index[Chunk and embed documents]
    Index --> DB[(SQLite vectors and session state)]
    API -->|Investigate| Plan[LangGraph planner]
    DB -->|Persisted turns| Plan
    Plan -->|Model requests tools| Tools[Execute tool calls]
    Plan -->|No tool requested| Narrate[Narrate]
    Tools -->|Semantic query| DB
    Tools -->|Retrieved passages or notebook results| Narrate
    Narrate -->|Atomic turn update| DB
    API -->|Submit theory| Check[Check answer key]
    Check --> DB
```

- [Case ingestion](lib/mystery/case.ts) validates the file and splits long passages into overlapping chunks. Each chunk keeps a stable source ID, title, and evidence type.
- [Vector storage](lib/mystery/store.ts) persists normalized embeddings in SQLite. Retrieval embeds the query with the same model and ranks only this case’s chunks by exact cosine similarity. It returns the four closest matches. The exact scan suits bounded individual case files.
- [LangGraph](lib/mystery/graph.ts) carries the current request, persisted history, model messages, tool arguments and outputs, sources, and final reply. The model selects `search_case`, `review_notebook`, both, or neither. A conditional edge sends turns with tool calls through execution before narration. The narrator receives the recent conversation and supporting passages. It presents testimony as a witness claim.
- Completed graph turns are stored in SQLite with their tool outputs and rehydrated on the next request. A revision check prevents concurrent requests from overwriting each other. Persistence is at turn boundaries, and a finished investigation supports up to 200 recorded turns.
- [The client](app/mystery-client.tsx) handles file selection, indexing feedback, the transcript, the evidence notebook, and theory submission through the API. Rendering uses plain text for authored and model-generated content.

SQLite defaults to `.mystery-data/archive.sqlite`. Set `MYSTERY_DB_PATH` to a writable persistent volume for deployment. Sessions survive a server restart when that database is retained. This storage layout targets a single host. Uploaded story passages are sent to the embedding provider, and selected passages and recent conversation go to the chat provider. Use fictional data appropriate for those services.

## HTTP API

| Method | Path | Request | Result |
| --- | --- | --- | --- |
| POST | `/api/mystery` | UTF-8 text body with Content-Type text/plain | `201` and an indexed case session |
| GET | `/api/mystery?id=<id>` | Session ID in the query | Current case, transcript, and notebook |
| PATCH | `/api/mystery` | JSON with `id`, `kind: "investigate"`, and `action` | Updated case after a graph turn |
| PATCH | `/api/mystery` | JSON with `id`, `kind: "accuse"`, and `action` | Updated case after an answer-key check |

```bash
curl -H "Content-Type: text/plain; charset=utf-8" --data-binary @public/examples/missing-meridian.txt http://localhost:3000/api/mystery
curl -X PATCH -H "Content-Type: application/json" -d '{"id":"CASE_ID","kind":"investigate","action":"What could explain the intact lock?"}' http://localhost:3000/api/mystery
```

The response includes `id`, `title`, `briefing`, `canAccuse`, `solved`, `turns`, and `notebook`. A concurrent turn may return `409`. Fetch the latest session before retrying.

Guided requests use PATCH with `{ id, kind: "hint" }`, `{ id, kind: "approve", pendingId, choiceId }`, or `{ id, kind: "cancel", pendingId }`. Responses also include `hintsUsed` and `pendingInvestigation`. Resolve a pending choice before starting a manual turn.

## Verification and classic case

Run `npm test`, `npm run lint`, `npm run build`, and `npm run test:e2e`. The mystery API test uses deterministic model doubles with the actual LangGraph, SQLite vector lookup, and HTTP handlers. Browser coverage exercises case upload, evidence navigation, and resuming an investigation.

The previous Blackwood scenario remains at `/classic` with its original `/api/game` endpoints and [Postman collection](postman/agentic-investigation.postman_collection.json). Its decision routing uses the Clef `/decisions` service. The uploadable archive uses chat tool calls for manual turns and Clef routing plus human approval for guided investigation.
