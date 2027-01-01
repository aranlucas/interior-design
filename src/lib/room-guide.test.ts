import { expect, it } from "vitest";
import { guideReferences } from "./room-guide";

it("sends placed products once and skips references deleted since they were placed", () => {
  const available = [{ id: "sofa" }, { id: "lamp" }, { id: "rug" }];
  expect(guideReferences(["lamp"], ["sofa", "lamp", "deleted"], available)).toEqual([
    "lamp",
    "sofa",
  ]);
});
