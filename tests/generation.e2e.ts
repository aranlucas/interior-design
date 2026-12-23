import { expect } from "e2e";
import sharp from "sharp";
import { providerImage } from "./ai-provider.service";
import { test } from "./room.fixture";

// Real browser -> HTTP -> generation job -> loopback provider -> SQLite -> reload.
test("generates designs, recovers from a provider failure and keeps the history", async ({
  app,
  browser,
  screen,
  services,
  roomId,
}) => {
  const design = (n: number) => screen.getByRole("button", `Show design ${n}`, { exact: true });
  const generate = screen.getByRole("button", "Generate image", { exact: true });
  const stageImage = () =>
    browser.evaluate(() => {
      const image = document.querySelector<HTMLImageElement>(".canvas img");
      return image && { width: image.naturalWidth, height: image.naturalHeight };
    });

  await app.open("/rooms/" + roomId);
  // The studio is inert until it hydrates, so this fill also waits for the upload handler.
  await screen.getByRole("textbox", "Brief", { exact: true }).fill("Moss green reading corner");
  await browser.locator(".strips input[type=file]").setInputFiles({
    name: "corner.png",
    mimeType: "image/png",
    buffer: await sharp({ create: { width: 90, height: 60, channels: 3, background: "#ddd" } })
      .png()
      .toBuffer(),
  });
  await expect(screen.getByRole("button", "Show corner", { exact: true })).toBeVisible();
  await generate.tap();
  await expect(design(1)).toHaveAttribute("aria-pressed", "true");
  await expect.poll(stageImage).toEqual(providerImage);
  expect((await services.aiProvider.prompts()).at(-1)).toContain("Moss green reading corner");

  await services.aiProvider.refuseNextRequest();
  await generate.tap();
  await expect(browser.locator(".generation-error")).toContainText("no API credits available");
  await expect(design(2)).toHaveCount(0);
  await screen.getByRole("button", "Try again", { exact: true }).tap();
  await expect(design(2)).toHaveAttribute("aria-pressed", "true");
  await expect(browser.locator(".generation-error")).toHaveCount(0);
  // One success, one refusal that is not retried automatically, one manual retry.
  expect(await services.aiProvider.prompts()).toHaveLength(3);

  await browser.reload();
  await expect(design(2)).toBeVisible();
  await design(1).tap();
  await expect(design(1)).toHaveAttribute("aria-pressed", "true");
  await expect.poll(stageImage).toEqual(providerImage);
});
