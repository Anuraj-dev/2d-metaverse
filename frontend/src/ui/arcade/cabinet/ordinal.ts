const ORDINALS = ["1ST", "2ND", "3RD"];

/** Arcade-style rank label: 1ST, 2ND, 3RD, 4TH… */
export function ordinal(rank: number): string {
  return ORDINALS[rank - 1] ?? `${rank}TH`;
}
