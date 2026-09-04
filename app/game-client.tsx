"use client";

import { type FormEvent, useState } from "react";
import { CASE_FILE, EVIDENCE_COUNT, PUBLIC_LOCATIONS as LOCATIONS, PUBLIC_SUSPECTS as SUSPECTS, type NotebookEvidence } from "@/lib/game/case-public";
import type { GameMessage, GameState } from "@/lib/game/types";

const opener: GameMessage = { role: "assistant", content: "Arthur Blackwood is dead beside his study desk. The storm has sealed the manor, and one of its three remaining occupants is lying." };
const initialState: GameState = { location: "study", discoveredEvidence: [], visitedLocations: ["study"], questionedSuspects: [], messages: [opener] };

export default function GameClient() {
  const [game, setGame] = useState(initialState);
  const [question, setQuestion] = useState("");
  const [selectedSuspect, setSelectedSuspect] = useState("mercer");
  const [accusing, setAccusing] = useState(false);
  const [ending, setEnding] = useState<{ title: string; message: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [notebook, setNotebook] = useState<NotebookEvidence[]>([]);
  const currentLocation = LOCATIONS.find(({ id }) => id === game.location) ?? LOCATIONS[0];

  async function act(message: string) {
    if (busy) return;
    setBusy(true);
    try {
      const response = await fetch("/api/game", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ message, messages: game.messages, state: game }) });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error);
      setNotebook(data.notebook);
      setGame({ ...data.state, messages: data.messages });
    } catch (error) {
      setGame((current) => ({ ...current, messages: [...current.messages, { role: "assistant", content: error instanceof Error ? error.message : "The case file is unavailable." }] }));
    } finally { setBusy(false); }
  }

  function move(locationId: string) {
    const next = LOCATIONS.find(({ id }) => id === locationId);
    if (!next || busy) return;
    setGame((current) => ({ ...current, location: locationId, visitedLocations: [...new Set([...current.visitedLocations, locationId])], messages: [...current.messages, { role: "assistant", content: `You enter ${next.name}. ${next.summary}` }] }));
  }

  function ask(event: FormEvent) { event.preventDefault(); const clean = question.trim(); if (!clean) return; const suspect = SUSPECTS.find(({ id }) => id === selectedSuspect)!; setQuestion(""); void act(`Question ${suspect.name}: ${clean}`); }
  async function accuse() { const response = await fetch("/api/game/accuse", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ suspectId: selectedSuspect }) }); setEnding(await response.json()); setAccusing(false); }

  return <main className="game-shell">
    <header className="masthead"><div className="brand"><span className="brand-mark">BM</span><span>Blackwood Manor</span></div><div className="case-state"><span className="pulse"/>Evidence {notebook.length} / {EVIDENCE_COUNT}</div></header>
    <section className="case-heading"><p className="eyebrow">Case 04 / Active investigation</p><h1>{CASE_FILE.title}</h1><p>{CASE_FILE.victim} · {CASE_FILE.timeOfDeath}</p></section>
    <div className="case-grid">
      <aside className="case-panel"><section><p className="section-label">Locations</p>{LOCATIONS.map((place) => <button className={`nav-item ${place.id === game.location ? "active" : ""}`} key={place.id} onClick={() => move(place.id)}><span>{place.id === game.location ? "●" : "○"}</span><strong>{place.name}</strong></button>)}</section>
      <section><p className="section-label">Suspects</p>{SUSPECTS.map((suspect, index) => <button key={suspect.id} className={`suspect ${suspect.id === selectedSuspect ? "selected" : ""}`} onClick={() => setSelectedSuspect(suspect.id)}><span className="portrait">{String(index + 1).padStart(2,"0")}</span><span><strong>{suspect.name}</strong><small>{suspect.role}</small></span></button>)}</section></aside>
      <section className="transcript"><div className="transcript-top"><span>{currentLocation.name}</span><span>Scene {LOCATIONS.findIndex(({id}) => id === currentLocation.id)+1} / 4</span></div><div className="scene"><p>{currentLocation.summary}</p><button className="primary-action" onClick={() => void act(`Search ${currentLocation.name} for evidence.`)} disabled={busy}>{busy ? "Searching…" : "Search room"}</button></div>
      <div className="messages" aria-live="polite">{game.messages.filter((entry) => entry.role !== "tool" && entry.content).slice(-4).map((entry,index) => <article className={`message ${entry.role}`} key={index}><span className="speaker">{entry.role === "user" ? "Action" : "Narrator"}</span><p>{entry.content}</p></article>)}</div>
      <form onSubmit={ask} className="composer"><label htmlFor="question">Question {SUSPECTS.find(({id}) => id === selectedSuspect)?.name}</label><div className="topics">{["their alibi","Arthur Blackwood","the evidence"].map((topic) => <button type="button" key={topic} onClick={() => void act(`Question ${SUSPECTS.find(({id}) => id === selectedSuspect)?.name} about ${topic}.`)}>{topic}</button>)}<button type="button" onClick={() => void act("Attempt a difficult deduction from the clues discovered so far. Make a skill check with difficulty 14 before narrating the result.")}>attempt deduction</button></div><div><input id="question" maxLength={160} value={question} onChange={(event) => setQuestion(event.target.value)} placeholder="Or ask your own question…"/><button disabled={busy || !question.trim()}>Ask</button></div></form></section>
      <aside className="brief-panel"><p className="section-label">Evidence notebook</p><div className="notebook">{notebook.length ? notebook.map((item) => <button key={item.id} onClick={() => void act(`Examine the ${item.name}.`)}><strong>{item.name}</strong><small>{item.description}</small></button>) : <p>Search rooms to collect clues.</p>}</div><button className="accuse" onClick={() => setAccusing(true)}>Accuse suspect</button></aside>
    </div>
    {(accusing || ending) && <div className="modal-backdrop"><section className="modal">{ending ? <><p className="eyebrow">Investigation closed</p><h2>{ending.title}</h2><p>{ending.message}</p><button className="primary-action" onClick={() => window.location.reload()}>Start over</button></> : <><p className="eyebrow">Final decision</p><h2>Who murdered Arthur Blackwood?</h2>{SUSPECTS.map((suspect) => <label key={suspect.id}><input type="radio" name="accused" checked={selectedSuspect === suspect.id} onChange={() => setSelectedSuspect(suspect.id)}/>{suspect.name}</label>)}<button className="accuse" onClick={() => void accuse()}>Make accusation</button><button className="modal-cancel" onClick={() => setAccusing(false)}>Return to case</button></>}</section></div>}
  </main>;
}
