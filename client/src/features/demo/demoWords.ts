import { APPROVED_WORD_POOLS, type Difficulty } from '@draw-battle/shared';

/**
 * Selects a random word from the shared approved word pool for the chosen difficulty,
 * avoiding an immediate repeat of the previous demo word when alternatives exist.
 */
export function selectDemoWord(
  difficulty: Difficulty,
  previousWord?: string | null,
  random: () => number = Math.random,
): string {
  const pool = APPROVED_WORD_POOLS[difficulty];
  const candidates =
    previousWord && pool.length > 1
      ? pool.filter((word) => word !== previousWord)
      : pool;

  const raw = random();
  const clamped = Number.isFinite(raw)
    ? Math.min(0.999999999999, Math.max(0, raw))
    : 0;
  const index = Math.floor(clamped * candidates.length);
  return candidates[index] ?? pool[0]!;
}
