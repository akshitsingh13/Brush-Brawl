import {
  DIFFICULTIES,
  type Difficulty,
  type DrawingOperation,
} from '@draw-battle/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { formatRemainingSeconds } from '../room/roomHelpers';
import { CanvasSurface } from '../drawing/canvas/CanvasSurface';
import type { DrawingEngine } from '../drawing/canvas/DrawingEngine';
import { replayDrawingOperations } from '../drawing/canvas/replay';
import { DrawingWorkspace } from '../drawing/components/DrawingWorkspace';
import type { DemoEvaluationResult } from './demoEvaluator';
import {
  completeDemoRoundSession,
  createDemoRoundSession,
  type DemoRoundSession,
} from './demoSession';

export interface DemoMatchScreenProps {
  readonly onExit: () => void;
}

const DIFFICULTY_LABELS: Record<Difficulty, string> = {
  easy: 'Easy',
  medium: 'Medium',
  hard: 'Hard',
};

interface DemoCanvasPreviewProps {
  readonly title: string;
  readonly operations: ReadonlyArray<DrawingOperation>;
  readonly isBlank: boolean;
  readonly evaluation: DemoEvaluationResult;
  readonly testId: string;
}

function DemoCanvasPreview({
  title,
  operations,
  isBlank,
  evaluation,
  testId,
}: DemoCanvasPreviewProps) {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) {
      return;
    }
    const surface = new CanvasSurface();
    const detach = surface.attach(canvas);
    if (isBlank || operations.length === 0) {
      surface.clearPreview();
      surface.clearArtwork();
      surface.render();
    } else {
      replayDrawingOperations(surface, operations);
    }
    return () => {
      detach();
    };
  }, [isBlank, operations]);

  return (
    <article
      className="flex min-w-0 flex-col gap-3 rounded-2xl border-2 border-[var(--db-border-strong,#242238)] bg-[var(--db-surface,#FFFFFF)] p-4"
      data-testid={testId}
    >
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-base font-extrabold text-[var(--db-ink,#242238)]">
          {title}
        </h3>
        <span className="rounded-full border border-[var(--db-border-strong,#242238)] bg-[var(--db-accent-soft,#EEF2FF)] px-3 py-1 text-sm font-black text-[var(--db-accent,#4F46E5)]">
          {evaluation.totalScore} / 100
        </span>
      </div>

      <div className="drawing-canvas-frame">
        <canvas
          ref={canvasRef}
          className="drawing-canvas"
          aria-label={`${title} drawing preview`}
        />
      </div>

      <dl className="grid grid-cols-2 gap-2 text-xs text-[var(--db-ink-muted,#5A5672)]">
        <div className="flex justify-between rounded-lg bg-[var(--db-paper,#FFFDF7)] px-2.5 py-1.5">
          <dt>Recognizability</dt>
          <dd className="font-bold text-[var(--db-ink,#242238)]">
            {evaluation.breakdown.recognizability}/40
          </dd>
        </div>
        <div className="flex justify-between rounded-lg bg-[var(--db-paper,#FFFDF7)] px-2.5 py-1.5">
          <dt>Key Features</dt>
          <dd className="font-bold text-[var(--db-ink,#242238)]">
            {evaluation.breakdown.keyVisualFeatures}/30
          </dd>
        </div>
        <div className="flex justify-between rounded-lg bg-[var(--db-paper,#FFFDF7)] px-2.5 py-1.5">
          <dt>Relevance</dt>
          <dd className="font-bold text-[var(--db-ink,#242238)]">
            {evaluation.breakdown.relevance}/15
          </dd>
        </div>
        <div className="flex justify-between rounded-lg bg-[var(--db-paper,#FFFDF7)] px-2.5 py-1.5">
          <dt>Completeness</dt>
          <dd className="font-bold text-[var(--db-ink,#242238)]">
            {evaluation.breakdown.completeness}/15
          </dd>
        </div>
      </dl>

      <p className="text-xs text-[var(--db-ink-muted,#5A5672)]">
        {evaluation.feedback}
      </p>
    </article>
  );
}

/**
 * Isolated client-side Demo Mode experience:
 * - Reuses DrawingWorkspace and canonical CanvasSurface replay.
 * - Simulates opponent drawing and rubric scoring locally without AI APIs,
 *   Socket.IO rooms, guest sessions, or database persistence.
 */
export function DemoMatchScreen({ onExit }: DemoMatchScreenProps) {
  const [difficulty, setDifficulty] = useState<Difficulty>('medium');
  const [session, setSession] = useState<DemoRoundSession | null>(null);
  const [engine, setEngine] = useState<DrawingEngine | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const finalizeDemoRound = useCallback(
    (activeEngine: DrawingEngine | null) => {
      activeEngine?.setReadOnly(true);
      const operations = activeEngine ? activeEngine.getOperations() : [];
      const isBlank =
        operations.filter((op) => op.type !== 'clear').length === 0;
      setSession((prev) =>
        prev ? completeDemoRoundSession(prev, { operations, isBlank }) : prev,
      );
    },
    [],
  );

  useEffect(() => {
    if (!session || session.stage !== 'drawing') {
      return;
    }
    setNowMs(Date.now());
    const interval = setInterval(() => {
      const currentNow = Date.now();
      setNowMs(currentNow);
      if (currentNow >= session.endsAtMs) {
        finalizeDemoRound(engine);
      }
    }, 250);
    return () => clearInterval(interval);
  }, [engine, finalizeDemoRound, session]);

  function handleStartDemo(
    chosenDifficulty: Difficulty = difficulty,
    previousWord: string | null = null,
  ) {
    setEngine(null);
    setNowMs(Date.now());
    setSession(
      createDemoRoundSession({
        difficulty: chosenDifficulty,
        previousWord,
      }),
    );
  }

  function handleExit() {
    setSession(null);
    setEngine(null);
    onExit();
  }

  const remainingSeconds =
    session && session.stage === 'drawing'
      ? formatRemainingSeconds(new Date(session.endsAtMs).toISOString(), nowMs)
      : 0;

  return (
    <div className="flex flex-col gap-4" data-testid="demo-match-screen">
      <header className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border-2 border-[var(--db-border-strong,#242238)] bg-[var(--db-paper,#FFFDF7)] px-4 py-3">
        <div className="flex flex-col gap-1">
          <div className="flex items-center gap-2">
            <span
              className="rounded-full border border-[var(--db-border-strong,#242238)] bg-[var(--db-accent-soft,#EEF2FF)] px-2.5 py-0.5 text-xs font-black uppercase tracking-wider text-[var(--db-accent,#4F46E5)]"
              data-testid="demo-mode-badge"
            >
              DEMO MODE
            </span>
            <span className="text-xs font-bold uppercase tracking-wider text-[var(--db-ink-muted,#5A5672)]">
              {session
                ? `${DIFFICULTY_LABELS[session.difficulty]} · One-Round Preview`
                : 'Simulated Solo Preview'}
            </span>
          </div>
          <h1
            className="text-xl font-extrabold text-[var(--db-ink,#242238)]"
            data-testid="demo-round-word"
          >
            {session ? `Draw: ${session.targetWord}` : 'Draw Battle Demo'}
          </h1>
        </div>

        <div className="flex items-center gap-2">
          {session?.stage === 'drawing' ? (
            <>
              <span
                className="rounded-full border-2 border-[var(--db-border-strong,#242238)] bg-[var(--db-surface,#FFFFFF)] px-3 py-1 text-sm font-extrabold text-[var(--db-ink,#242238)]"
                data-testid="demo-timer-display"
              >
                {remainingSeconds}s
              </span>
              <button
                type="button"
                className="btn btn-primary btn-sm"
                data-testid="demo-submit-btn"
                onClick={() => finalizeDemoRound(engine)}
              >
                Submit Drawing
              </button>
            </>
          ) : null}

          <button
            type="button"
            className="btn btn-tertiary btn-sm"
            data-testid="demo-exit-btn"
            onClick={handleExit}
          >
            Exit Demo
          </button>
        </div>
      </header>

      {!session ? (
        <section
          className="flex flex-col gap-4 rounded-3xl border-2 border-[var(--db-border-strong,#242238)] bg-[var(--db-paper,#FFFDF7)] p-6"
          data-testid="demo-disclosure-card"
        >
          <div className="flex flex-col gap-2">
            <h2 className="text-lg font-extrabold text-[var(--db-ink,#242238)]">
              Before you start Demo Mode
            </h2>
            <ul className="m-0 flex list-disc flex-col gap-1.5 pl-5 text-sm text-[var(--db-ink-muted,#5A5672)]">
              <li>
                The opponent is <strong>simulated</strong> locally and hidden
                until reveal.
              </li>
              <li>
                AI judging is <strong>simulated</strong> locally (no real AI API
                calls are made).
              </li>
              <li>
                Demo results are <strong>temporary and not saved</strong>;
                downloads and sharing are disabled.
              </li>
              <li>
                This is <strong>not a live multiplayer match</strong> and does
                not create a guest session or room.
              </li>
            </ul>
          </div>

          <div className="flex flex-col gap-2">
            <span className="text-sm font-bold text-[var(--db-ink,#242238)]">
              Choose Word Difficulty
            </span>
            <div
              role="radiogroup"
              aria-label="Demo difficulty"
              className="grid grid-cols-3 gap-2"
            >
              {DIFFICULTIES.map((level) => {
                const selected = difficulty === level;
                return (
                  <button
                    key={level}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    data-testid={`demo-difficulty-${level}`}
                    className={`rounded-xl border-2 px-3 py-2 text-sm font-bold transition-colors ${
                      selected
                        ? 'border-[var(--db-accent,#4F46E5)] bg-[var(--db-accent-soft,#EEF2FF)] text-[var(--db-accent,#4F46E5)]'
                        : 'border-[var(--db-border,#E5E7EB)] bg-[var(--db-surface,#FFFFFF)] text-[var(--db-ink,#242238)]'
                    }`}
                    onClick={() => setDifficulty(level)}
                  >
                    {DIFFICULTY_LABELS[level]}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="flex flex-wrap justify-end gap-2 pt-2">
            <button
              type="button"
              className="btn btn-primary"
              data-testid="demo-start-btn"
              onClick={() => handleStartDemo(difficulty, null)}
            >
              Start Demo Round
            </button>
          </div>
        </section>
      ) : session.stage === 'drawing' ? (
        <div className="flex flex-col gap-3" data-testid="demo-drawing-stage">
          <p className="text-xs font-medium text-[var(--db-ink-muted,#5A5672)]">
            Simulated opponent is drawing independently in the background —
            revealed together when you submit or when the{' '}
            {session.durationSeconds}s timer ends.
          </p>
          <DrawingWorkspace
            key={session.roundId}
            allowExport={false}
            onEngineReady={setEngine}
          />
        </div>
      ) : session.opponentOperations &&
        session.playerEvaluation &&
        session.opponentEvaluation ? (
        <section
          className="flex min-w-0 flex-col gap-4"
          data-testid="demo-results-card"
        >
          <div
            className="banner banner-info"
            role="status"
            data-testid="demo-score-disclosure"
          >
            <span>
              Simulated Demo Results — scores and opponent artwork are locally
              simulated (not real AI judging, not saved, and downloads/sharing
              are disabled).
            </span>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <DemoCanvasPreview
              title="Your Drawing"
              operations={session.playerOperations}
              isBlank={session.playerIsBlank}
              evaluation={session.playerEvaluation}
              testId="demo-player-result"
            />
            <DemoCanvasPreview
              title="Simulated Opponent"
              operations={session.opponentOperations}
              isBlank={false}
              evaluation={session.opponentEvaluation}
              testId="demo-opponent-result"
            />
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2">
            <button
              type="button"
              className="btn btn-secondary"
              data-testid="demo-exit-results-btn"
              onClick={handleExit}
            >
              Exit Demo
            </button>
            <button
              type="button"
              className="btn btn-primary"
              data-testid="demo-play-again-btn"
              onClick={() =>
                handleStartDemo(session.difficulty, session.targetWord)
              }
            >
              Play Demo Again
            </button>
          </div>
        </section>
      ) : null}
    </div>
  );
}
