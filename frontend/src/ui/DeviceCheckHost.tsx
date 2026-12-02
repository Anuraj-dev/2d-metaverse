import { lazy, Suspense, useEffect, useState } from "react";
import { bus } from "../game/eventBus";

// The dialog (enumerateDevices, analyser, preview) is a lazy chunk.
const DeviceCheck = lazy(() => import("./DeviceCheck"));

/**
 * Opens the device check from anywhere via the `open-device-check` bus event
 * (Settings, the meeting countdown card). Renders nothing until asked.
 */
export default function DeviceCheckHost() {
  const [open, setOpen] = useState(false);
  useEffect(() => bus.on("open-device-check", () => setOpen(true)), []);
  if (!open) return null;
  return (
    <Suspense fallback={null}>
      <DeviceCheck onClose={() => setOpen(false)} />
    </Suspense>
  );
}
