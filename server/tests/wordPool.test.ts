import { describe, expect, it } from 'vitest';
import { AppError } from '../dist/middleware/errorHandler.js';
import {
  APPROVED_WORD_POOLS,
  selectWordForMatch,
} from '../dist/modules/match/wordPool.js';

describe('M4.3 wordPool & selectWordForMatch', () => {
  it('contains exact approved 20 unique words for easy, medium, and hard', () => {
    expect(APPROVED_WORD_POOLS.easy).toEqual([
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
    ]);
    expect(APPROVED_WORD_POOLS.medium).toEqual([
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
    ]);
    expect(APPROVED_WORD_POOLS.hard).toEqual([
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
    ]);

    for (const difficulty of ['easy', 'medium', 'hard'] as const) {
      expect(APPROVED_WORD_POOLS[difficulty]).toHaveLength(20);
      expect(new Set(APPROVED_WORD_POOLS[difficulty]).size).toBe(20);
    }
  });

  it('selects from the requested difficulty with deterministic RNG and no repeats until exhaustion', () => {
    const used: string[] = [];
    for (let i = 0; i < 20; i++) {
      const picked = selectWordForMatch({
        difficulty: 'medium',
        usedWords: used,
        random: () => 0,
      });
      expect(APPROVED_WORD_POOLS.medium).toContain(picked);
      expect(used).not.toContain(picked);
      used.push(picked);
    }
    expect(used).toHaveLength(20);
    expect(new Set(used).size).toBe(20);
  });

  it('reshuffles after exhaustion and avoids immediate repeat when alternatives exist', () => {
    // Exhaust the 20-word easy pool; last word is 'kite'
    const used = [...APPROVED_WORD_POOLS.easy];
    expect(used[used.length - 1]).toBe('kite');

    // Even if random() = 0.9999 would pick 'kite' at end, 'kite' is excluded from candidates
    const afterExhaustion = selectWordForMatch({
      difficulty: 'easy',
      usedWords: used,
      random: () => 0.9999,
    });
    expect(afterExhaustion).not.toBe('kite');
    expect(APPROVED_WORD_POOLS.easy).toContain(afterExhaustion);
  });

  it('shares word history across regular rounds and Sudden Death', () => {
    const regularWords = APPROVED_WORD_POOLS.hard.slice(0, 5);
    const sdWord1 = selectWordForMatch({
      difficulty: 'hard',
      usedWords: regularWords,
      random: () => 0,
    });
    expect(regularWords).not.toContain(sdWord1);

    const sdWord2 = selectWordForMatch({
      difficulty: 'hard',
      usedWords: [...regularWords, sdWord1],
      random: () => 0,
    });
    expect([...regularWords, sdWord1]).not.toContain(sdWord2);
  });

  it('fails safely for missing or invalid difficulty pools', () => {
    expect(() =>
      selectWordForMatch({
        difficulty: 'invalid' as 'easy',
        usedWords: [],
      }),
    ).toThrow(AppError);

    expect(() =>
      selectWordForMatch({
        difficulty: 'easy',
        usedWords: [],
        pools: { easy: [], medium: [], hard: [] },
      }),
    ).toThrow(AppError);
  });
});
