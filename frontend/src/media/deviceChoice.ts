/**
 * Pure decisions for the device check (mic/camera/speaker pickers). Plain values
 * in, plain values out — `MediaDeviceInfo`-shaped records, no DOM calls.
 */
import type { DeviceKind } from "./devicePrefs";

export interface DeviceLike {
  deviceId: string;
  kind: string;
  label: string;
  groupId?: string;
}

export interface DeviceOption {
  id: string;
  label: string;
}

const NOUN: Record<DeviceKind, string> = {
  audioinput: "Microphone",
  videoinput: "Camera",
  audiooutput: "Speaker",
};

/**
 * Selectable devices of one kind, de-duplicated, with readable labels. Browsers
 * hide labels until media permission is granted — unlabeled devices get
 * "Microphone 2" style names. Chrome's synthetic "default"/"communications"
 * entries collapse into one "System default" option, always listed first.
 */
export function deviceOptions(devices: readonly DeviceLike[], kind: DeviceKind): DeviceOption[] {
  const seen = new Set<string>();
  const out: DeviceOption[] = [{ id: "", label: "System default" }];
  let n = 0;
  for (const d of devices) {
    if (d.kind !== kind || d.deviceId === "" || d.deviceId === "default" || d.deviceId === "communications") continue;
    if (seen.has(d.deviceId)) continue;
    seen.add(d.deviceId);
    n += 1;
    out.push({ id: d.deviceId, label: d.label.trim() || `${NOUN[kind]} ${n}` });
  }
  return out;
}

/**
 * Whether the browser is hiding device names (no permission yet). Before
 * permission a browser may list an input with BOTH its id and label blank —
 * that placeholder counts as hidden too.
 */
export function labelsHidden(devices: readonly DeviceLike[]): boolean {
  return devices.some((d) => (d.kind === "audioinput" || d.kind === "videoinput") && !d.label);
}

/**
 * May the live mic-level meter open the microphone? Only when there is a mic
 * and the player either asked for a test (an explicit click) or microphone
 * permission is confirmed granted. Visible device names are NOT enough: they
 * can come from a camera grant, or be blank placeholders, and opening the
 * dialog must never trigger a surprise permission prompt.
 */
export function micMeterMayStart(input: {
  devices: readonly DeviceLike[];
  micPermission: string;
  testRequested: boolean;
}): boolean {
  if (!input.devices.some((d) => d.kind === "audioinput")) return false;
  return input.testRequested || input.micPermission === "granted";
}

/**
 * The option to show as selected: the saved choice while that device is still
 * plugged in, otherwise the system default ("" — a stale id falls back cleanly).
 */
export function selectedDevice(saved: string | undefined, options: readonly DeviceOption[]): string {
  return saved && options.some((o) => o.id === saved) ? saved : "";
}

/** Map an RMS level (0..1) to a meter fill percentage with a speech-friendly curve. */
export function levelPercent(rms: number): number {
  if (!(rms > 0)) return 0;
  // Speech RMS rarely exceeds ~0.3; a square-root curve makes quiet voices visible.
  return Math.min(100, Math.round(Math.sqrt(Math.min(1, rms / 0.3)) * 100));
}
