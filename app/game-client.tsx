"use client";

import { type FormEvent, useCallback, useEffect, useState } from "react";
import { CASE_FILE, PLAYER_CHARACTER, PUBLIC_LOCATIONS } from "@/lib/game/case-public";
import type { GameMessage, GameState } from "@/lib/game/types";

const opener: GameMessage = { role: "assistant", content: `${PLAYER_CHARACTER.name}, you came to Blackwood Manor because Arthur sent you an urgent, unsigned note asking for a private meeting. You and Arthur were longtime friends. The note warned that someone in the household was in danger, but did not say who. You arrived shortly before 10:30 PM. Before you could meet, Arthur was found dead in his study. The storm has sealed the manor, and the three remaining occupants each have a reason to hide something. Find out what happened—and why Arthur summoned you.` };
const initialState: GameState = { location: "study", discoveredEvidence: [], visitedLocations: ["study"], questionedSuspects: [], storyDetails: [], messages: [opener] };
type Nearby = { name: string; role: string }[];

export default function GameClient() {
  const [game, setGame] = useState(initialState);
  const [action, setAction] = useState("");
  const [historyOpen, setHistoryOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [scene, setScene] = useState<{ id: string; name: string; summary: string; nearby: Nearby; updatedAt: string } | null>(null);
  const location = PUBLIC_LOCATIONS.find(({ id }) => id === game.location) ?? PUBLIC_LOCATIONS[0];

  const refreshScene = useCallback(async () => {
    try {
      const response = await fetch(`/api/game/scene?location=${encodeURIComponent(game.location)}`, { cache: "no-store" });
      if (response.ok) setScene(await response.json());
    } catch { /* keep the last scene visible during a transient refresh failure */ }
  }, [game.location]);

  useEffect(() => {
    void refreshScene();
    const timer = window.setInterval(() => void refreshScene(), 5000);
    return () => window.clearInterval(timer);
  }, [refreshScene]);

  async function act(event: FormEvent) {
    event.preventDefault();
    const message = action.trim();
    if (!message || busy) return;
    setAction("");
    setBusy(true);
    try {
      const response = await fetch("/api/game", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message, messages: game.messages, state: game }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      setGame({ ...data.state, messages: data.messages });
      if (data.state.location !== game.location) setScene(null);
    } catch (error) {
      setGame((current) => ({ ...current, messages: [...current.messages, { role: "user", content: message }, { role: "assistant", content: error instanceof Error ? error.message : "The case file is unavailable." }] }));
    } finally { setBusy(false); }
  }

  const entries = game.messages.filter((entry) => entry.role !== "tool" && entry.content);
  const visibleEntries = historyOpen ? entries : entries.slice(-3);
  const nearby = scene?.nearby ?? location.people.map((id) => ({ name: id, role: "At this location" }));

  return <main className="game-shell">
    <header className="masthead"><div className="brand"><span className="brand-mark">BM</span><span>Blackwood Manor</span></div><div className="case-state"><span className="pulse"/>Investigation active</div></header>
    <section className="case-heading"><p className="eyebrow">Case 04 / Active investigation</p><h1>{CASE_FILE.title}</h1><p>{CASE_FILE.victim} · {CASE_FILE.timeOfDeath}</p><p className="character-intro">You are <strong>{PLAYER_CHARACTER.name}</strong>, Arthur’s longtime friend. His urgent note brought you here tonight.</p></section>
    <section className="player-layout" aria-label="Investigation" data-testid="player-layout">
      <section className="scene-card" aria-live="polite">
        <div className="scene-heading"><div><p className="section-label">Your surroundings</p><h2>{scene?.name ?? location.name}</h2></div><span className="live-mark"><i/> LIVE</span></div>
        <p className="scene-description">{scene?.summary ?? location.summary}</p>
        <div className="nearby"><p className="section-label">Nearby</p>{nearby.length ? <ul>{nearby.map((person) => <li key={person.name}><strong>{person.name}</strong><span>{person.role}</span></li>)}</ul> : <p className="empty-nearby">No one is nearby.</p>}</div>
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
        <form onSubmit={act} className="composer"><label htmlFor="action">What do you want to do?</label><div><input id="action" maxLength={500} value={action} onChange={(event) => setAction(event.target.value)} placeholder="Describe your action…" autoComplete="off"/><button disabled={busy || !action.trim()}>{busy ? "Working…" : "Do"}</button></div></form>
      </section>
    </section>
  </main>;
}
