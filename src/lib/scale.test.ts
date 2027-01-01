import { describe, it, expect } from "vitest";
import { parseDimensions, parseRoomMeasurements, scaleNotes } from "./scale";

describe("parseDimensions", () => {
  it("reads positional dimensions in metric and imperial units", () => {
    expect(parseDimensions("211 × 88 × 83 cm")).toEqual({
      widthCm: 211,
      depthCm: 88,
      heightCm: 83,
    });
    expect(parseDimensions("88x209x83 mm")).toEqual({
      widthCm: 8.8,
      depthCm: 20.9,
      heightCm: 8.3,
    });
    expect(parseDimensions("200x90 cm")).toEqual({ widthCm: 200, depthCm: 90 });
    expect(parseDimensions("18 × 24 inches")).toEqual({ widthCm: 45.7, depthCm: 61 });
    expect(parseDimensions("300 cm wide")).toEqual({ widthCm: 300 });
  });

  it("reads labeled dimensions", () => {
    expect(parseDimensions("Width: 228 cm × Depth: 98 cm × Height: 80 cm")).toEqual({
      widthCm: 228,
      depthCm: 98,
      heightCm: 80,
    });
    expect(parseDimensions("W:228cm D:98cm H:80cm")).toEqual({
      widthCm: 228,
      depthCm: 98,
      heightCm: 80,
    });
  });

  it("reads fractional inches", () => {
    expect(parseDimensions('W: 84 1/4" D: 37 3/4" H: 29 1/8"')).toEqual({
      widthCm: 214,
      depthCm: 95.9,
      heightCm: 74,
    });
  });

  it("reads prime marks, including the size the product importer stores", () => {
    expect(parseDimensions("18″×24″")).toEqual({ widthCm: 45.7, depthCm: 61 });
    expect(parseDimensions("5′ × 7′")).toEqual({ widthCm: 152.4, depthCm: 213.4 });
  });

  it("adds inches to feet instead of dropping the feet", () => {
    // 5′6″ is 66 in = 167.6 cm; 8′ is 243.8 cm.
    expect(parseDimensions("5′6″ × 8′")).toEqual({ widthCm: 167.6, depthCm: 243.8 });
    expect(parseDimensions(`5'6" x 8'`)).toEqual({ widthCm: 167.6, depthCm: 243.8 });
  });

  it("reads axis letters after each number, in any order", () => {
    expect(parseDimensions('18"W x 24"D')).toEqual({ widthCm: 45.7, depthCm: 61 });
    expect(parseDimensions("30″ H × 18″ W × 24″ D")).toEqual({
      widthCm: 45.7,
      depthCm: 61,
      heightCm: 76.2,
    });
  });

  it("does not mistake the next label or a word for an axis letter", () => {
    // Each letter labels the number after it here, so 84 is never the depth.
    expect(parseDimensions('W 84" D 37"')).toBeUndefined();
    expect(parseDimensions('Width 84" D 37"')).toEqual({ widthCm: 213.4 });
    expect(parseDimensions("84 in w/ cushions")).toBeUndefined();
  });

  it("reads words after each number, in any letter case", () => {
    expect(parseDimensions('84" Wide x 37" Deep x 30" High')).toEqual({
      widthCm: 213.4,
      depthCm: 94,
      heightCm: 76.2,
    });
    expect(parseDimensions("18 in width × 24 in height")).toEqual({ widthCm: 45.7, heightCm: 61 });
    expect(parseRoomMeasurements("4.2 × 3.6 m ceiling 2.6 m")).toEqual({
      widthCm: 420,
      depthCm: 360,
      heightCm: 260,
    });
  });

  it.each([
    "4.2 × 3.6 m ceiling height 2.6 m",
    "4.2 × 3.6 m ceiling approx 2.6 m",
    "4.2 × 3.6 m ceiling is 2.6 m",
    "4.2 × 3.6 m ceiling 2.6 m height",
  ])("does not take the room depth for the ceiling height in %s", (text) => {
    expect(parseRoomMeasurements(text)).toEqual({ widthCm: 420, depthCm: 360, heightCm: 260 });
  });

  it.each(["×", "x", "by", "and", ",", "/"])("ends a trailing label at %s", (separator) => {
    expect(parseDimensions(`18 in width ${separator} 24 in height`)).toEqual({
      widthCm: 45.7,
      heightCm: 61,
    });
  });

  it("reads decimal and thousands commas without splitting the number", () => {
    expect(parseDimensions("Höjd: 80,5 cm")).toEqual({ heightCm: 80.5 });
    expect(parseDimensions("211,5 × 88 × 83 cm")).toEqual({
      widthCm: 211.5,
      depthCm: 88,
      heightCm: 83,
    });
    expect(parseDimensions("1,200 x 900 mm")).toEqual({ widthCm: 120, depthCm: 90 });
    const listed = { widthCm: 211, depthCm: 88, heightCm: 83 };
    expect(parseDimensions("211,88,83 cm")).toEqual(listed);
    expect(parseDimensions("211, 88, 83 cm")).toEqual(listed);
  });

  it("combines labeled and positional parts and rejects noise", () => {
    expect(parseRoomMeasurements("4.2 × 3.6 m, ceiling 2.6 m")).toEqual({
      widthCm: 420,
      depthCm: 360,
      heightCm: 260,
    });
    expect(parseRoomMeasurements("Room is 5 by 4 meters")).toEqual({
      widthCm: 500,
      depthCm: 400,
    });
    expect(parseDimensions(undefined)).toBeUndefined();
    expect(parseDimensions("no sizes here")).toBeUndefined();
    expect(parseDimensions("")).toBeUndefined();
  });
});

describe("scaleNotes", () => {
  it("relates sizes to familiar objects and states ratios against each measured room side", () => {
    const notes = scaleNotes(
      [{ name: "Sofa", kind: "product", dimensions: "211 × 88 × 83 cm" }],
      "4.2 × 3.6 m",
    );
    expect(notes).toHaveLength(1);
    expect(notes[0]).toContain("Sofa: 211 cm wide × 88 cm deep × 83 cm high");
    // 211 / 80 cm door ≈ 2.6; 83 / 90 cm counter ≈ 0.9.
    expect(notes[0]).toContain("about 2.6 interior-door widths (~80 cm) across");
    expect(notes[0]).toContain("about 0.9× kitchen-counter height");
    // The target wall is unknown: 211 / 420 ≈ 50%, 211 / 360 ≈ 59%.
    expect(notes[0]).toContain("50% of the room's 420 cm side or 59% of the room's 360 cm side");
    expect(notes[0]).not.toContain("walkways");
  });

  it("compares tall pieces with a door and warns when a piece dominates the shorter side", () => {
    const notes = scaleNotes(
      [{ name: "Wardrobe", kind: "product", dimensions: "300 × 60 × 210 cm" }],
      "4.2 × 3.6 m",
    );
    // 210 / 203 cm door ≈ 103%; 300 / 360 ≈ 83% of the shorter side.
    expect(notes[0]).toContain("about 103% of a standard door's height");
    expect(notes[0]).toContain("83% of the room's 360 cm side");
    expect(notes[0]).toContain("keep walkways clear");
  });

  it("omits room ratios without room data and falls back to raw unparseable sizes", () => {
    expect(scaleNotes([{ name: "Table", kind: "product", dimensions: "200 × 90 cm" }])).toEqual([
      "Table: 200 cm wide × 90 cm deep — about 2.5 interior-door widths (~80 cm) across.",
    ]);
    expect(scaleNotes([{ name: "Vase", kind: "inspiration", dimensions: "large" }])).toEqual([
      "Vase: size large (interpret conservatively).",
    ]);
  });
});
