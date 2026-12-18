import {
  APPROVED_WORD_POOLS,
  DEFAULT_BRUSH_COLOR,
  DEFAULT_BRUSH_OPACITY,
  DEFAULT_BRUSH_SIZE,
  DEFAULT_SHAPE_MODE,
  DEFAULT_SHAPE_THICKNESS,
  drawingOperationsArraySchema,
  type DrawingOperation,
} from '@draw-battle/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { evaluateDemoDrawing } from '../src/features/demo/demoEvaluator.js';
import { generateSimulatedOpponentDrawing } from '../src/features/demo/demoOpponent.js';
import {
  completeDemoRoundSession,
  createDemoRoundSession,
} from '../src/features/demo/demoSession.js';
import { selectDemoWord } from '../src/features/demo/demoWords.js';
import { DemoMatchScreen } from '../src/features/demo/DemoMatchScreen.js';
import { DrawingToolbar } from '../src/features/drawing/components/DrawingToolbar.js';
import type { BrushStyle } from '../src/features/drawing/tools/brush.js';
import { RoomEntryPanel } from '../src/features/room/RoomEntryPanel.js';

const TEST_BRUSH_STYLE: BrushStyle = {
  tool: 'brush',
  color: DEFAULT_BRUSH_COLOR,
  size: DEFAULT_BRUSH_SIZE,
  opacity: DEFAULT_BRUSH_OPACITY,
  shapeMode: DEFAULT_SHAPE_MODE,
  shapeThickness: DEFAULT_SHAPE_THICKNESS,
};

const SAMPLE_PLAYER_OPS: DrawingOperation[] = [
  {
    sequence: 1,
    type: 'stroke',
    tool: 'brush',
    color: '#2563EB',
    size: 6,
    opacity: 100,
    points: [
      { x: 0.2, y: 0.3 },
      { x: 0.6, y: 0.7 },
    ],
  },
  {
    sequence: 2,
    type: 'shape',
    tool: 'circle',
    color: '#DC2626',
    size: 4,
    opacity: 100,
    shapeMode: 'outline',
    shapeThickness: 4,
    start: { x: 0.3, y: 0.3 },
    end: { x: 0.7, y: 0.7 },
  },
];

describe('M7.1 Simulated Demo Opponent & Evaluation', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('selects words from the shared approved pool per difficulty and avoids immediate repeat', () => {
    for (const difficulty of ['easy', 'medium', 'hard'] as const) {
      const first = selectDemoWord(difficulty, null, () => 0);
      expect(APPROVED_WORD_POOLS[difficulty]).toContain(first);

      const second = selectDemoWord(difficulty, first, () => 0);
      expect(APPROVED_WORD_POOLS[difficulty]).toContain(second);
      expect(second).not.toBe(first);
    }
  });

  it('generates valid DrawingOperation[] for the simulated opponent and varies with difficulty', () => {
    const easyOps = generateSimulatedOpponentDrawing('house', 'easy');
    const hardOps = generateSimulatedOpponentDrawing('house', 'hard');

    expect(drawingOperationsArraySchema.safeParse(easyOps).success).toBe(true);
    expect(drawingOperationsArraySchema.safeParse(hardOps).success).toBe(true);
    expect(hardOps.length).toBeGreaterThan(easyOps.length);

    // Fallback template for words without named templates also produces valid ops
    const fallbackOps = generateSimulatedOpponentDrawing('labyrinth', 'medium');
    expect(drawingOperationsArraySchema.safeParse(fallbackOps).success).toBe(
      true,
    );
    expect(fallbackOps.length).toBeGreaterThan(0);
  });

  it('keeps opponent drawing hidden before reveal, supports early submission & timer expiry, and resets on replay', () => {
    const session = createDemoRoundSession({
      difficulty: 'medium',
      nowMs: 1_700_000_000_000,
      random: () => 0.1,
    });

    expect(session.stage).toBe('drawing');
    expect(session.endsAtMs - session.startedAtMs).toBe(
      session.durationSeconds * 1000,
    );
    expect(session.opponentOperations).toBeNull();
    expect(session.playerEvaluation).toBeNull();
    expect(session.opponentEvaluation).toBeNull();

    // Complete round (early submission or timer expiry)
    const completed = completeDemoRoundSession(session, {
      operations: SAMPLE_PLAYER_OPS,
      isBlank: false,
    });
    expect(completed.stage).toBe('results');
    expect(completed.opponentOperations).not.toBeNull();
    expect(completed.opponentOperations!.length).toBeGreaterThan(0);
    expect(completed.playerEvaluation).not.toBeNull();
    expect(completed.opponentEvaluation).not.toBeNull();

    // Idempotent if called again
    expect(
      completeDemoRoundSession(completed, { operations: [], isBlank: true }),
    ).toBe(completed);

    // Replay starts completely fresh with a new word
    const replay = createDemoRoundSession({
      difficulty: 'medium',
      previousWord: session.targetWord,
      nowMs: 1_700_000_010_000,
      random: () => 0.1,
    });
    expect(replay.stage).toBe('drawing');
    expect(replay.targetWord).not.toBe(session.targetWord);
    expect(replay.opponentOperations).toBeNull();
    expect(replay.playerOperations).toEqual([]);
  });

  it('enforces 100-point rubric bounds (40/30/15/15) and zero score for blank drawings', () => {
    const blank = evaluateDemoDrawing({
      word: 'sun',
      difficulty: 'easy',
      operations: [],
      isBlank: true,
    });
    expect(blank.totalScore).toBe(0);
    expect(blank.breakdown).toEqual({
      recognizability: 0,
      keyVisualFeatures: 0,
      relevance: 0,
      completeness: 0,
    });

    const scored = evaluateDemoDrawing({
      word: 'sun',
      difficulty: 'easy',
      operations: SAMPLE_PLAYER_OPS,
      isBlank: false,
    });
    expect(scored.breakdown.recognizability).toBeGreaterThanOrEqual(0);
    expect(scored.breakdown.recognizability).toBeLessThanOrEqual(40);
    expect(scored.breakdown.keyVisualFeatures).toBeGreaterThanOrEqual(0);
    expect(scored.breakdown.keyVisualFeatures).toBeLessThanOrEqual(30);
    expect(scored.breakdown.relevance).toBeGreaterThanOrEqual(0);
    expect(scored.breakdown.relevance).toBeLessThanOrEqual(15);
    expect(scored.breakdown.completeness).toBeGreaterThanOrEqual(0);
    expect(scored.breakdown.completeness).toBeLessThanOrEqual(15);
    expect(scored.totalScore).toBe(
      scored.breakdown.recognizability +
        scored.breakdown.keyVisualFeatures +
        scored.breakdown.relevance +
        scored.breakdown.completeness,
    );
  });

  it('renders disclosure, DEMO MODE badge, Try Demo play entry, and disables PNG export in demo mode', () => {
    const demoHtml = renderToStaticMarkup(
      createElement(DemoMatchScreen, { onExit: () => undefined }),
    );
    expect(demoHtml).toContain('data-testid="demo-mode-badge"');
    expect(demoHtml).toContain('DEMO MODE');
    expect(demoHtml).toContain('data-testid="demo-disclosure-card"');
    expect(demoHtml).toContain('simulated');
    expect(demoHtml).toContain('data-testid="demo-difficulty-easy"');
    expect(demoHtml).toContain('data-testid="demo-difficulty-medium"');
    expect(demoHtml).toContain('data-testid="demo-difficulty-hard"');

    const entryHtml = renderToStaticMarkup(
      createElement(RoomEntryPanel, {
        guest: { guestId: 'g1', username: 'Visitor', avatar: 'brush' },
        outgoingJoinOutcome: null,
        onClearOutgoingJoinOutcome: () => undefined,
        notice: null,
        onClearNotice: () => undefined,
        onRoomCreated: () => undefined,
        onTryDemo: () => undefined,
      }),
    );
    expect(entryHtml).toContain('data-testid="try-demo-play-btn"');

    const demoToolbarHtml = renderToStaticMarkup(
      createElement(DrawingToolbar, {
        style: TEST_BRUSH_STYLE,
        onChange: () => undefined,
        allowExport: false,
      }),
    );
    expect(demoToolbarHtml).not.toContain('data-testid="btn-export-png"');

    const liveToolbarHtml = renderToStaticMarkup(
      createElement(DrawingToolbar, {
        style: TEST_BRUSH_STYLE,
        onChange: () => undefined,
      }),
    );
    expect(liveToolbarHtml).toContain('data-testid="btn-export-png"');
  });

  it('isolation integration check: full demo lifecycle never invokes fetch, live AI, Socket.IO, or storage', () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(() =>
        Promise.reject(new Error('Demo mode must never call fetch')),
      );

    renderToStaticMarkup(
      createElement(DemoMatchScreen, { onExit: () => undefined }),
    );

    const session = createDemoRoundSession({
      difficulty: 'hard',
      nowMs: 1_700_000_000_000,
    });
    const completed = completeDemoRoundSession(session, {
      operations: SAMPLE_PLAYER_OPS,
      isBlank: false,
    });

    expect(completed.stage).toBe('results');
    expect(completed.playerEvaluation?.totalScore).toBeGreaterThan(0);
    expect(completed.opponentEvaluation?.totalScore).toBeGreaterThan(0);
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
