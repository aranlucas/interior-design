import { test as base } from "@e2e-dev/web";
import type config from "../e2e.config";

/** Gives each test its own room, removed afterwards. */
export const test = base.extend<{ roomId: string }, {}, typeof config>({
  roomId: async ({ app }, use) => {
    const url = app.baseUrl + "/api/rooms";
    const headers = { origin: app.baseUrl, "content-type": "application/json" };
    const response = await fetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify({ name: "Browser test" }),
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
