import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import GameClient from "@/app/game-client";

describe("player screen", () => {
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("renders a compact scene card, the recent history, and one action field", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).startsWith("/api/game/scene")) return Response.json({ id: "study", name: "The Study", summary: "A broken window overlooks the desk.", nearby: [{ name: "Dr. Mercer", role: "Family physician" }], updatedAt: "2026-01-01T12:00:00.000Z" });
      throw new Error("Unexpected request");
    });
    vi.stubGlobal("fetch", fetchMock);

    const { container } = render(<GameClient />);
    expect(screen.getByRole("heading", { name: "The Study" })).toBeTruthy();
    expect(screen.getAllByText(/Detective Inspector Rowan Vale/)).toHaveLength(2);
    expect(screen.getByText(/urgent note brought you here tonight/)).toBeTruthy();
    await waitFor(() => expect(screen.getByText("A broken window overlooks the desk.")).toBeTruthy());
    await waitFor(() => expect(screen.getAllByText("Dr. Mercer").length).toBeGreaterThan(0));
    expect(screen.getByRole("textbox", { name: "What do you want to do?" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Get a Hint" })).toBeNull();
    expect(screen.getByRole("button", { name: "Investigate for me" })).toBeTruthy();
    expect(screen.getByRole("combobox", { name: "Ready to make an accusation?" })).toBeTruthy();
    expect(screen.getByTestId("history-list").textContent).toMatch(/urgent, unsigned note/);
    expect(screen.getByRole("button", { name: /Show full history/ }).getAttribute("aria-expanded")).toBe("false");
    expect(container.querySelectorAll(".composer input")).toHaveLength(1);
    expect(container.querySelectorAll(".composer button")).toHaveLength(1);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/game/scene?location=study", { cache: "no-store" }));
  });

  it("counts Investigate for Me as a hint", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).startsWith("/api/game/scene")) return Response.json({ id: "study", name: "The Study", summary: "The murder scene.", nearby: [], updatedAt: "2026-01-01T12:00:00.000Z" });
      expect(String(input)).toBe("/api/game");
      expect(JSON.parse(String(init?.body)).message).toContain("Investigate the case autonomously");
      return Response.json({ state: { location: "study", discoveredEvidence: [], visitedLocations: ["study"], questionedSuspects: [], storyDetails: [], hintsUsed: 1 }, messages: [{ role: "assistant", content: "Try searching the study." }] });
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<GameClient />);

    fireEvent.click(screen.getByRole("button", { name: "Investigate for me" }));
    await waitFor(() => expect(screen.getByText("1 hint used")).toBeTruthy());
    expect(screen.getByText("Try searching the study.")).toBeTruthy();
  });

  it("refreshes the current room roster after a turn using the new signed state", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith("/api/game/scene")) {
        if (url.includes("stateToken=signed-next")) return Response.json({ id: "study", name: "The Study", summary: "The murder scene.", nearby: [{ name: "Eleanor Blackwood", role: "Victim's daughter" }, { name: "Dr. Mercer", role: "Family physician" }], updatedAt: "2026-01-01T12:00:01.000Z" });
        return Response.json({ id: "study", name: "The Study", summary: "The murder scene.", nearby: [{ name: "Dr. Mercer", role: "Family physician" }], updatedAt: "2026-01-01T12:00:00.000Z" });
      }
      expect(url).toBe("/api/game");
      expect(JSON.parse(String(init?.body)).message).toBe("Have Eleanor join me in the study");
      return Response.json({ state: { location: "study", discoveredEvidence: [], visitedLocations: ["study"], questionedSuspects: [], storyDetails: [], hintsUsed: 0, suspectLocations: { eleanor: "study", mercer: "study", thomas: "kitchen" }, stateToken: "signed-next" }, messages: [{ role: "assistant", content: "Eleanor joins you in the study." }] });
    });
    vi.stubGlobal("fetch", fetchMock);
    render(<GameClient />);
    fireEvent.change(screen.getByRole("textbox", { name: "What do you want to do?" }), { target: { value: "Have Eleanor join me in the study" } });
    fireEvent.click(screen.getByRole("button", { name: "Do" }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/game/scene?location=study&stateToken=signed-next", { cache: "no-store" }));
    expect(screen.getAllByText("Eleanor Blackwood").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Dr. Mercer").length).toBeGreaterThan(0);
  });

  it("shows previous turns on demand and submits the next action", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).startsWith("/api/game/scene")) return Response.json({ id: "study", name: "The Study", summary: "The murder scene.", nearby: [], updatedAt: "2026-01-01T12:00:00.000Z" });
      expect(String(input)).toBe("/api/game");
      expect(JSON.parse(String(init?.body)).message).toBe("Search this room");
      return Response.json({ state: { location: "study", discoveredEvidence: [], visitedLocations: ["study"], questionedSuspects: [] }, messages: [
        { role: "assistant", content: "Arthur Blackwood is dead beside his study desk. One of the manor’s remaining occupants is lying." },
        { role: "user", content: "Search this room" },
        { role: "assistant", content: "You find a torn letter." },
      ] });
    });
    vi.stubGlobal("fetch", fetchMock);

    render(<GameClient />);
    fireEvent.click(screen.getByRole("button", { name: /Show full history/ }));
    expect(screen.getByText(/Arthur’s longtime friend/)).toBeTruthy();
    const textbox = screen.getByRole("textbox", { name: "What do you want to do?" });
    fireEvent.change(textbox, { target: { value: "Search this room" } });
    fireEvent.click(screen.getByRole("button", { name: "Do" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/game", expect.any(Object)));
    fireEvent.click(screen.getByRole("button", { name: /Show recent/ }));
    expect(screen.getAllByText(/Arthur’s longtime friend/)).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: /Show full history/ }));
    expect(screen.getByText("You find a torn letter.")).toBeTruthy();
  });

  it("keeps the previous scene visible when refresh fails", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("offline"); }));
    const { unmount } = render(<GameClient />);
    expect(within(screen.getByTestId("player-layout")).getByRole("heading", { name: "The Study" })).toBeTruthy();
    expect(screen.getByText("The murder scene. Arthur lies beside his desk beneath a broken window.")).toBeTruthy();
    expect(screen.getByText("Updating scene…")).toBeTruthy();
    unmount();
  });
});
