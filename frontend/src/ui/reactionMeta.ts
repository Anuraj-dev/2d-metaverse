import { Flame, Heart, Laugh, PartyPopper, ThumbsUp, type LucideIcon } from "lucide-react";
import { MEETING_REACTIONS, type MeetingReaction } from "@metaverse/shared";

/** Icon + label + accent for each wire reaction id (no emoji glyphs in chrome). */
export const REACTION_META: Record<MeetingReaction, { Icon: LucideIcon; label: string; color: string }> = {
  "thumbs-up": { Icon: ThumbsUp, label: "Thumbs up", color: "#557f32" },
  heart: { Icon: Heart, label: "Love it", color: "#c2453d" },
  laugh: { Icon: Laugh, label: "Haha", color: "#c99a2e" },
  party: { Icon: PartyPopper, label: "Celebrate", color: "#8a5fb0" },
  flame: { Icon: Flame, label: "Fire", color: "#d0662b" },
};

export const REACTIONS: readonly MeetingReaction[] = MEETING_REACTIONS;

