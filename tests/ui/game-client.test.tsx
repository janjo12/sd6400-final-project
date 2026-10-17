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
    await waitFor(() => expect(screen.getByText("Dr. Mercer")).toBeTruthy());
    expect(screen.getByRole("textbox", { name: "What do you want to do?" })).toBeTruthy();
    expect(screen.getByTestId("history-list").textContent).toMatch(/urgent, unsigned note/);
    expect(screen.getByRole("button", { name: /Show full history/ }).getAttribute("aria-expanded")).toBe("false");
    expect(container.querySelectorAll(".composer input")).toHaveLength(1);
    expect(container.querySelectorAll(".composer button")).toHaveLength(1);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith("/api/game/scene?location=study", { cache: "no-store" }));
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
