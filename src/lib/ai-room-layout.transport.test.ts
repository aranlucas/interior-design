import { afterEach, expect, it, vi } from "vitest";
import { runAiRoomLayout } from "./ai-room-layout.server";
import { exampleAiRoomLayout } from "./ai-room-layout.fixture";
import { nonStrictObjects } from "./strict-schema.test-helper";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});
it.each([
  ["https://api.openai.com/v1/responses", "transport-test-key", "gpt-6.1-sol"],
  ["https://router.example/v1/responses", "gateway-key", "@openai/gpt-6.2-sol"],
])("sends strict private draft and review requests to %s", async (endpoint, key, model) => {
  if (key === "gateway-key") {
    vi.stubEnv("ZEROROUTER_BASE_URL", "https://router.example/v1/");
    vi.stubEnv("ZEROROUTER_API_KEY", key);
    vi.stubEnv("OPENAI_ROOM_LAYOUT_MODEL", "gpt-6.2-sol");
  }
  vi.stubEnv("OPENAI_API_KEY", "transport-test-key");
  let requests = 0;
  vi.spyOn(globalThis, "fetch").mockImplementation(async (url, init) => {
    requests++;
    expect(String(url)).toBe(endpoint);
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer " + key);
    const body = JSON.parse(String(init?.body));
    expect(body.model).toBe(model);
    expect(body.store).toBe(false);
    expect(body.reasoning.effort).toBe("high");
    const schema = body.text.format.schema;
    expect(nonStrictObjects(schema)).toEqual([]);
    expect(schema.properties.walls.items.required).toContain("material");
    expect(schema.properties.fixtures.items.required).toContain("material");
    expect(JSON.stringify(body)).toContain("data:image/png;base64,");
    expect(body.text.format.type).toBe("json_schema");
    return Response.json({
      id: "resp_test",
      object: "response",
      created_at: 1,
      model: "gpt-6.1-sol",
      status: "completed",
      output: [
        {
          id: "msg_test",
          type: "message",
          role: "assistant",
          status: "completed",
          phase: "final_answer",
          content: [
            { type: "output_text", text: JSON.stringify(exampleAiRoomLayout()), annotations: [] },
          ],
        },
      ],
      usage: {
        input_tokens: 100,
        output_tokens: 200,
        total_tokens: 300,
        input_tokens_details: { cached_tokens: 0 },
        output_tokens_details: { reasoning_tokens: 0 },
      },
    });
  });
  const photo = { id: crypto.randomUUID(), name: "Room", key: "room.png", kind: "room" as const };
  const image = Buffer.from(
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRe8AAAAASUVORK5CYII=",
    "base64",
  );
  const result = await runAiRoomLayout({
    photos: [photo],
    loadPhoto: async () => image,
    progress: async () => {},
    signal: AbortSignal.timeout(10_000),
  });
  expect(requests).toBe(2);
  expect(result.scene.kind).toBe("ai-layout");
});
