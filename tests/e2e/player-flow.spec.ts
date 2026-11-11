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

  await page.goto("/");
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
