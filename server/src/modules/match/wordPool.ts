import type { Difficulty } from '../../generated/prisma/client.js';
import { AppError } from '../../middleware/errorHandler.js';

export const APPROVED_WORD_POOLS: Record<Difficulty, readonly string[]> = {
  easy: [
    'apple',
    'sun',
    'house',
    'tree',
    'cat',
    'fish',
    'car',
    'boat',
    'star',
    'flower',
    'moon',
    'hat',
    'cup',
    'book',
    'ball',
    'cake',
    'cloud',
    'key',
    'chair',
    'kite',
  ],
  medium: [
    'bicycle',
    'guitar',
    'rocket',
    'castle',
    'penguin',
    'umbrella',
    'volcano',
    'lighthouse',
    'backpack',
    'cactus',
    'octopus',
    'sailboat',
    'camera',
    'snowman',
    'butterfly',
    'crown',
    'compass',
    'sandwich',
    'dragon',
    'telescope',
  ],
  hard: [
    'astronaut',
    'chameleon',
    'windmill',
    'submarine',
    'accordion',
    'chandelier',
    'platypus',
    'escalator',
    'constellation',
    'microscope',
    'treehouse',
    'scarecrow',
    'carousel',
    'typewriter',
    'jellyfish',
    'hourglass',
    'helicopter',
    'observatory',
    'flamingo',
    'labyrinth',
  ],
};

export interface SelectWordParams {
  readonly difficulty: Difficulty;
  /**
   * Ordered list of words already used in the current match (ordered by roundNumber asc).
   */
  readonly usedWords: ReadonlyArray<string>;
  readonly random?: () => number;
  readonly pools?: Readonly<Record<Difficulty, readonly string[]>>;
}

function normalizeRandomIndex(length: number, random: () => number): number {
  const raw = random();
  if (!Number.isFinite(raw) || raw < 0 || raw >= 1) {
    const clamped = Math.min(
      0.999999999999,
      Math.max(0, Number.isFinite(raw) ? raw : 0),
    );
    return Math.floor(clamped * length);
  }
  return Math.floor(raw * length);
}

/**
 * Selects a word from the configured difficulty pool using the match's committed
 * round history:
 * - Never repeats a word until the difficulty pool is exhausted.
 * - Once exhausted, reshuffles the pool (modulo full cycles).
 * - Avoids immediately repeating the previous round's word when alternatives exist.
 */
export function selectWordForMatch(params: SelectWordParams): string {
  const pools = params.pools ?? APPROVED_WORD_POOLS;
  const pool = pools[params.difficulty];
  if (!Array.isArray(pool) || pool.length === 0) {
    throw new AppError(
      500,
      'INTERNAL_ERROR',
      `Word pool for difficulty "${String(params.difficulty)}" is missing or empty.`,
    );
  }

  const uniquePool = Array.from(new Set(pool));
  const poolSize = uniquePool.length;
  const usedCountInCurrentCycle = params.usedWords.length % poolSize;
  const recentCycleWords =
    usedCountInCurrentCycle === 0
      ? new Set<string>()
      : new Set(params.usedWords.slice(-usedCountInCurrentCycle));

  let candidates = uniquePool.filter((word) => !recentCycleWords.has(word));
  if (candidates.length === 0) {
    candidates = [...uniquePool];
  }

  const previousWord =
    params.usedWords.length > 0
      ? params.usedWords[params.usedWords.length - 1]
      : undefined;

  if (previousWord !== undefined && candidates.length > 1) {
    const withoutImmediateRepeat = candidates.filter(
      (word) => word !== previousWord,
    );
    if (withoutImmediateRepeat.length > 0) {
      candidates = withoutImmediateRepeat;
    }
  }

  const random = params.random ?? Math.random;
  const index = normalizeRandomIndex(candidates.length, random);
  return candidates[index]!;
}
