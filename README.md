# Assignment: Agent Decision-Making

Most of the assignment-specific decision logic is in [`lib/game/ai/ai-decision.ts`](lib/game/ai/ai-decision.ts). It models route selection using LangGraph and named tool calls; [`ai-graphs.ts`](lib/game/ai/ai-graphs.ts) and [`ai-interface.ts`](lib/game/ai/ai-interface.ts) connect that decision to the existing game graph and model/tool calls.

## Decision graph

The model is bound to seven no-argument decision tools: `search`, `interview`, `examine`, `deduction`, `move`, `investigate`, and `conversation`. It must select exactly one. A conditional routing function reads the requested tool name and follows the matching edge. Missing, invalid, or multiple choices trigger one retry; a second invalid choice raises a routing error.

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

The decision graph receives the current action and prior conversation. Its state stores those inputs, the selected tool-call names, and the resulting `GameRoute`. Each branch returns its route to the main game graph.

## Game-graph integration

The main graph in `ai-graphs.ts` uses that route to select an existing action node. `ai-interface.ts` binds an array of route-appropriate game tools for the action model. The executor checks the requested tool against the route and game rules, invokes that tool with its arguments, and applies successful results to game state.

The selected `investigate` route is limited to one tool action per player turn and returns its outcome before the next prompt. Other routes can process up to ten tool calls per response and continue for up to three successful tool rounds. The **Investigate for me** button uses this route and increments the hint counter.

## Iteration and verification

Tests cover all seven route branches, missing and ambiguous decisions, sequential tool-state updates, tool limits, the one-action investigation boundary, and returned interview statements. The first full test run exposed batch-execution and call-limit mismatches; the executor and model tool-call batch were aligned, then the suite passed.

Latest verification: `npm test` (45 passed), `npm run test:e2e` (1 passed), and `npm exec tsc -- --noEmit` (passed).

The [Postman collection](postman/agentic-investigation.postman_collection.json) contains API checks for a search, an autonomous action, and the scene endpoint. Set `baseUrl` to the running app and run it in Postman or with Newman:

```bash
npx newman run postman/agentic-investigation.postman_collection.json
```
