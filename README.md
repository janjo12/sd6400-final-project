# Death at Blackwood Manor

A short murder mystery in which an LLM interprets player actions and narrates the investigation, while application tools remain the authoritative source for clues, testimony, randomness, and the solution.

## Run locally

The app requires Node.js, npm, and access to the Ollama server at `http://golem:11434` over Tailscale. That server must have the `qwen3.8:27b-nvfp4` model available.

```bash
npm install
npm run dev
```

Open [http://localhost:3000](http://localhost:3000). Run `npm test` and `npm run lint` to check the project.

## How the LLM is used

The Next.js `POST /api/game` endpoint passes the current action and complete conversation history to `qwen3.8:27b-nvfp4` through the Ollama JavaScript library. Ollama is reached over Tailscale at `http://golem:11434`, and requests use `stream: false`.

Every request includes a system message that gives the model strict rules: keep narration concise, never invent case facts, use the appropriate tool for factual information, and leave the final accusation to application code. The model therefore acts as the interpretation and narrative layer rather than the source of truth.

The tool loop is:

1. Send the system prompt, conversation history, player action, and tool schemas to Ollama.
2. Inspect the assistant response for `tool_calls`.
3. Validate the requested action and execute the matching JavaScript function.
4. Append the result as a message with the `tool` role and matching `tool_name`.
5. Send the expanded history back to Ollama so it can reason over the result and narrate the outcome.
6. Preserve assistant tool calls and tool results for later turns.

The loop allows up to three consecutive tool-call rounds in one player action.

## Tool schemas and logic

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

### `get_evidence`

```text
get_evidence(evidenceId: string)
```

Returns the authoritative description and significance of a clue. The server rejects attempts to examine evidence that the player has not discovered.

### `make_skill_check`

```text
make_skill_check(difficulty: integer from 2 through 20)
```

Generates a random d20 roll in JavaScript and reports whether it meets the requested difficulty. This gives the model access to programmatic randomness instead of asking it to fabricate a roll.

The murderer, clue locations, private testimony, and evidence significance are kept in server-side game data. Client components receive only public location and suspect metadata plus clues already discovered. The accusation endpoint compares the selected suspect with the fixed solution; the LLM cannot alter the winning condition.

## How to play

1. Choose one of the four manor locations in the left panel.
2. Select **Search room** to discover evidence at the current location.
3. Select a suspect, then ask about their alibi, Arthur Blackwood, or the evidence. A short custom question can also be entered.
4. Open clues in the evidence notebook to examine their significance.
5. Use **Attempt deduction** when you want the narrator to make a difficulty-14 skill check and interpret the clues collected so far.
6. When confident, choose **Accuse suspect**, select the murderer, and submit the final accusation. An incorrect accusation ends the investigation.
