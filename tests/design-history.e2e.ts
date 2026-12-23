import { DatabaseSync } from "node:sqlite";
import { test as base } from "@e2e-dev/web";
import { expect } from "e2e";
import { transaction } from "../src/lib/sqlite.server";
import { prependDesigns } from "../src/lib/migrations/rooms";

// Give the isolated E2E server a long history without making paid requests.
function seedHistory(roomId: string) {
  using db = new DatabaseSync(".data/e2e/roomform.sqlite");
  transaction(db, () => {
    const row = db.prepare("SELECT seq, owner FROM studio_rooms WHERE id=?").get(roomId)!;
    const key = `${row.owner}${roomId}/preview.png`;
    const png = Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQMBAgKsxO8AAAAASUVORK5CYII=",
      "base64",
    );
    db.prepare("INSERT INTO objects VALUES (?,?,?)").run(key, png, "image/png");
    prependDesigns(
      db,
      Number(row.seq),
      Array.from({ length: 100 }, (_, i) => ({
        id: crypto.randomUUID(),
        key,
        previewKey: key,
        prompt: "",
        baseId: "",
        createdAt: "2025-01-01",
        starred: i === 0 || i === 99,
        ...(i === 99 && {
          plan: "Keep the fireplace clear",
          generation: { model: "Original render", quality: "medium" as const, size: "1536x1024" },
        }),
      })),
    );
  });
}

const test = base.extend<{ roomId: string }>({
  roomId: async ({ app }, use) => {
    const url = app.baseUrl + "/api/rooms";
    const headers = { origin: app.baseUrl, "content-type": "application/json" };
    const response = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "Design history" }),
    });
    if (!response.ok) throw new Error("Could not create the test room");
    const { id } = await response.json();
    await use(id);
    const deleted = await fetch(url, {
      method: "DELETE",
      headers,
      body: JSON.stringify({ roomId: id }),
    });
    if (!deleted.ok) throw new Error("Could not remove the test room");
  },
});

test("a long history keeps keyboard focus and original numbers across scrolling and filtering", async ({
  app,
  browser,
  screen,
  roomId,
}) => {
  const design = (n: number) => screen.getByRole("button", `Show design ${n}`, { exact: true });
  seedHistory(roomId);
  await app.open("/rooms/" + roomId);
  await design(100).tap();
  await expect(design(100)).toHaveAttribute("aria-pressed", "true");
  await expect(design(1)).toHaveCount(0);
  await browser.evaluate(() => {
    const strip = document.querySelector(".strips")!;
    strip.scrollLeft = strip.scrollWidth;
    return true;
  });
  await expect(design(1)).toBeVisible();
  await expect(design(100)).toBeFocused();
  await browser.keyboard.press("Tab");
  await browser.keyboard.press("Tab");
  await expect(design(99)).toBeFocused();
  await screen.getByRole("button", "Saved 2", { exact: true }).tap();
  await expect(design(99)).toHaveCount(0);
  await design(1).tap();
  await expect(design(1)).toHaveAttribute("aria-pressed", "true");
  await browser.locator(".plan > summary").tap();
  await expect(browser.locator(".plan p")).toHaveText("Keep the fireplace clear");
  await browser.locator(".design-details > summary").tap();
  await expect(browser.locator(".design-details p")).toHaveText("Original render");
});
