import { useEffect, useRef, useState } from "react";
import { Armchair, Users } from "lucide-react";
import { bus } from "../game/eventBus";
import { sharedNet } from "../net/shared";
import {
  meetingReadiness,
  nameList,
  readinessKey,
  type Readiness,
  type ReadinessPlayer,
} from "../game/meetingReadiness";

/**
 * While you sit in a room and no meeting is running or counting down, say what
 * the room is waiting for: "2 of 3 seated · waiting for Diego to sit". Meetings
 * start automatically only when EVERYONE inside is seated (server rule), so in
 * a big room one person left standing silently blocks it — this names them.
 * Light on purpose (entry chunk): bus + net listeners, pure decisions in
 * game/meetingReadiness.
 */
export default function MeetingReadiness({ enabled }: { enabled: boolean }) {
  const [view, setView] = useState<Readiness>({ kind: "hidden" });
  const keyRef = useRef("h");

  useEffect(() => {
    const net = sharedNet();
    let roomId: string | null = null;
    let players: ReadinessPlayer[] = [];
    const seats = new Map<string, Map<number, string>>();

    const recompute = () => {
      const seatedIds = new Set(roomId ? (seats.get(roomId)?.values() ?? []) : []);
      const next = meetingReadiness({ roomId, players, seatedIds });
      const key = readinessKey(next);
      if (key === keyRef.current) return;
      keyRef.current = key;
      setView(next);
    };

    const offs = [
      bus.on("sat", (p: { roomId: string }) => {
        roomId = p.roomId;
        recompute();
      }),
      bus.on("stood", () => {
        roomId = null;
        recompute();
      }),
      bus.on("room-left", () => {
        roomId = null;
        recompute();
      }),
      net.on("seat-update", (p: { roomId: string; seatId: number; playerId: string | null }) => {
        const room = seats.get(p.roomId) ?? new Map<number, string>();
        if (p.playerId) {
          // A player holds one seat at a time: drop any older seat of theirs.
          for (const [sid, pid] of room) if (pid === p.playerId) room.delete(sid);
          room.set(p.seatId, p.playerId);
        } else room.delete(p.seatId);
        seats.set(p.roomId, room);
        recompute();
      }),
      bus.on(
        "positions",
        (p: { players: { id: string; name?: string; self: boolean; zone?: string }[] }) => {
          players = p.players.map((q) => ({ id: q.id, name: q.name ?? q.id, self: q.self, zone: q.zone ?? "" }));
          if (roomId) recompute();
        },
      ),
    ];
    return () => offs.forEach((off) => off());
  }, []);

  if (!enabled || view.kind === "hidden" || view.kind === "ready") return null;

  return (
    <div className="meeting-readiness" role="status" data-testid="meeting-readiness">
      <span className="meeting-readiness-icon" aria-hidden="true">
        {view.kind === "alone" ? <Armchair size={16} /> : <Users size={16} />}
      </span>
      {view.kind === "alone" ? (
        <span className="meeting-readiness-text">
          <strong>Waiting for someone to sit</strong>
          <span>
            {view.standing.length > 0
              ? `${nameList(view.standing)} ${view.standing.length === 1 ? "is" : "are"} here but standing. A meeting starts once two people are seated.`
              : "A meeting starts automatically once a second person sits down."}
          </span>
        </span>
      ) : (
        <span className="meeting-readiness-text">
          <strong>
            {view.seated} of {view.total} seated
          </strong>
          <span>
            Waiting for {nameList(view.standing)} to sit. Everyone in the room needs a seat to start.
          </span>
        </span>
      )}
    </div>
  );
}
