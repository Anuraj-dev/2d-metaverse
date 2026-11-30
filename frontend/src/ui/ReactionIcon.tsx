import type { MeetingReaction } from "@metaverse/shared";
import { REACTION_META } from "./reactionMeta";

export default function ReactionIcon({ reaction, size = 18 }: { reaction: MeetingReaction; size?: number }) {
  const { Icon, color } = REACTION_META[reaction];
  return <Icon size={size} color={color} fill={reaction === "heart" ? color : "none"} strokeWidth={2.4} aria-hidden="true" />;
}
