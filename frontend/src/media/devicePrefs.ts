/**
 * Leaf module: the player's chosen input/output devices (mic, camera, speaker),
 * persisted in localStorage so the choice survives reloads on this machine.
 * Imports nothing app-specific, so the LiveKit transport can read it when it
 * creates a room and the device-check dialog can write it without a cycle.
 * Absent ids mean "browser default". The fan-out to live rooms (switching the
 * active device) is wired in `livekit.ts`.
 */
export type DeviceKind = "audioinput" | "videoinput" | "audiooutput";
export type DevicePrefs = Readonly<Partial<Record<DeviceKind, string>>>;

const KEY = "mv:devices";

function read(): DevicePrefs {
  try {
    const raw = localStorage.getItem(KEY);
    if (!raw) return {};
    const value: unknown = JSON.parse(raw);
    if (typeof value !== "object" || value === null) return {};
    const out: Partial<Record<DeviceKind, string>> = {};
    for (const kind of ["audioinput", "videoinput", "audiooutput"] as const) {
      const id = (value as Record<string, unknown>)[kind];
      if (typeof id === "string" && id.length > 0) out[kind] = id;
    }
    return out;
  } catch {
    return {};
  }
}

let prefs: DevicePrefs = read();
const listeners = new Set<(kind: DeviceKind, id: string | undefined) => void>();

export function getDevicePrefs(): DevicePrefs {
  return prefs;
}

/** Choose a device (or `undefined` for the browser default) and notify. */
export function setDevicePref(kind: DeviceKind, id: string | undefined): void {
  if (prefs[kind] === id) return;
  const next: Partial<Record<DeviceKind, string>> = { ...prefs };
  if (id) next[kind] = id;
  else delete next[kind];
  prefs = next;
  try {
    localStorage.setItem(KEY, JSON.stringify(prefs));
  } catch {
    // Keep the in-memory choice when storage is unavailable.
  }
  listeners.forEach((l) => l(kind, id));
}

export function subscribeDevicePrefs(cb: (kind: DeviceKind, id: string | undefined) => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}
