import { describe, expect, it } from "vitest";
import {
  deviceOptions,
  labelsHidden,
  levelPercent,
  micMeterMayStart,
  selectedDevice,
  type DeviceLike,
} from "./deviceChoice";

const dev = (deviceId: string, kind: string, label = ""): DeviceLike => ({ deviceId, kind, label });

describe("deviceOptions", () => {
  it("lists one kind, default first, de-duplicated, synthetic entries collapsed", () => {
    const devices = [
      dev("default", "audioinput", "Default - Built-in Mic"),
      dev("communications", "audioinput", "Communications"),
      dev("a1", "audioinput", "Built-in Mic"),
      dev("a2", "audioinput", "USB Headset"),
      dev("a2", "audioinput", "USB Headset"),
      dev("v1", "videoinput", "FaceTime HD"),
    ];
    expect(deviceOptions(devices, "audioinput")).toEqual([
      { id: "", label: "System default" },
      { id: "a1", label: "Built-in Mic" },
      { id: "a2", label: "USB Headset" },
    ]);
    expect(deviceOptions(devices, "videoinput").map((o) => o.label)).toEqual(["System default", "FaceTime HD"]);
  });

  it("names unlabeled devices by kind and position", () => {
    const devices = [dev("x", "audioinput"), dev("y", "audioinput"), dev("z", "audiooutput")];
    expect(deviceOptions(devices, "audioinput").map((o) => o.label)).toEqual(["System default", "Microphone 1", "Microphone 2"]);
    expect(deviceOptions(devices, "audiooutput").map((o) => o.label)).toEqual(["System default", "Speaker 1"]);
  });

  it("skips devices with empty ids (no permission yet)", () => {
    expect(deviceOptions([dev("", "videoinput")], "videoinput")).toEqual([{ id: "", label: "System default" }]);
  });
});

describe("labelsHidden", () => {
  it.each([
    [[dev("a", "audioinput", "Mic")], false],
    [[dev("a", "audioinput")], true],
    [[dev("o", "audiooutput")], false],
    // Pre-permission placeholder: id AND label blank — still hidden.
    [[dev("", "audioinput")], true],
    [[dev("", "audiooutput")], false],
  ])("%j → %s", (devices, out) => {
    expect(labelsHidden(devices)).toBe(out);
  });
});

describe("selectedDevice", () => {
  const options = [
    { id: "", label: "System default" },
    { id: "a1", label: "Mic" },
  ];
  it.each([
    [undefined, ""],
    ["a1", "a1"],
    ["unplugged", ""],
  ])("saved %s → %s", (saved, out) => {
    expect(selectedDevice(saved, options)).toBe(out);
  });
});

describe("levelPercent", () => {
  it.each([
    [0, 0],
    [-1, 0],
    [Number.NaN, 0],
    [0.3, 100],
    [0.9, 100],
    [0.075, 50],
  ])("rms %d → %d%%", (rms, pct) => {
    expect(levelPercent(rms)).toBe(pct);
  });
});

describe("micMeterMayStart", () => {
  const blankMic = [dev("", "audioinput")];
  const namedMic = [dev("a1", "audioinput", "Built-in Mic")];
  it.each<[string, DeviceLike[], string, boolean, boolean]>([
    ["blank pre-permission mic, nothing asked → no prompt on open", blankMic, "prompt", false, false],
    ["blank mic, permission state unknown → no prompt on open", blankMic, "unknown", false, false],
    ["names visible (e.g. via a camera grant) is not mic permission", namedMic, "prompt", false, false],
    ["denied mic stays closed until the player asks", namedMic, "denied", false, false],
    ["confirmed microphone permission starts the meter", namedMic, "granted", false, true],
    ["an explicit test click starts the meter", blankMic, "prompt", true, true],
    ["no microphone at all never starts it", [dev("v1", "videoinput", "Cam")], "granted", true, false],
  ])("%s", (_name, devices, micPermission, testRequested, out) => {
    expect(micMeterMayStart({ devices, micPermission, testRequested })).toBe(out);
  });
});
