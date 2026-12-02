import { describe, expect, it } from "vitest";
import { doorPlateAnchor, doorPlateView } from "./doorPlate";

describe("doorPlateView", () => {
  const base = { roomId: "3", capacity: 12, count: 0, meeting: false, open: undefined };
  it.each([
    { name: "empty room", input: base, out: { number: "3", text: "Empty · 12 seats", tone: "idle" } },
    { name: "occupied, knock to enter", input: { ...base, count: 4 }, out: { number: "3", text: "Knock · 4/12", tone: "knock" } },
    {
      name: "occupied, door open",
      input: { ...base, count: 4, open: { allowAll: true, atCapacity: false } },
      out: { number: "3", text: "Open · 4/12", tone: "open" },
    },
    { name: "full by count", input: { ...base, count: 12 }, out: { number: "3", text: "Full · 12/12", tone: "full" } },
    {
      name: "full by server flag",
      input: { ...base, count: 9, open: { allowAll: true, atCapacity: true } },
      out: { number: "3", text: "Full · 9/12", tone: "full" },
    },
    {
      name: "meeting wins over everything",
      input: { ...base, count: 12, meeting: true, open: { allowAll: false, atCapacity: true } },
      out: { number: "3", text: "Meeting · 12/12", tone: "meeting" },
    },
    { name: "count clamps to capacity", input: { ...base, count: 40 }, out: { number: "3", text: "Full · 12/12", tone: "full" } },
    { name: "unknown capacity", input: { ...base, capacity: 0 }, out: { number: "3", text: "Empty", tone: "idle" } },
  ])("$name", ({ input, out }) => {
    expect(doorPlateView(input)).toEqual(out);
  });
});

describe("doorPlateAnchor", () => {
  it("puts the plate beside a north-wall door, clear of the door sprite (interior below)", () => {
    // Mandakini room 2: door 512,1600 32x16; interior from y=1616.
    expect(doorPlateAnchor({ x: 512, y: 1600, width: 32, height: 16 }, { y: 1616, height: 128 })).toEqual({
      x: 506,
      y: 1582,
      align: "right",
    });
  });
  it("puts the plate below a south-wall door (interior above)", () => {
    // Cauvery room 4: door 576,176; interior 48..176.
    expect(doorPlateAnchor({ x: 576, y: 176, width: 32, height: 16 }, { y: 48, height: 128 })).toEqual({ x: 592, y: 202, align: "center" });
  });
});
