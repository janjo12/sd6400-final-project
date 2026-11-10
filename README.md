# Death at Blackwood Manor

A short murder mystery in which an LLM interprets player actions and narrates the investigation, while application tools remain the authoritative source for clues, testimony, randomness, and the solution.

## Run locally

The app requires Node.js, npm, and access to the Golem OpenAI-compatible API at `http://golem:4000/v1` over Tailscale. Configure `GOLEM_API_KEY` in `.env.local`; `GOLEM_MODEL` defaults to `Qwen3.8-Flash-Next` and can be set to another tool-capable chat model served by Golem. `GOLEM_BASE_URL`, `GOLEM_API_KEY`, and `GOLEM_MODEL` are read when the Next.js server starts, so restart `npm run dev` after changing `.env.local`.

```bash
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). Run `npm test` and `npm run lint` to check the project.

All test files are kept under `tests/`, grouped into `unit/`, `ui/`, and `e2e/`. Run the browser journey with `npm run test:e2e` after installing the Playwright browser with `npx playwright install chromium`.

## How the LLM is used

The Next.js `POST /api/game` endpoint delegates each turn to the single AI/application boundary in `lib/game/ai-interface.ts`. That module validates the game request, owns the complete LangGraph definition and all AI prompts/tool bindings, calls the configured Golem model through `ChatOpenAI`, and shapes the updated game response. No other application module calls the model. `@langchain/ollama` is installed as required by the assignment; the configured Golem endpoint uses the OpenAI-compatible protocol, so runtime calls use `@langchain/openai`.

Every request includes a system message that gives the model strict rules: keep narration concise, never invent case facts, use the appropriate tool for factual information, and leave the final accusation to application code. The model therefore acts as the interpretation and narrative layer rather than the source of truth.

The player begins as Detective Inspector Rowan Vale, a longtime friend of Arthur Blackwood. Arthur summoned Rowan to the manor with an urgent, unsigned note warning that someone in the household was in danger. Rowan arrived shortly before Arthur was found dead. This is the canonical public backstory, shown in the opening and available through the graph's `get_player_background` tool when the player asks why they are there. The player uses one free-text action field. The latest three narrator and player entries stay visible; use the up-arrow **Show full history** button above them to open the full conversation. A compact scene card shows the current location and nearby occupants, refreshing from `GET /api/game/scene` every five seconds. The scene endpoint returns public room information and the occupants validated from the signed game state; game turns carry current location and character positions through the graph.

**Get a Hint** asks the graph for one progress-aware next step. Hints point to an unsearched location or an unasked suspect without exposing undiscovered clue contents. The signed game state tracks hint use, and a correct accusation reports how many hints were used.

The surroundings card is refreshed after every turn and every five seconds. The signed game state tracks suspect room assignments, so combined actions such as “go to the library and interview Eleanor” update the player location before resolving the interview, while explicit character movements update the roster. Multiple suspects can share a room; interviews are only resolved when the suspect is currently with the player.

The graph separates the decision about what the player is doing from game-rule resolution and fact retrieval:

```mermaid
flowchart TD
    S([START]) --> R[route_action: LLM classifies latest action]
    R -->|search| SR[search rule node]
    R -->|interview| IR[interview rule node]
    R -->|examine| ER[examine rule node]
    R -->|deduction| DR[deduction rule node]
    R -->|move| MV[move rule node]
    R -->|conversation| CR[conversation rule node]
    CR -->|background question| PB[get_player_background]
    PB --> T[execute_tools]
    SR -->|tool requested| T[execute_tools]
    IR -->|tool requested| T
    ER -->|tool requested| T
    DR -->|tool requested| T
    MV -->|tool requested| T
    CR --> N[narrate]
    SR -->|no tool needed| N
    IR -->|no tool needed| N
    ER -->|no tool needed| N
    DR -->|no tool needed| N
    T --> P{reuse saved route}
    P -->|search| SR
    P -->|interview| IR
    P -->|examine| ER
    P -->|deduction| DR
    P -->|move| MV
    CR -->|ordinary conversation| N
    MV -->|no tool needed| N
    N --> E([END])
```

**How to read it:** `route_action` asks the model to call a schema-validated route selector for the player's natural-language action, then follows the selected path. The app no longer asks the player to choose a room, suspect, clue, or action type through separate controls. The player describes movement or an investigation action in the single input; rule nodes use the current location and relevant tools. That route node binds only its relevant tools (deduction can use a skill check and discovered facts; movement can use the public location list). When the model asks for a tool, `execute_tools` validates the route permission and game rules, invokes the schema-validated capability, and updates graph state. The graph returns to the same route so the model can use the result or request another tool. After a tool-free model response—or the three-round limit—`narrate` creates the player-facing response from tool results and the graph reaches `END`. Every node and model/tool call is defined in `lib/game/ai-interface.ts`; the scene polling endpoint is a separate public-data read and does not invoke the LLM graph.

Graph state holds the current location, action and prior conversation, visited locations, discovered evidence, questioned suspects, tool results, and tool-round count. Tools expose authoritative capabilities; private case facts remain server-side. The API signs discovered-evidence and questioned-suspect state with an HMAC token, so editing browser state or forging old tool messages does not grant access to clues. Set `GAME_STATE_SECRET` to a stable random secret when deploying multiple server instances or when state must remain valid across restarts; without it, a process-local random key is used and existing state tokens expire after a restart.

## Tool schemas and logic

Each tool is created with `tool()` from `@langchain/core/tools` and a Zod input schema. Descriptions identify each capability and its canonical result. Route-specific tool sets are bound before the corresponding rule-resolution model call and checked again by `execute_tools`.

### `get_player_background`

```text
get_player_background()
```

Returns the canonical player identity, reason for the invitation, and personal stake. The conversation node invokes it for questions about the character's identity, Arthur's note, or why the character came to the manor.

### `move_to_location`

```text
move_to_location(locationId: "study" | "library" | "kitchen" | "garden")
```

Updates the current location and visited-location state after the player asks to travel. The scene card then refreshes from the public scene endpoint.

### `search_location`

```text
search_location(locationId: "study" | "library" | "kitchen" | "garden")
```

Returns the predetermined evidence hidden in a location. The server only permits searching the player's current location. Discovered clue IDs are added to game state and their public notebook descriptions are returned to the UI.

### `get_suspect_information`

```text
get_suspect_information(
  suspectId: "eleanor" | "mercer" | "thomas",
  topic: "whereabouts" | "victim" | "evidence"
)
```

Returns a suspect's canonical claim and whether it is truthful. The LLM uses this result to phrase dialogue without deciding the underlying facts itself.

### `examine_evidence`

```text
examine_evidence(evidenceId: string)
```

Returns the authoritative description and significance of a clue. The server rejects attempts to examine evidence that the player has not discovered.

### `make_skill_check`

```text
make_skill_check(difficulty: integer from 2 through 20)
```

Generates a random d20 roll in JavaScript and reports whether it meets the requested difficulty. This gives the model access to programmatic randomness instead of asking it to fabricate a roll.

The murderer, clue locations, private testimony, and evidence significance are kept in server-side game data. Client components receive only public location and suspect metadata plus clues already discovered. The accusation endpoint compares the selected suspect with the fixed solution; the LLM cannot alter the winning condition.

## Iterative engineering notes

- Kept the previous assignment's mystery mechanics and response shape so the existing UI continues to work.
- Replaced the manual Ollama tool-call loop with an LLM-selected route and explicit graph paths, shown above. After tool execution, the graph revisits the selected rule node instead of asking the router to classify the same action again.
- Kept the tools concrete and authoritative: `search_location`, `get_suspect_information`, `examine_evidence`, and optional `make_skill_check`. Game rules are applied by graph nodes; tool functions expose factual capabilities; graph state tracks this investigation; private case facts remain server-side.
- Added schema descriptions for tool arguments and server-side checks for current-room searches and evidence discovery.
- Added route allowlists at execution time and signed investigation state so the model cannot cross paths with a tool request and browser-supplied tool messages cannot grant clues.
- Changed route selection from JSON-schema structured output to a schema-validated tool call after the configured Ollama model reported that structured output was unavailable. Tightened narration to use only tool messages and removed the unused Tailwind/PostCSS pipeline; the app uses its existing plain CSS and Webpack for dev and production builds.
- Tightened narration to limit case claims to public data and current tool results, and strips `<think>` blocks before returning text to the player.
- Added a three-round cap so a model that repeatedly requests tools cannot keep one API request running indefinitely.
- The API can be sent through Postman at `POST http://localhost:3000/api/game` with JSON containing `message`, `messages`, and `state`. Verify a search by sending `message: "Search the study"`, `messages: []`, and `state: { "location": "study", "discoveredEvidence": [], "visitedLocations": ["study"], "questionedSuspects": [] }`; the response should add the study clues to `notebook` and `state.discoveredEvidence`. A Postman check returned `200 OK` in 46.82 seconds, with `broken_window` and `torn_letter` in both `notebook` and `state.discoveredEvidence`.

## How to play

1. Describe what you want to do in the single action field. You can ask to move to a named room, search your current room, speak with a named occupant, examine a discovered clue, or connect evidence.
2. Check **Your surroundings** for your current room, a short description, and nearby occupants. The scene refreshes every five seconds.
3. Read the three most recent narrator and player entries; press **Show full history** above them to open the complete conversation.

## Assignment guide

The graph diagram, node responsibilities, routes and tools, state fields, API contracts, trust boundaries, and verification steps are documented in this README.
