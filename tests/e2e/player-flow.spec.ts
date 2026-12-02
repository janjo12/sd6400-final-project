import { expect, test } from "@playwright/test";

test("player can inspect surroundings, send an action, and reveal the chat history", async ({ page }) => {
  await page.route("**/api/game", async (route) => {
    const request = route.request().postDataJSON();
    expect(request.message).toBe("Search the study");
    await route.fulfill({ json: {
      reply: "You find a torn will draft.",
      notebook: [],
      state: { location: "study", discoveredEvidence: ["torn_letter"], visitedLocations: ["study"], questionedSuspects: [] },
      messages: [
        { role: "assistant", content: "Arthur Blackwood is dead beside his study desk. One of the manor’s remaining occupants is lying." },
        { role: "user", content: "Search the study" },
        { role: "assistant", content: "You find a torn will draft." },
      ],
    } });
  });

  await page.goto("/classic");
  await expect(page.getByRole("heading", { name: "The Study" })).toBeVisible();
  await expect(page.getByText(/urgent note brought you here tonight/)).toBeVisible();
  await expect(page.getByTestId("player-layout").locator(".nearby li strong", { hasText: "Dr. Mercer" })).toBeVisible();
  await expect(page.getByTestId("history-list")).toContainText(/urgent, unsigned note/);
  await expect(page.getByRole("button", { name: /Show full history/ })).toHaveAttribute("aria-expanded", "false");

  await page.getByRole("textbox", { name: "What do you want to do?" }).fill("Search the study");
  await page.getByRole("button", { name: "Do" }).click();
  await expect(page.getByRole("button", { name: /Show full history/ })).toBeVisible();
  await page.getByRole("button", { name: /Show full history/ }).click();
  await expect(page.getByTestId("history-list")).toContainText("Search the study");
  await expect(page.getByTestId("history-list")).toContainText("You find a torn will draft.");
});


test("uploads a mystery, opens its evidence, and restores the case", async ({ page }) => {
  const id = "01234567890123456789012345678901";
  const source = { id: "E1.1", title: "Maintenance record", kind: "record", text: "The lights went out at 19:10." };
  let session = {
    id, title: "Missing map", briefing: "A map vanished.", canAccuse: false, solved: false,
    notebook: [] as { id: string; title: string; detail: string }[],
    turns: [] as { action: string; reply: string }[],
  };
  await page.route("**/api/mystery**", async (route) => {
    const request = route.request();
    if (request.method() === "POST") {
      expect(request.postData()).toBe("# Missing map\n\n" + source.text);
      expect(request.headers()["content-type"]).toContain("text/plain");
      return route.fulfill({ status: 201, json: session });
    }
    if (request.method() === "PATCH") {
      expect(request.postDataJSON()).toEqual({ id, kind: "investigate", action: "When did the lights go out?" });
      session = { ...session, notebook: [{ id: "note-1", title: request.postDataJSON().action, detail: "A clock stopped at 19:10." }], turns: [{ action: request.postDataJSON().action, reply: "At 19:10." }] };
    }
    return route.fulfill({ json: session });
  });

  await page.goto("/");
  await page.getByLabel("Mystery text file (.txt)").setInputFiles({
    name: "case.txt",
    mimeType: "text/plain",
    buffer: Buffer.from("# Missing map\n\n" + source.text),
  });
  await page.getByRole("button", { name: "Open case" }).click();
  await expect(page.getByRole("heading", { name: "Missing map" })).toBeVisible();
  await expect(page.getByText("Opening briefing")).toBeVisible();
  await expect(page.getByText("A map vanished.", { exact: true })).toBeVisible();
  await page.getByLabel("What do you want to investigate?").fill("When did the lights go out?");
  await page.getByRole("button", { name: "Investigate", exact: true }).click();
  await expect(page.getByRole("log", { name: "Investigation messages" }).getByText("When did the lights go out?")).toBeVisible();
  await expect(page.locator(".mystery-notebook").getByText("When did the lights go out?")).toBeVisible();
  await page.locator(".mystery-notebook summary").getByText("When did the lights go out?").click();
  await expect(page.locator(".mystery-notebook").getByText("A clock stopped at 19:10.")).toBeVisible();
  await page.reload();
  await expect(page.getByText("At 19:10.", { exact: true })).toBeVisible();
});

test("players can declare a solution, retry, and restore the solved case", async ({ page }) => {
  const id = "01234567890123456789012345678901";
  const session: import("../../lib/mystery/case").CaseView = {
    id, title: "Missing map", briefing: "A map vanished.", atmosphere: "", canAccuse: true, solved: false,
    hintsUsed: 0, pendingInvestigation: null, turns: [], notebook: [],
  };
  await page.route("**/api/mystery**", async (route) => {
    if (route.request().method() === "PATCH") {
      const action = session.turns.length ? "The caretaker" : "The guard";
      expect(route.request().postDataJSON()).toEqual({ id, kind: "accuse", action });
      session.solved = action === "The caretaker";
      session.turns.push({ action, reply: session.solved ? "The caretaker hid the map." : "Try again." });
    }
    await route.fulfill({ json: session });
  });

  await page.goto(`/#${id}`);
  const answer = page.getByLabel("Ready to solve the case?");
  const declare = page.getByRole("button", { name: "Declare solution" });
  await expect(declare).toBeDisabled();
  await answer.fill("The guard");
  await declare.click();
  await expect(page.getByRole("log")).toContainText("Try again.");
  await expect(answer).toBeEmpty();
  await answer.fill("The caretaker");
  await declare.click();
  await expect(page.getByText("Case solved", { exact: true })).toBeVisible();
  await expect(declare).toHaveCount(0);
  await page.reload();
  await expect(page.getByText("Case solved", { exact: true })).toBeVisible();
  await expect(page.getByRole("log")).toContainText("The caretaker hid the map.");
});

test("guided investigation waits for approval and restores its hint count", async ({ page }) => {
  const id = "01234567890123456789012345678901";
  const pendingId = "00000000-0000-4000-8000-000000000001";
  const choiceId = "00000000-0000-4000-8000-000000000002";
  const secondChoice = "00000000-0000-4000-8000-000000000003";
  let approvals = 0;
  let session: import("../../lib/mystery/case").CaseView = {
    id, title: "Missing map", briefing: "A map vanished.", atmosphere: "", canAccuse: false, solved: false,
    hintsUsed: 0, pendingInvestigation: null, turns: [], notebook: [],
  };
  await page.route("**/api/mystery**", async (route) => {
    if (route.request().method() === "PATCH") {
      const body = route.request().postDataJSON();
      if (body.kind === "hint") {
        session = { ...session, hintsUsed: 1, pendingInvestigation: {
          id: pendingId, route: "search",
          options: [
            { id: choiceId, label: "Check the clock", input: "When did the clock stop?", tool: "search_case" },
            { id: secondChoice, label: "Ask a witness", input: "Who saw the clock?", tool: "search_case" },
          ],
        } };
      } else {
        expect(body).toEqual({ id, kind: "approve", pendingId, choiceId });
        approvals++;
        session = { ...session, pendingInvestigation: null, notebook: [{ id: "note-1", title: "When did the clock stop?", detail: "The clock stopped at midnight." }], turns: [
          { action: "Investigate for me - When did the clock stop?", reply: "At midnight." },
        ] };
      }
    }
    return route.fulfill({ json: session });
  });
  await page.goto("/#" + id);
  await page.getByRole("button", { name: "Investigate for me", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Choose a lead to pursue" })).toBeVisible();
  await expect(page.getByText("Hints used 1")).toBeVisible();
  expect(approvals).toBe(0);
  await page.reload();
  await expect(page.getByRole("heading", { name: "Choose a lead to pursue" })).toBeVisible();
  await page.getByRole("button", { name: /Check the clock/ }).click();
  await expect(page.getByText("At midnight.", { exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "Choose a lead to pursue" })).toHaveCount(0);
  await expect(page.getByText("Hints used 1")).toBeVisible();
  expect(approvals).toBe(1);
});
