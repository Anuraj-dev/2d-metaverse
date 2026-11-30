import { useEffect, useState } from "react";
import { speakingState } from "../media/speakingState";
import { localModeration } from "../media/localModeration";

/**
 * The active-speaker set as React state, with muted/blocked players removed for
 * this viewer (PRD 25.13) — the same filter the world rings use (SpeakingBridge).
 * Re-renders only when the filtered membership actually changes.
 */
export function useSpeakingIds(): ReadonlySet<string> {
  const [ids, setIds] = useState<ReadonlySet<string>>(() => new Set(localModeration.filterSpeaking(speakingState.speaking)));
  useEffect(() => {
    const update = () =>
      setIds((prev) => {
        const next = new Set(localModeration.filterSpeaking(speakingState.speaking));
        return next.size === prev.size && [...next].every((id) => prev.has(id)) ? prev : next;
      });
    const offSpeaking = speakingState.subscribe(update);
    const offModeration = localModeration.subscribe(update);
    return () => {
      offSpeaking();
      offModeration();
    };
  }, []);
  return ids;
}
