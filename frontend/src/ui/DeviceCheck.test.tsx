import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import DeviceCheck from "./DeviceCheck";
import { getDevicePrefs, setDevicePref } from "../media/devicePrefs";

type Dev = { deviceId: string; kind: string; label: string; groupId: string };
const dev = (deviceId: string, kind: string, label: string): Dev => ({ deviceId, kind, label, groupId: "g" });

let devices: Dev[] = [];
const stop = vi.fn();
const getUserMedia = vi.fn<(constraints: MediaStreamConstraints) => Promise<{ getTracks: () => { stop: typeof stop }[] }>>(
  async () => ({ getTracks: () => [{ stop }] }),
);

beforeEach(() => {
  devices = [dev("m1", "audioinput", "Built-in Mic"), dev("m2", "audioinput", "USB Headset"), dev("c1", "videoinput", "FaceTime HD")];
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: {
      enumerateDevices: vi.fn(async () => devices),
      getUserMedia,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    },
  });
  setDevicePref("audioinput", undefined);
  setDevicePref("videoinput", undefined);
  getUserMedia.mockClear();
});
afterEach(cleanup);

describe("DeviceCheck", () => {
  it("lists devices by name and saves a chosen microphone", async () => {
    render(<DeviceCheck onClose={() => {}} />);
    const mic = (await screen.findByLabelText(/Microphone/, { selector: "select" })) as HTMLSelectElement;
    await waitFor(() => expect(mic.options.length).toBe(3));
    expect([...mic.options].map((o) => o.textContent)).toEqual(["System default", "Built-in Mic", "USB Headset"]);
    fireEvent.change(mic, { target: { value: "m2" } });
    expect(getDevicePrefs().audioinput).toBe("m2");
    fireEvent.change(mic, { target: { value: "" } });
    expect(getDevicePrefs().audioinput).toBeUndefined();
  });

  it("asks for access (never silently) when device names are hidden", async () => {
    devices = [dev("x", "audioinput", ""), dev("y", "videoinput", "")];
    render(<DeviceCheck onClose={() => {}} />);
    const allow = await screen.findByRole("button", { name: "Allow access" });
    expect(getUserMedia).not.toHaveBeenCalled();
    devices = [dev("x", "audioinput", "Mic A")];
    fireEvent.click(allow);
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledWith({ audio: true }));
    await screen.findByRole("option", { name: "Mic A" });
  });

  it("never opens the mic on open for a blank pre-permission microphone; Test microphone does", async () => {
    // Before permission a browser can list an input with BOTH id and label blank.
    devices = [dev("", "audioinput", ""), dev("", "videoinput", "")];
    render(<DeviceCheck onClose={() => {}} />);
    await screen.findByRole("button", { name: "Allow access" });
    const test = await screen.findByRole("button", { name: /Test microphone/ });
    expect(getUserMedia).not.toHaveBeenCalled();
    fireEvent.click(test);
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledWith({ audio: true }));
  });

  it("does not open the mic just because device names are visible", async () => {
    render(<DeviceCheck onClose={() => {}} />);
    await screen.findByRole("option", { name: "Built-in Mic" });
    expect(screen.getByRole("button", { name: /Test microphone/ })).toBeTruthy();
    expect(getUserMedia).not.toHaveBeenCalled();
  });

  it("starts the meter on open once microphone permission is confirmed granted", async () => {
    Object.defineProperty(navigator, "permissions", {
      configurable: true,
      value: {
        query: vi.fn(async () => ({ state: "granted", addEventListener: vi.fn(), removeEventListener: vi.fn() })),
      },
    });
    try {
      render(<DeviceCheck onClose={() => {}} />);
      await waitFor(() => expect(getUserMedia).toHaveBeenCalledWith({ audio: true }));
      expect(screen.queryByRole("button", { name: /Test microphone/ })).toBeNull();
    } finally {
      Reflect.deleteProperty(navigator, "permissions");
    }
  });

  it("only turns the camera on when asked", async () => {
    render(<DeviceCheck onClose={() => {}} />);
    await screen.findByRole("option", { name: "FaceTime HD" });
    const cameraCalls = () => getUserMedia.mock.calls.filter(([constraints]) => constraints.video !== undefined);
    expect(cameraCalls()).toHaveLength(0);
    fireEvent.click(screen.getByRole("button", { name: /Preview camera/ }));
    await waitFor(() => expect(cameraCalls()).toHaveLength(1));
  });

  it("closes from Done", async () => {
    const onClose = vi.fn();
    render(<DeviceCheck onClose={onClose} />);
    fireEvent.click(await screen.findByRole("button", { name: "Done" }));
    expect(onClose).toHaveBeenCalled();
  });
});
