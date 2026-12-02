"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import { MAX_CASE_BYTES, type CaseView } from "@/lib/mystery/case";

const endpoint = "/api/mystery";

async function readCase(response: Response): Promise<CaseView> {
  const body = await response.json();
  if (!response.ok) throw new Error(body.error ?? "The archive request failed.");
  return body;
}

export default function MysteryClient() {
  const [session, setSession] = useState<CaseView>();
  const [file, setFile] = useState<File>();
  const [action, setAction] = useState("");
  const [theory, setTheory] = useState("");
  const [busy, setBusy] = useState("");
  const [error, setError] = useState("");
  const transcript = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const id = window.location.hash.slice(1);
    if (!id) return;
    const controller = new AbortController();
    void fetch(`${endpoint}?id=${encodeURIComponent(id)}`, { signal: controller.signal })
      .then(readCase).then((restored) => {
        if (window.location.hash === `#${id}`) setSession(restored);
      }).catch((failure: Error) => {
        if (!controller.signal.aborted && window.location.hash === `#${id}`) setError(failure.message);
      });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (transcript.current) transcript.current.scrollTop = transcript.current.scrollHeight;
  }, [session?.turns.length, busy]);

  async function openCase(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!file || busy) return;
    setError("");
    if (!/\.txt$/i.test(file.name)) {
      setError("Choose a plain-text (.txt) file.");
      return;
    }
    if (file.size > MAX_CASE_BYTES) {
      setError("Case files must be 256 KB or smaller.");
      return;
    }
    setBusy("Indexing case evidence…");
    try {
      const opened = await readCase(await fetch(`${endpoint}?filename=${encodeURIComponent(file.name)}`, { method: "POST", headers: { "Content-Type": "text/plain; charset=utf-8" }, body: file }));
      history.replaceState(null, "", `#${opened.id}`);
      setSession(opened);
      setFile(undefined);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Couldn’t open the case.");
    } finally {
      setBusy("");
    }
  }

  async function sendTurn(command: Record<string, string>) {
    if (!session || busy) return;
    setError("");
    setBusy(command.kind === "hint" ? "Preparing leads..." : command.kind === "accuse" ? "Checking your solution..." : "Investigating...");
    try {
      const response = await fetch(endpoint, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ id: session.id, ...command }),
      });
      if (response.status === 409) {
        setSession(await readCase(await fetch(`${endpoint}?id=${session.id}`)));
      }
      setSession(await readCase(response));
      if (command.kind === "investigate") setAction("");
      if (command.kind === "accuse") setTheory("");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not complete the turn.");
    } finally {
      setBusy("");
    }
  }

  function submitTurn(event: FormEvent<HTMLFormElement>, kind: "investigate" | "accuse") {
    event.preventDefault();
    const value = kind === "investigate" ? action : theory;
    if (value.trim()) void sendTurn({ kind, action: value });
  }

  function closeCase() {
    history.replaceState(null, "", window.location.pathname + window.location.search);
    setSession(undefined);
    setAction("");
    setTheory("");
    setError("");
  }

  return (
    <main className="game-shell mystery-shell">
      <header className="masthead">
        <div className="brand"><span className="brand-mark">MA</span> Mystery Archive</div>
        {session ? <button type="button" className="mystery-link" disabled={!!busy} onClick={closeCase}>Open another case</button> : <a href="/classic">Classic case</a>}
      </header>
      {!session ? (
        <section className="mystery-upload">
          <p className="eyebrow">Interactive investigations</p>
          <h1>Open a case.</h1>
          <p>Bring a murder mystery, a missing artifact, or any fictional case. Upload the story and investigate it one lead at a time.</p>
          <form onSubmit={openCase}>
            <label htmlFor="case-file">Mystery text file (.txt)</label>
            <input id="case-file" type="file" accept=".txt,text/plain" required onChange={(event) => setFile(event.target.files?.[0])} disabled={!!busy} />
            <button className="primary-action" disabled={!!busy || !file}>Open case</button>
          </form>
          <a href="/examples/missing-meridian.txt" download>Download an example case file</a>
          {busy && <p role="status">{busy}</p>}
          {error && <p role="alert" className="mystery-error">{error}</p>}
        </section>
      ) : (
        <>
          <section className="case-heading mystery-heading">
            <p className="eyebrow">{session.solved ? "Case solved" : "Case open"}</p>
            <h1>{session.title}</h1>
          </section>
          <div className="mystery-workspace">
            <section className="mystery-transcript" aria-labelledby="transcript-heading">
              <h2 id="transcript-heading">Investigation log</h2>
              <div className="mystery-turns" ref={transcript} role="log" aria-label="Investigation messages" tabIndex={0}>
                <article className="mystery-opening">
                  <p className="eyebrow">The case</p>
                  <p>{session.briefing}</p>
                  {session.atmosphere && <details className="mystery-atmosphere"><summary>Scene setting</summary><p>{session.atmosphere}</p></details>}
                  {!session.turns.length && <p className="mystery-opening-prompt">Ask about the people, timeline, or evidence in the case.</p>}
                </article>
                {session.turns.map((turn, index) => (
                  <article key={index} className="mystery-turn">
                    <p className="eyebrow">Detective</p>
                    <p>{turn.action}</p>
                    <p className="eyebrow">Case guide</p>
                    <p>{turn.reply}</p>

                  </article>
                ))}
              </div>
              <div className="mystery-guidance">
                <button type="button" className="primary-action" disabled={!!busy || !!session.pendingInvestigation || session.solved}
                  onClick={() => void sendTurn({ kind: "hint" })}>Investigate for me</button>
                <span aria-live="polite">Hints used {session.hintsUsed ?? 0}</span>
                <button type="button" className="mystery-link" disabled={!!busy}
                  onClick={closeCase}>Start over</button>
              </div>
              {session.pendingInvestigation && (
                <section className="mystery-review" aria-labelledby="lead-heading">
                  <h3 id="lead-heading">Choose a lead to pursue</h3>
                  <p>These steps draw on details from the case. Choose one to put it into motion.</p>
                  {session.pendingInvestigation.options.map((lead) => (
                    <button key={lead.id} type="button" disabled={!!busy} onClick={() => void sendTurn({
                      kind: "approve", pendingId: session.pendingInvestigation!.id, choiceId: lead.id,
                    })}>
                      <strong>{lead.label}</strong><span>{lead.input}</span>
                    </button>
                  ))}
                  <button type="button" className="mystery-link" disabled={!!busy} onClick={() => void sendTurn({
                    kind: "cancel", pendingId: session.pendingInvestigation!.id,
                  })}>Cancel and investigate myself</button>
                </section>
              )}
              <form onSubmit={(event) => submitTurn(event, "investigate")} className="mystery-composer">
                <label htmlFor="mystery-action">What do you want to investigate?</label>
                <div>
                  <input id="mystery-action" value={action} onChange={(event) => setAction(event.target.value)} maxLength={1200} placeholder="Ask a question or follow a lead" required />
                  <button className="primary-action" disabled={!!busy || !!session.pendingInvestigation || !action.trim()}>Investigate</button>
                </div>
              </form>
              {!session.solved && (
                <form className="mystery-composer mystery-solution" onSubmit={(event) => submitTurn(event, "accuse")}>
                  <label htmlFor="theory">Ready to declare what happened?</label>
                  <div>
                    <input id="theory" value={theory} onChange={(event) => setTheory(event.target.value)} maxLength={120} placeholder="Enter a name or short answer" required />
                    <button className="primary-action" disabled={!!busy || !!session.pendingInvestigation || !theory.trim()}>Declare solution</button>
                  </div>
                </form>
              )}
              {busy && <p role="status" className="mystery-status">{busy}</p>}
              {error && <p role="alert" className="mystery-status mystery-error">{error}</p>}
            </section>
            <aside className="mystery-notebook" aria-labelledby="notebook-heading">
              <h2 id="notebook-heading">Investigation notes</h2>
              {!session.notebook.length && <p>Facts you uncover will be collected here.</p>}
              {session.notebook.map((source) => (
                <details key={source.id}>
                  <summary>{source.title}</summary>
                  <p>{source.detail}</p>
                </details>
              ))}
            </aside>
          </div>
        </>
      )}
    </main>
  );
}
