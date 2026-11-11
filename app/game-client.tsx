"use client";

import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { CASE_FILE, PLAYER_CHARACTER, PUBLIC_LOCATIONS } from "@/lib/game/case-public";
import type { GameMessage, GameState } from "@/lib/game/types";

const opener: GameMessage = { role: "assistant", content: `${PLAYER_CHARACTER.name}, you came to Blackwood Manor because Arthur sent you an urgent, unsigned note asking for a private meeting. You and Arthur were longtime friends. The note warned that someone in the household was in danger, but did not say who. You arrived shortly before 10:30 PM. Before you could meet, Arthur was found dead in his study. The storm has sealed the manor, and the three remaining occupants each have a reason to hide something. Find out what happened—and why Arthur summoned you.` };
const initialState: GameState = { location: "study", discoveredEvidence: [], visitedLocations: ["study"], questionedSuspects: [], storyDetails: [], hintsUsed: 0, suspectLocations: {}, messages: [opener] };
type Nearby = { name: string; role: string }[];
const suspects = [{ id: "eleanor", name: "Eleanor Blackwood" }, { id: "mercer", name: "Dr. Mercer" }, { id: "thomas", name: "Thomas Reed" }];
const decisionLabels: Record<string, string> = { move_to_location: "moved rooms", move_suspect_to_location: "moved a suspect", search_location: "searched a room", get_suspect_information: "questioned a suspect", examine_evidence: "examined evidence", make_skill_check: "tested a deduction", get_player_background: "checked your background", expand_story: "added story context" };

export default function GameClient() {
  const [game, setGame] = useState(initialState);
  const [action, setAction] = useState("");
  const [historyOpen, setHistoryOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [accusation, setAccusation] = useState("");
  const [outcome, setOutcome] = useState<{ title: string; message: string } | null>(null);
  const [sceneRefreshKey, setSceneRefreshKey] = useState(0);
  const sceneRequestId = useRef(0);
  const [agentDecisions, setAgentDecisions] = useState<string[]>([]);
  const [approvalPrompt, setApprovalPrompt] = useState<{ kind: string; prompt: string; options: { choiceId: string; label: string; detail: string }[] } | null>(null);
  const [scene, setScene] = useState<{ id: string; name: string; summary: string; nearby: Nearby; updatedAt: string } | null>(null);
  const location = PUBLIC_LOCATIONS.find(({ id }) => id === game.location) ?? PUBLIC_LOCATIONS[0];

  const refreshScene = useCallback(async () => {
    const requestId = ++sceneRequestId.current;
    try {
      const query = new URLSearchParams({ location: game.location });
      if (game.stateToken) query.set("stateToken", game.stateToken);
      const response = await fetch(`/api/game/scene?${query}`, { cache: "no-store" });
      if (response.ok) {
        const freshScene = await response.json();
        if (requestId === sceneRequestId.current && freshScene.id === game.location) setScene(freshScene);
      }
    } catch { /* keep the last scene visible during a transient refresh failure */ }
  }, [game.location, game.stateToken]);

  useEffect(() => {
    void refreshScene();
    const timer = window.setInterval(() => void refreshScene(), 5000);
    return () => window.clearInterval(timer);
  }, [refreshScene, sceneRefreshKey]);

  async function act(event: FormEvent) {
    event.preventDefault();
    const message = action.trim();
    setAction("");
    await sendAction(message);
  }

  async function sendAction(message: string, resume?: { threadId: string; choiceId: string }) {
    if (!message || busy || outcome) return;
    setBusy(true);
    setAgentDecisions([]);
    try {
      const response = await fetch("/api/game", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message, messages: game.messages, state: game, ...(resume ? { resume } : {}) }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      setGame({ ...game, ...data.state, hintsUsed: data.state.hintsUsed ?? game.hintsUsed, messages: data.messages });
      setAgentDecisions(Array.isArray(data.agentDecisions) ? data.agentDecisions as string[] : []);
      setApprovalPrompt(data.interrupted ? data.approvalPrompt : null);
      if (data.scene) setScene(data.scene);
      else if (data.state.location !== game.location) setScene(null);
      setSceneRefreshKey((key) => key + 1);
    } catch (error) {
      setGame((current) => ({ ...current, messages: [...current.messages, { role: "user", content: message }, { role: "assistant", content: error instanceof Error ? error.message : "The case file is unavailable." }] }));
    } finally { setBusy(false); }
  }

  async function accuse() {
    if (!accusation || busy || outcome) return;
    setBusy(true);
    try {
      const response = await fetch("/api/game/accuse", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ suspectId: accusation, stateToken: game.stateToken }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      setOutcome(data);
    } catch (error) {
      setOutcome({ title: "Accusation unavailable", message: error instanceof Error ? error.message : "Try the accusation again." });
    } finally { setBusy(false); }
  }

  const entries = game.messages.filter((entry) => entry.role !== "tool" && entry.content);
  const visibleEntries = historyOpen ? entries : entries.slice(-3);
  const nearby = scene?.nearby ?? [];

  return <main className="game-shell">
    <header className="masthead"><div className="brand"><span className="brand-mark">BM</span><span>Blackwood Manor</span></div><div className="case-state"><span className="pulse"/>{outcome?.title ?? "Investigation active"}</div></header>
    <section className="case-heading"><p className="eyebrow">Case 04 / Active investigation</p><h1>{CASE_FILE.title}</h1><p>{CASE_FILE.victim} · {CASE_FILE.timeOfDeath}</p><p className="character-intro">You are <strong>{PLAYER_CHARACTER.name}</strong>, Arthur’s longtime friend. His urgent note brought you here tonight.</p></section>
    <section className="player-layout" aria-label="Investigation" data-testid="player-layout">
      <section className="scene-card" aria-live="polite">
        <div className="scene-heading"><div><p className="section-label">Your surroundings</p><h2>{scene?.name ?? location.name}</h2></div><span className="live-mark"><i/> LIVE</span></div>
        <p className="scene-description">{scene?.summary ?? location.summary}</p>
        <div className="nearby"><p className="section-label">Nearby</p>{scene ? nearby.length ? <ul>{nearby.map((person) => <li key={person.name}><strong>{person.name}</strong><span>{person.role}</span></li>)}</ul> : <p className="empty-nearby">No one is nearby.</p> : <p className="empty-nearby">Checking current occupants…</p>}</div>
        <p className="updated-at">{scene ? `Updated ${new Date(scene.updatedAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}` : "Updating scene…"}</p>
      </section>
      <section className="play-area">
        <div className="history-bar"><span className="section-label">The investigation · {entries.length} entries</span></div>
        <div className="history-panel">
          <button type="button" className="history-toggle" aria-expanded={historyOpen} aria-controls="history-list" onClick={() => setHistoryOpen((open) => !open)}>
            <span aria-hidden="true">{historyOpen ? "⌄" : "⌃"}</span>{historyOpen ? "Show recent" : "Show full history"}
          </button>
          <div id="history-list" className="history-list" aria-live="polite" data-testid="history-list">
            {visibleEntries.map((entry, index) => <article className={`message ${entry.role}`} key={`${index}-${entry.role}`}><span className="speaker">{entry.role === "user" ? "You" : "Narrator"}</span><p>{entry.content}</p></article>)}
          </div>
        </div>
        {outcome ? <section className="game-outcome" role="status"><h2>{outcome.title}</h2><p>{outcome.message}</p></section> : <>
          <form onSubmit={act} className="composer"><label htmlFor="action">What do you want to do?</label><div><input id="action" maxLength={500} value={action} onChange={(event) => setAction(event.target.value)} placeholder="Describe your action…" autoComplete="off" disabled={busy || Boolean(approvalPrompt)}/><button disabled={busy || Boolean(approvalPrompt) || !action.trim()}>{busy ? "Working…" : "Do"}</button></div></form>
          <div className="game-actions"><div><button type="button" className="autonomous-action" onClick={() => void sendAction("Investigate the case autonomously. Choose and perform the next useful steps toward solving it.")} disabled={busy || Boolean(approvalPrompt)}>Investigate for me</button></div><span>{game.hintsUsed} {game.hintsUsed === 1 ? "hint" : "hints"} used</span></div>
          {approvalPrompt && <section className="approval-card" aria-live="polite" aria-label="Choose an investigation lead"><div className="approval-heading"><div><p className="section-label">Your move</p><h3>Choose a lead</h3></div><p>{approvalPrompt.prompt}</p></div><div className="approval-options">{approvalPrompt.options.map((option, index) => <button className="approval-option" type="button" key={option.choiceId} onClick={() => void sendAction("Resume investigation", { threadId: game.threadId!, choiceId: option.choiceId })} disabled={busy || !game.threadId}><span className="option-number">0{index + 1}</span><span className="option-copy"><strong>{option.label}</strong><small>{option.detail}</small></span><span className="option-arrow" aria-hidden="true">↗</span></button>)}</div></section>}
          {agentDecisions.length > 0 && <p className="agent-decisions" aria-live="polite">Agent actions: {agentDecisions.map((decision) => decisionLabels[decision] ?? decision.replaceAll("_", " ")).join(" · ")}</p>}
          <section className="accusation-panel"><label htmlFor="accusation">Ready to make an accusation?</label><div><select id="accusation" value={accusation} onChange={(event) => setAccusation(event.target.value)} disabled={busy || Boolean(approvalPrompt)}><option value="">Choose a suspect…</option>{suspects.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}</select><button type="button" onClick={() => void accuse()} disabled={!accusation || busy || Boolean(approvalPrompt)}>Accuse</button></div></section>
        </>}
      </section>
    </section>
  </main>;
}
