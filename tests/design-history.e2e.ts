import { DatabaseSync } from "node:sqlite";
import { expect } from "e2e";
import { transaction } from "../src/lib/sqlite.server";
import { prependDesigns } from "../src/lib/migrations/rooms";
import { test } from "./room.fixture";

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
