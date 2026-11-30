import KnockStatus from "./KnockStatus";

/**
 * The requester side of room access (PRD 14) as one lazy chunk: the cancelable
 * "Knocking…" card + denial feedback. The admin side (`RoomAdminPanel`) lives in
 * App's top-centre HUD stack so it can never overlap the room toast/countdown.
 */
export default function RoomAccessLayer() {
  return <KnockStatus />;
}
