import { Raycaster, Vector3 } from "three";
import { expect, it } from "vitest";
import { createManualRoom } from "./manual-room-geometry";

it("keeps the floor and four inward-facing walls at their new measurements after resizing", () => {
  const room = createManualRoom(
    () => {},
    () => {},
    1,
  );
  try {
    room.resize(4, 5, 2.7);
    room.resize(8, 6, 4);
    room.group.updateMatrixWorld();
    // Stand near the new upper right corner, outside the starter dimensions.
    const origin = new Vector3(3.5, 3.5, 2.5);
    const distance = (x: number, y: number, z: number) => {
      const ray = new Raycaster(origin, new Vector3(x, y, z));
      ray.params.Line.threshold = 0;
      return ray.intersectObject(room.group)[0]?.distance;
    };
    expect(distance(1, 0, 0)).toBeCloseTo(0.5);
    expect(distance(-1, 0, 0)).toBeCloseTo(7.5);
    expect(distance(0, 0, 1)).toBeCloseTo(0.5);
    expect(distance(0, 0, -1)).toBeCloseTo(5.5);
    expect(distance(0, -1, 0)).toBeCloseTo(3.5);
    expect(distance(0, 1, 0)).toBeUndefined();
  } finally {
    room.dispose();
  }
});
