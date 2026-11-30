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

/** Whether the browser is hiding device names (no permission yet). */
export function labelsHidden(devices: readonly DeviceLike[]): boolean {
  return devices.some((d) => (d.kind === "audioinput" || d.kind === "videoinput") && d.deviceId !== "" && !d.label);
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
