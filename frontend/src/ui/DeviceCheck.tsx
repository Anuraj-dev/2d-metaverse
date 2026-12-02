import { useEffect, useRef, useState } from "react";
import { Camera, Mic, Play, Speaker, X } from "lucide-react";
import Dialog from "./Dialog";
import { getDevicePrefs, setDevicePref, subscribeDevicePrefs, type DeviceKind } from "../media/devicePrefs";
import { deviceOptions, labelsHidden, levelPercent, micMeterMayStart, selectedDevice } from "../media/deviceChoice";

/**
 * "Check your mic, camera and speaker" (lazy chunk). Pick each device — the
 * choice persists (media/devicePrefs) and switches every live LiveKit room at
 * once — watch a live mic level, preview the camera, and play a test sound
 * through the chosen speaker. Test streams are local to this dialog and stopped
 * on close; nothing here publishes anything.
 */
export default function DeviceCheck({ onClose }: { onClose: () => void }) {
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [prefs, setPrefs] = useState(getDevicePrefs());
  const [denied, setDenied] = useState(false);
  const [camOn, setCamOn] = useState(false);
  const [level, setLevel] = useState(0);
  // Explicit "Test microphone" (or a successful Allow access): the only ways,
  // besides a confirmed microphone grant, the level meter may open the mic.
  const [micTest, setMicTest] = useState(false);
  const [micPermission, setMicPermission] = useState<string>("unknown");
  // Latched once the mic has clearly picked something up for this device.
  const [heard, setHeard] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hasMedia = typeof navigator !== "undefined" && !!navigator.mediaDevices;
  const canPickSpeaker = typeof HTMLMediaElement !== "undefined" && "setSinkId" in HTMLMediaElement.prototype;

  useEffect(() => subscribeDevicePrefs(() => setPrefs(getDevicePrefs())), []);

  // Confirmed microphone permission (feature-detected: where the Permissions
  // API cannot answer for "microphone", the meter waits for an explicit test).
  useEffect(() => {
    const permissions = typeof navigator !== "undefined" ? navigator.permissions : undefined;
    if (!permissions?.query) return;
    let status: PermissionStatus | null = null;
    let gone = false;
    const onChange = () => {
      if (status) setMicPermission(status.state);
    };
    permissions.query({ name: "microphone" as PermissionName }).then(
      (s) => {
        if (gone) return;
        status = s;
        setMicPermission(s.state);
        s.addEventListener("change", onChange);
      },
      () => {},
    );
    return () => {
      gone = true;
      status?.removeEventListener("change", onChange);
    };
  }, []);

  const refresh = async () => {
    if (!hasMedia) return;
    try {
      setDevices(await navigator.mediaDevices.enumerateDevices());
    } catch {
      setDevices([]);
    }
  };
  useEffect(() => {
    if (!hasMedia) return;
    void navigator.mediaDevices.enumerateDevices().then(setDevices, () => setDevices([]));
    const onChange = () => void navigator.mediaDevices.enumerateDevices().then(setDevices, () => {});
    navigator.mediaDevices.addEventListener?.("devicechange", onChange);
    return () => navigator.mediaDevices.removeEventListener?.("devicechange", onChange);
  }, [hasMedia]);

  const mics = deviceOptions(devices, "audioinput");
  const cams = deviceOptions(devices, "videoinput");
  const speakers = deviceOptions(devices, "audiooutput");
  const mic = selectedDevice(prefs.audioinput, mics);
  const cam = selectedDevice(prefs.videoinput, cams);
  const speaker = selectedDevice(prefs.audiooutput, speakers);
  const hidden = labelsHidden(devices);
  const meterOn = hasMedia && micMeterMayStart({ devices, micPermission, testRequested: micTest });

  // Live mic level for the selected microphone — only after an explicit test
  // or a confirmed microphone grant, never a surprise prompt on open.
  useEffect(() => {
    if (!meterOn) return;
    let stream: MediaStream | null = null;
    let ctx: AudioContext | null = null;
    let raf = 0;
    let stopped = false;
    void navigator.mediaDevices
      .getUserMedia({ audio: mic ? { deviceId: { exact: mic } } : true })
      .then((s) => {
        if (stopped) {
          s.getTracks().forEach((t) => t.stop());
          return;
        }
        stream = s;
        const Ctor = window.AudioContext;
        if (typeof Ctor !== "function") return;
        ctx = new Ctor();
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 512;
        ctx.createMediaStreamSource(s).connect(analyser);
        const buf = new Float32Array(analyser.fftSize);
        const tick = () => {
          analyser.getFloatTimeDomainData(buf);
          let sum = 0;
          for (const v of buf) sum += v * v;
          const rms = Math.sqrt(sum / buf.length);
          setLevel(rms);
          if (levelPercent(rms) > 8) setHeard(mic);
          raf = requestAnimationFrame(tick);
        };
        tick();
      })
      .catch(() => {
        setDenied(true);
        setMicTest(false);
      });
    return () => {
      stopped = true;
      cancelAnimationFrame(raf);
      stream?.getTracks().forEach((t) => t.stop());
      void ctx?.close();
      setLevel(0);
    };
  }, [meterOn, mic]);

  // Camera preview (opt-in toggle — the camera light should never surprise).
  useEffect(() => {
    if (!hasMedia || !camOn) return;
    let stream: MediaStream | null = null;
    let stopped = false;
    void navigator.mediaDevices
      .getUserMedia({ video: cam ? { deviceId: { exact: cam } } : true })
      .then((s) => {
        if (stopped) {
          s.getTracks().forEach((t) => t.stop());
          return;
        }
        stream = s;
        if (videoRef.current) videoRef.current.srcObject = s;
        // Camera permission may have just been granted: re-read device names.
        void navigator.mediaDevices.enumerateDevices().then(setDevices, () => {});
      })
      .catch(() => {
        setDenied(true);
        setCamOn(false);
      });
    return () => {
      stopped = true;
      stream?.getTracks().forEach((t) => t.stop());
    };
  }, [hasMedia, camOn, cam]);

  const grant = async () => {
    if (!hasMedia) return;
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: true });
      s.getTracks().forEach((t) => t.stop());
      setDenied(false);
      // The player just granted the mic on purpose: show its level.
      setMicTest(true);
    } catch {
      setDenied(true);
    }
    await refresh();
  };

  const playTest = async () => {
    const a = new Audio("/assets/audio/meeting_join.ogg");
    const withSink = a as HTMLAudioElement & { setSinkId?: (id: string) => Promise<void> };
    try {
      if (speaker && withSink.setSinkId) await withSink.setSinkId(speaker);
      await a.play();
    } catch {
      /* autoplay or sink errors: nothing to do */
    }
  };

  const pick = (kind: DeviceKind) => (e: React.ChangeEvent<HTMLSelectElement>) =>
    setDevicePref(kind, e.target.value || undefined);
  const pct = levelPercent(level);

  return (
    <Dialog onClose={onClose} labelledBy="device-check-title" className="device-check" backdropClassName="modal-backdrop">
      <header className="device-check-head">
        <h3 id="device-check-title">Mic, camera &amp; speaker</h3>
        <button type="button" className="device-check-close" onClick={onClose} aria-label="Close">
          <X size={16} aria-hidden="true" />
        </button>
      </header>
      {!hasMedia ? (
        <p className="device-check-note">This browser can't access media devices.</p>
      ) : (
        <>
          {(hidden || denied) && (
            <div className="device-check-grant">
              <p>
                {denied
                  ? "Your browser blocked the microphone or camera. Allow it in the address bar, then try again."
                  : "Allow access once so your devices show their names."}
              </p>
              <button type="button" onClick={() => void grant()}>
                Allow access
              </button>
            </div>
          )}
          <section className="device-row">
            <label htmlFor="dev-mic">
              <Mic size={15} aria-hidden="true" /> Microphone
            </label>
            <select id="dev-mic" value={mic} onChange={pick("audioinput")}>
              {mics.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </select>
            <div className="device-level" role="meter" aria-label="Microphone level" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}>
              <span style={{ width: `${pct}%` }} />
            </div>
            {meterOn ? (
              <p className="device-hint">{heard === mic ? "We can hear you." : "Say something: the bar should move."}</p>
            ) : (
              <button type="button" className="device-mic-test" onClick={() => setMicTest(true)}>
                <Mic size={14} aria-hidden="true" /> Test microphone
              </button>
            )}
          </section>
          <section className="device-row">
            <label htmlFor="dev-cam">
              <Camera size={15} aria-hidden="true" /> Camera
            </label>
            <select id="dev-cam" value={cam} onChange={pick("videoinput")}>
              {cams.map((o) => (
                <option key={o.id} value={o.id}>
                  {o.label}
                </option>
              ))}
            </select>
            <div className="device-preview">
              {camOn ? (
                <video ref={videoRef} autoPlay muted playsInline />
              ) : (
                <button type="button" onClick={() => setCamOn(true)}>
                  <Camera size={14} aria-hidden="true" /> Preview camera
                </button>
              )}
            </div>
          </section>
          {canPickSpeaker && (
            <section className="device-row">
              <label htmlFor="dev-spk">
                <Speaker size={15} aria-hidden="true" /> Speaker
              </label>
              <select id="dev-spk" value={speaker} onChange={pick("audiooutput")}>
                {speakers.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.label}
                  </option>
                ))}
              </select>
            </section>
          )}
          <div className="device-check-actions">
            <button type="button" onClick={() => void playTest()}>
              <Play size={14} aria-hidden="true" /> Play test sound
            </button>
            <button type="button" className="primary" onClick={onClose}>
              Done
            </button>
          </div>
          <p className="device-check-note">Changes apply straight away, including in a meeting you're in.</p>
        </>
      )}
    </Dialog>
  );
}
