# Assignment: Agent Decision-Making

Most of the assignment-specific decision logic is in [`lib/game/ai/ai-decision.ts`](lib/game/ai/ai-decision.ts). It models route selection using LangGraph and named tool calls; [`ai-graphs.ts`](lib/game/ai/ai-graphs.ts) and [`ai-interface.ts`](lib/game/ai/ai-interface.ts) connect that decision to the existing game graph and model/tool calls.

## Decision graph

The separate Clef decision model is called through the OpenAI Decisions API (`POST /decisions`) and receives one typed choice question with seven valid routes: `search`, `interview`, `examine`, `deduction`, `move`, `investigate`, and `conversation`. Its route value feeds the conditional LangGraph branch. The Qwen model remains responsible for game-tool calls and final narration. A missing or invalid Clef choice raises a routing error rather than silently falling back to LLM route selection.

```mermaid
flowchart TD
    S([START]) --> C[choose_route: invoke model with decision tools]
    C -->|search| SR[search branch]
    C -->|interview| IR[interview branch]
    C -->|examine| ER[examine branch]
    C -->|deduction| DR[deduction branch]
    C -->|move| MR[move branch]
    C -->|investigate| AR[investigate branch]
    C -->|conversation| CR[conversation branch]
    C -->|invalid after retry| F[decision failure]
    SR --> E([END])
    IR --> E
    ER --> E
    DR --> E
    MR --> E
    AR --> E
    CR --> E
    F --> E
```

The decision graph receives the current action and recent conversation as structured input. Its state stores those inputs, the selected route, and the resulting `GameRoute`. Each branch returns its route to the main game graph.

## Game-graph integration

The main graph in `ai-graphs.ts` uses that route to select an existing action node. `ai-interface.ts` binds an array of route-appropriate game tools for the action model. The executor checks the requested tool against the route and game rules, invokes that tool with its arguments, and applies successful results to game state.

The selected `investigate` route is limited to one tool action per player turn and returns its outcome before the next prompt. Other routes can process up to ten tool calls per response and continue for up to three successful tool rounds. The **Investigate for me** button uses this route and increments the hint counter.

## Human review for Investigate for Me

The production graph checkpoints each run with a LangGraph `MemorySaver` and assigns the game a random thread ID. For **Investigate for Me**, the workflow prepares at least two distinct, validated lead plans and pauses with LangGraph `interrupt` before any plan executes. The player chooses a lead in a fixed bottom tray; a chosen plan can include travel followed by searching or interviewing. The API resumes the same thread with `Command({ resume })`. The thread ID is included only in the signed game state token, so a client cannot resume another game's thread by changing a request field.

`MemorySaver` is process-local. Pending reviews survive separate API requests handled by the same server process, but are lost on restart and are not shared across multiple server instances. Production deployments requiring those guarantees should replace it with a durable shared LangGraph checkpointer. LangSmith tracing and evaluation can be enabled through standard LangChain environment variables (`LANGSMITH_TRACING`, `LANGSMITH_API_KEY`, and optionally `LANGSMITH_PROJECT`); tracing remains disabled unless configured. Clef uses `DECISION_MODEL` (default `Clef`), `DECISION_BASE_URL` (defaults to `GOLEM_BASE_URL`), and `DECISION_API_KEY` (defaults to `GOLEM_API_KEY`). The OpenAI Decisions API must be enabled by the service at that base URL; the existing Qwen-compatible chat endpoint alone does not guarantee `/decisions` support. The decision request is text-based.

## Iteration and verification

Tests cover all seven route branches, missing and ambiguous decisions, sequential tool-state updates, tool limits, the one-action investigation boundary, and returned interview statements. The first full test run exposed batch-execution and call-limit mismatches; the executor and model tool-call batch were aligned, then the suite passed.

Latest verification: `npm test` (45 passed), `npm run test:e2e` (1 passed), and `npm exec tsc -- --noEmit` (passed).

The [Postman collection](postman/agentic-investigation.postman_collection.json) contains API checks for a search, an autonomous action, and the scene endpoint. Set `baseUrl` to the running app and run it in Postman or with Newman:

```bash
npx newman run postman/agentic-investigation.postman_collection.json
```
