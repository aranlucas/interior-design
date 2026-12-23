import { setImmediate } from "node:timers/promises";
import { expect, it } from "vitest";
import { prepareOneAhead } from "./for-each-in-order";

it("prepares only the next photo during a slow upload and saves in selection order", async () => {
  const prepared: string[] = [];
  const saved: string[] = [];
  await prepareOneAhead(
    ["north", "west", "east"],
    async (name) => {
      prepared.push(name);
      return name + ".jpeg";
    },
    async (file) => {
      if (file === "north.jpeg") {
        await setImmediate();
        expect(prepared).toEqual(["north", "west"]);
        expect(saved).toEqual([]);
      }
      saved.push(file);
    },
  );
  expect(saved).toEqual(["north.jpeg", "west.jpeg", "east.jpeg"]);
});

it("finishes saving the valid photo before reporting a corrupt next file", async () => {
  const saved: string[] = [];
  const batch = prepareOneAhead(
    ["good", "corrupt", "later"],
    async (file) => {
      if (file === "corrupt") throw new Error("Invalid photo");
      return file;
    },
    async (file) => {
      await setImmediate();
      saved.push(file);
    },
  );
  await expect(batch).rejects.toThrow("Invalid photo");
  expect(saved).toEqual(["good"]);
});

it("reports the first upload failure and never sends a prepared successor", async () => {
  const sent: string[] = [];
  const batch = prepareOneAhead(
    ["first", "second", "third"],
    async (file) => file,
    async (file) => {
      sent.push(file);
      throw new Error("Room full");
    },
  );
  await expect(batch).rejects.toThrow("Room full");
  expect(sent).toEqual(["first"]);
});
