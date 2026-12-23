import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { getRouter } from "../router";
import { getStudioBootstrap, getStudioRoom } from "./studio-bootstrap";
import { QueryClient } from "@tanstack/react-query";
import { renderToString } from "react-dom/server";
import { createElement } from "react";
import { DbProvider, HydrationBoundary, useLiveQuery } from "@tanstack/react-db";
import { createStudioData, preloadStudio, studioRoomsQuery } from "./studio-data";
import { designImage } from "./design-history";
import {
  browserSession,
  readStudio,
  readStudioRoom,
  readStudioDesign,
} from "./studio-bootstrap.server";
import { configureAuth, signedRequest } from "./mock-oidc";
import * as storage from "./storage.server";
import { saveRooms } from "./storage.server";
import { studioKeys } from "./studio-queries";
import type { Room } from "./types";
vi.mock("../styles.css?url", () => ({ default: "/test-styles.css" }));
vi.mock("./studio-bootstrap", () => ({
  getStudioBootstrap: vi.fn(),
  getStudioRoom: vi.fn(() => {
    throw new Error("Unexpected detail read");
  }),
  getStudioRooms: vi.fn(() => {
    throw new Error("Unexpected rooms read");
  }),
}));
const directory = mkdtempSync(join(tmpdir(), "roomform-ssr-"));
beforeAll(() => {
  vi.stubEnv("DATA_DIR", directory);
  vi.stubEnv("ALLOWED_USER_SUBS", "alice bob summary-owner");
  vi.stubEnv("ROOMFORM_LOCAL", "false");
  configureAuth();
});
afterAll(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(directory, { recursive: true, force: true });
});
const room = (id: string): Room => ({
  id,
  name: `Private ${id}`,
  type: "Bedroom",
  notes: "",
  style: "Japandi",
  assets: [],
  designs: [],
  createdAt: "",
});
function RoomNames() {
  const { data = [] } = useLiveQuery(studioRoomsQuery);
  return createElement("div", null, data.map((r) => r.name).join(","));
}
it("isolates concurrent authenticated requests and hydrates each user's first render without network calls", async () => {
  await saveRooms("alice", [room("alice-room")]);
  await saveRooms("bob", [room("bob-room")]);
  const identities = [
    { sub: "alice", request: await signedRequest("alice") },
    { sub: "bob", request: await signedRequest("bob") },
  ];
  const requests = await Promise.all(
    identities.map(async ({ sub, request }) => {
      const client = new QueryClient();
      const data = createStudioData(client);
      const initial = await readStudio(request);
      const state = await preloadStudio(client, data, initial);
      return { sub, client, data, state };
    }),
  );
  expect(requests[0].client).not.toBe(requests[1].client);
  expect(requests[0].data.db).not.toBe(requests[1].data.db);
  for (const { sub, client, data, state } of requests) {
    expect(client.getQueryData(studioKeys.session())).toMatchObject({ user: { sub } });
    expect(browserSession(client.getQueryData(studioKeys.session())!).user).toEqual({
      name: "Designer One",
    });
    expect(Array.from(data.summaries.values()).map((r) => r.id)).toEqual([`${sub}-room`]);
    const browser = createStudioData(new QueryClient());
    const html = renderToString(
      createElement(
        DbProvider,
        { client: browser.db },
        createElement(HydrationBoundary, { state }, createElement(RoomNames)),
      ),
    );
    expect(html).toContain(`Private ${sub}-room`);
    expect(html).not.toContain(sub === "alice" ? "bob-room" : "alice-room");
    await browser.db.cleanup();
    await data.db.cleanup();
    client.clear();
  }
});
it("keeps the owner's subject out of both generation polling responses", () => {
  const job = storage.createJob("poll-owner", "living-room");
  expect(job).not.toHaveProperty("owner");
  expect(storage.getJob("poll-owner")).toEqual(job);
  expect(storage.getJob("poll-owner", job.id)).toEqual(job);
  expect(storage.getJob("bob", job.id)).toBeUndefined();
});
it("keeps the local dev auth bypass working", async () => {
  vi.stubEnv("ROOMFORM_LOCAL", "true");
  try {
    expect((await readStudio(new Request("http://localhost/"))).session).toMatchObject({
      local: true,
      user: { sub: "local-studio" },
    });
  } finally {
    vi.stubEnv("ROOMFORM_LOCAL", "false");
  }
});

it("renders the actual signed-out route as a sign-in card without rooms", async () => {
  const readRooms = vi.spyOn(storage, "rooms");
  const summaries = vi.spyOn(storage, "roomSummaries");
  const initial = await readStudio(new Request("https://roomform.test/"));
  vi.mocked(getStudioBootstrap).mockResolvedValue(initial);
  const router = getRouter();
  router.update({
    context: router.options.context,
    history: createMemoryHistory({ initialEntries: ["/rooms"] }),
  });
  await router.load();
  const html = renderToString(createElement(RouterProvider, { router }));
  expect(html).toContain("Sign in");
  expect(html).not.toContain('aria-label="Loading"');
  expect(html).not.toContain("New room");
  expect(readRooms).not.toHaveBeenCalled();
  expect(summaries).not.toHaveBeenCalled();
  readRooms.mockRestore();
  summaries.mockRestore();
  await router.options.context.studioData.db.cleanup();
  router.options.context.queryClient.clear();
});

it("returns picker summaries without room details and enforces detail ownership", async () => {
  const request = await signedRequest("summary-owner");
  const full = { ...room("summary-room"), notes: "Private brief", measurements: "4 x 3 m" };
  await saveRooms("summary-owner", [full]);
  const initial = await readStudio(request);
  expect(initial.rooms).toEqual([
    { id: full.id, name: full.name, type: full.type, createdAt: full.createdAt },
  ]);
  expect(await readStudioRoom(request, full.id)).toEqual(full);
  await expect(
    readStudioRoom(new Request("https://roomform.test/"), full.id),
  ).rejects.toMatchObject({ status: 404 });
  await expect(readStudioRoom(request, "someone-elses-room")).rejects.toMatchObject({
    status: 404,
  });
});
it("keeps long histories browsable while deferring private details to the owning account", async () => {
  const owner = await signedRequest("alice");
  const shared = room("history");
  const prefix = storage.ownerPrefix("alice") + "history/";
  const oldest = {
    id: "original",
    baseId: "before",
    createdAt: "2025-01-01",
    prompt: "Use ash veneer",
    key: prefix + "original.png",
    previewKey: prefix + "original-preview.jpeg",
    plan: "Preserve the pantry",
    starred: true,
  };
  const imported = {
    ...oldest,
    id: "imported",
    key: prefix + "custom.png",
    previewKey: prefix + "small.jpg",
  };
  const unprocessed = {
    ...oldest,
    id: "without-preview",
    key: prefix + "without-preview.png",
    previewKey: undefined,
  };
  shared.designs = [
    ...Array.from({ length: 40 }, (_, i) => ({
      id: "d" + i,
      baseId: "before",
      createdAt: "2025-12-21",
      prompt: "Add a pendant",
      key: prefix + i + ".png",
    })),
    imported,
    unprocessed,
    oldest,
  ];
  await saveRooms("alice", [shared]);
  await saveRooms("bob", [room(shared.id)]);
  const initial = await readStudioRoom(owner, shared.id);
  expect(initial.designs[0]).toEqual(shared.designs[0]);
  expect(initial.designs.at(-1)).toMatchObject({ id: oldest.id, baseId: "before", starred: true });
  expect(JSON.stringify(initial)).not.toContain(oldest.prompt);
  expect(JSON.stringify(initial)).not.toContain(oldest.plan);
  const visible = initial.designs.slice(-3).map((entry) => designImage(entry, initial.mediaPrefix));
  expect(visible.map((d) => [d.key, d.previewKey])).toEqual([
    [imported.key, imported.previewKey],
    [unprocessed.key, undefined],
    [oldest.key, oldest.previewKey],
  ]);
  expect(await readStudioDesign(owner, shared.id, oldest.id)).toEqual(oldest);
  await expect(
    readStudioDesign(await signedRequest("bob"), shared.id, oldest.id),
  ).rejects.toMatchObject({ status: 404 });
  await expect(
    readStudioDesign(new Request("https://roomform.test/"), shared.id, oldest.id),
  ).rejects.toMatchObject({ status: 404 });
});
it("isolates rooms by owner and returns independent copies of room details", async () => {
  const sharedId = "same-id";
  const alice = { ...room(sharedId), name: "Alice" };
  const bob = { ...room(sharedId), name: "Bob" };
  await saveRooms("alice", [alice]);
  await saveRooms("bob", [bob]);
  const draft = storage.roomById("alice", sharedId)!;
  draft.assets.push({ id: "draft", key: "local", name: "Draft", kind: "room" });
  storage.roomSummaries("alice")[0].name = "Unsaved";
  expect(storage.roomById("alice", sharedId)).toEqual(alice);
  expect(storage.roomById("bob", sharedId)).toEqual(bob);
});

it("refreshes summaries and details after writes from either SQLite connection", async () => {
  const original = room("renamed");
  await saveRooms("alice", [original]);
  expect(storage.roomById("alice", original.id)?.name).toBe(original.name);
  await saveRooms("alice", [{ ...original, name: "Updated" }]);
  expect(storage.roomSummaries("alice")[0].name).toBe("Updated");
  const other = new DatabaseSync(join(directory, "roomform.sqlite"));
  try {
    other
      .prepare("UPDATE studio_rooms SET data=json_set(data, '$.name', ?) WHERE owner=? AND id=?")
      .run("Restored", storage.ownerPrefix("alice"), original.id);
    expect(storage.roomById("alice", original.id)?.name).toBe("Restored");
  } finally {
    other.close();
  }
});

it("server-renders a room deep link with a room-specific cache and returns 404 for a missing room", async () => {
  const full = { ...room("deep-link"), notes: "Deep-link brief", measurements: "4 x 3 m" };
  vi.mocked(getStudioBootstrap).mockResolvedValue({
    session: {
      user: { name: "Owner" },
      local: false,
      authConfigured: true,
      generationConfigured: false,
      imageModel: "gpt-image-2.5-sunburst",
    },
    rooms: [full],
  });
  vi.mocked(getStudioRoom).mockResolvedValue(full);
  const router = getRouter();
  router.update({
    context: router.options.context,
    history: createMemoryHistory({ initialEntries: ["/rooms/deep-link"] }),
  });
  await router.load();
  const html = renderToString(createElement(RouterProvider, { router }));
  expect(html).toContain("Deep-link brief");
  expect(html).toContain('data-room-id="deep-link"');
  expect(html).not.toContain('aria-label="Loading"');
  expect(router.options.context.queryClient.getQueryData(studioKeys.room(full.id))).toEqual([full]);
  expect(getStudioRoom).toHaveBeenCalledWith({ data: full.id });
  await router.options.context.studioData.db.cleanup();
  router.options.context.queryClient.clear();
  const missing = getRouter();
  missing.update({
    context: missing.options.context,
    history: createMemoryHistory({ initialEntries: ["/rooms/missing"] }),
  });
  await missing.load();
  expect(missing.state.matches.some((match) => match.status === "notFound")).toBe(true);
  expect(renderToString(createElement(RouterProvider, { router: missing }))).toContain(
    "Room not found",
  );
  await missing.options.context.studioData.db.cleanup();
  missing.options.context.queryClient.clear();
});
