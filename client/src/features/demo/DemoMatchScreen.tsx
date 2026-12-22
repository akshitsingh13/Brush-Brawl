import {
  DIFFICULTIES,
  type Difficulty,
  type DrawingOperation,
} from '@draw-battle/shared';
import { useCallback, useEffect, useRef, useState } from 'react';
import { MascotAvatar, StudioButton } from '../../components/ui';
import { CanvasSurface } from '../drawing/canvas/CanvasSurface';
import type { DrawingEngine } from '../drawing/canvas/DrawingEngine';
import { replayDrawingOperations } from '../drawing/canvas/replay';
import { DrawingWorkspace } from '../drawing/components/DrawingWorkspace';
import {
  ART_MASTER_IMAGE_ALT,
  ART_MASTER_IMAGE_SRC,
} from '../drawing/roundRevealAssets';
import { formatRemainingSeconds } from '../room/roomHelpers';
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
  readonly isPlayer: boolean;
  readonly isWinner: boolean;
  readonly isTie: boolean;
  readonly operations: ReadonlyArray<DrawingOperation>;
  readonly isBlank: boolean;
  readonly evaluation: DemoEvaluationResult;
  readonly testId: string;
}

function DemoBrandMark() {
  return (
    <div className="studio-brand">
      <div className="studio-brand__mark" aria-hidden="true">
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <circle cx="13.5" cy="6.5" r=".5" fill="currentColor" />
          <circle cx="17.5" cy="10.5" r=".5" fill="currentColor" />
          <circle cx="8.5" cy="7.5" r=".5" fill="currentColor" />
          <circle cx="6.5" cy="12.5" r=".5" fill="currentColor" />
          <path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.926 0 1.648-.746 1.648-1.688 0-.437-.18-.835-.437-1.125-.29-.289-.438-.652-.438-1.125a1.64 1.64 0 0 1 1.668-1.668h1.996c3.051 0 5.555-2.503 5.555-5.554C21.965 6.012 17.461 2 12 2z" />
        </svg>
      </div>
      <span className="studio-brand__title" style={{ fontSize: '1.5rem' }}>
        Brush-Brawl
      </span>
    </div>
  );
}

function DemoCanvasPreview({
  title,
  isPlayer,
  isWinner,
  isTie,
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
    <article className="studio-demo-result-card" data-testid={testId}>
      <div className="studio-demo-result-card__head">
        <div className="studio-demo-result-card__identity">
          {isPlayer ? (
            <MascotAvatar avatar="brush" size="sm" ring="primary" alt="" />
          ) : (
            <img
              src={ART_MASTER_IMAGE_SRC}
              alt={ART_MASTER_IMAGE_ALT}
              className="studio-demo-bot-avatar"
            />
          )}
          <div className="studio-demo-result-card__titles">
            <h2 className="studio-demo-result-card__title">{title}</h2>
            {!isPlayer ? (
              <span className="studio-demo-pill studio-demo-pill--neutral">
                Local Bot
              </span>
            ) : null}
            {isWinner ? (
              <span className="studio-demo-pill studio-demo-pill--winner">
                Winner
              </span>
            ) : isTie ? (
              <span className="studio-demo-pill studio-demo-pill--tie">
                Tied
              </span>
            ) : null}
          </div>
        </div>

        <div className="studio-demo-result-card__score">
          <span
            className={`studio-demo-result-card__num ${
              isPlayer ? 'is-primary' : ''
            }`}
          >
            {evaluation.totalScore}
          </span>
          <span className="studio-demo-result-card__max">/ 100</span>
        </div>
      </div>

      <div className="studio-demo-result-canvas">
        {isBlank ? (
          <div className="studio-reveal-blank">Blank canvas</div>
        ) : (
          <canvas
            ref={canvasRef}
            className="pointer-events-none block h-full w-full select-none"
            aria-label={`${title} drawing preview`}
          />
        )}
      </div>

      <dl className="studio-demo-breakdown">
        <div className="studio-demo-breakdown__cell">
          <dt>Recognizability</dt>
          <dd>{evaluation.breakdown.recognizability}/40</dd>
        </div>
        <div className="studio-demo-breakdown__cell">
          <dt>Key Features</dt>
          <dd>{evaluation.breakdown.keyVisualFeatures}/30</dd>
        </div>
        <div className="studio-demo-breakdown__cell">
          <dt>Relevance</dt>
          <dd>{evaluation.breakdown.relevance}/15</dd>
        </div>
        <div className="studio-demo-breakdown__cell">
          <dt>Completeness</dt>
          <dd>{evaluation.breakdown.completeness}/15</dd>
        </div>
      </dl>

      <p className="studio-demo-result-card__feedback">{evaluation.feedback}</p>
    </article>
  );
}

/**
 * Isolated client-side Demo Mode experience styled with Concept B:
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

  const playerScore = session?.playerEvaluation?.totalScore ?? 0;
  const opponentScore = session?.opponentEvaluation?.totalScore ?? 0;
  const isTie = playerScore === opponentScore;

  return (
    <div className="studio-demo" data-testid="demo-match-screen">
      {/* Shared Concept B Demo Header */}
      <header className="studio-demo-header">
        <div className="studio-demo-header__left">
          <DemoBrandMark />
          <span className="studio-demo-badge" data-testid="demo-mode-badge">
            DEMO MODE
          </span>
          <span className="studio-demo-subtitle">
            {session
              ? `${DIFFICULTY_LABELS[session.difficulty]} · One-Round Preview`
              : 'Simulated Solo Preview'}
          </span>
        </div>

        {session ? (
          <h1 className="studio-match-prompt" data-testid="demo-round-word">
            Draw: {session.targetWord}
          </h1>
        ) : (
          <h1 className="sr-only" data-testid="demo-round-word">
            Draw Battle Demo
          </h1>
        )}

        {session?.stage === 'drawing' ? (
          <div className="studio-demo-header__right">
            <StudioButton
              variant="neutral"
              size="sm"
              data-testid="demo-exit-btn"
              onClick={handleExit}
            >
              Exit Demo
            </StudioButton>
          </div>
        ) : null}
      </header>

      {/* Screen A: Demo Introduction & Setup */}
      {!session ? (
        <div className="studio-demo-setup-wrap">
          <section
            className="studio-demo-setup-card"
            data-testid="demo-disclosure-card"
          >
            <div className="studio-demo-setup-card__head">
              <div>
                <div className="studio-demo-setup-card__eyebrow">
                  <span className="studio-demo-pill studio-demo-pill--primary">
                    Demo Mode
                  </span>
                  <span className="studio-demo-subtitle">
                    Simulated Solo Preview
                  </span>
                </div>
                <h2 className="studio-demo-setup-card__title">
                  Draw Battle Demo
                </h2>
              </div>

              <div className="studio-demo-bot-chip">
                <img
                  src={ART_MASTER_IMAGE_SRC}
                  alt={ART_MASTER_IMAGE_ALT}
                  className="studio-demo-bot-chip__img"
                />
                <div className="studio-demo-bot-chip__text">
                  <strong>Local AI Bot</strong>
                  <span>Offline Practice</span>
                </div>
              </div>
            </div>

            <div className="studio-demo-info-box">
              <div className="studio-demo-info-box__head">
                <span className="studio-demo-info-icon" aria-hidden="true">
                  <svg
                    width="15"
                    height="15"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2.4"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <circle cx="12" cy="12" r="10" />
                    <path d="M12 16v-4" />
                    <path d="M12 8h.01" />
                  </svg>
                </span>
                <h3 className="studio-demo-info-box__title">
                  Before you start Demo Mode
                </h3>
              </div>

              <ul className="studio-demo-info-list">
                <li>
                  The opponent is <strong>simulated</strong> locally and hidden
                  until reveal.
                </li>
                <li>
                  AI judging is <strong>simulated</strong> locally (no real AI
                  API calls are made).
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

            <div className="studio-demo-setup-card__footer">
              <div className="studio-demo-difficulty">
                <span className="studio-demo-difficulty__label">
                  Choose Word Difficulty
                </span>
                <div
                  role="radiogroup"
                  aria-label="Demo difficulty"
                  className="studio-demo-difficulty__pills"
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
                        className={`studio-demo-difficulty__btn ${
                          selected ? 'is-active' : ''
                        }`}
                        onClick={() => setDifficulty(level)}
                      >
                        {DIFFICULTY_LABELS[level]}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="studio-demo-setup-card__actions">
                <StudioButton
                  variant="neutral"
                  size="md"
                  data-testid="demo-exit-btn"
                  onClick={handleExit}
                >
                  Exit Demo
                </StudioButton>
                <StudioButton
                  variant="primary"
                  size="md"
                  data-testid="demo-start-btn"
                  onClick={() => handleStartDemo(difficulty, null)}
                >
                  Start Demo Round
                </StudioButton>
              </div>
            </div>
          </section>

          <p className="studio-demo-footnote">
            Brush-Brawl • Local Solo Demo Mode
          </p>
        </div>
      ) : session.stage === 'drawing' ? (
        /* Screen B: Demo Draw Round */
        <div
          className="studio-demo-draw-stage"
          data-testid="demo-drawing-stage"
        >
          <div className="studio-demo-subbar">
            <div className="studio-demo-subbar__copy">
              <img
                src={ART_MASTER_IMAGE_SRC}
                alt=""
                className="studio-demo-bot-avatar"
              />
              <span>
                Simulated opponent is drawing independently in the background —
                revealed together when you submit or when the{' '}
                {session.durationSeconds}s timer ends.
              </span>
            </div>

            <div className="studio-demo-subbar__actions">
              <span
                className="studio-match-timer"
                data-testid="demo-timer-display"
              >
                <svg
                  width="15"
                  height="15"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2.4"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <circle cx="12" cy="13" r="8" />
                  <path d="M12 9v4l2 2" />
                  <path d="M12 2v3" />
                </svg>
                <span>{remainingSeconds}s</span>
              </span>
              <StudioButton
                variant="primary"
                size="sm"
                data-testid="demo-submit-btn"
                onClick={() => finalizeDemoRound(engine)}
              >
                Submit Drawing
              </StudioButton>
            </div>
          </div>

          <DrawingWorkspace
            key={session.roundId}
            allowExport={false}
            onEngineReady={setEngine}
          />
        </div>
      ) : session.opponentOperations &&
        session.playerEvaluation &&
        session.opponentEvaluation ? (
        /* Screen C: Demo Result */
        <section
          className="studio-demo-results"
          data-testid="demo-results-card"
        >
          <div
            className="studio-demo-disclosure-banner"
            role="status"
            data-testid="demo-score-disclosure"
          >
            <svg
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
              style={{ flexShrink: 0 }}
            >
              <circle cx="12" cy="12" r="10" />
              <path d="M12 16v-4" />
              <path d="M12 8h.01" />
            </svg>
            <span>
              <strong>Simulated Demo Results</strong> — scores and opponent
              artwork are locally simulated (not real AI judging, not saved, and
              downloads/sharing are disabled).
            </span>
          </div>

          <div className="studio-demo-results-grid">
            <DemoCanvasPreview
              title="Your Drawing"
              isPlayer={true}
              isWinner={!isTie && playerScore > opponentScore}
              isTie={isTie}
              operations={session.playerOperations}
              isBlank={session.playerIsBlank}
              evaluation={session.playerEvaluation}
              testId="demo-player-result"
            />
            <DemoCanvasPreview
              title="Simulated Opponent"
              isPlayer={false}
              isWinner={!isTie && opponentScore > playerScore}
              isTie={isTie}
              operations={session.opponentOperations}
              isBlank={false}
              evaluation={session.opponentEvaluation}
              testId="demo-opponent-result"
            />
          </div>

          <footer className="studio-demo-results-footer">
            <span className="studio-demo-subtitle">
              Demo Mode • Results are temporary and not saved
            </span>
            <div className="studio-demo-results-footer__actions">
              <StudioButton
                variant="neutral"
                size="md"
                data-testid="demo-exit-results-btn"
                onClick={handleExit}
              >
                Exit Demo
              </StudioButton>
              <StudioButton
                variant="primary"
                size="md"
                data-testid="demo-play-again-btn"
                onClick={() =>
                  handleStartDemo(session.difficulty, session.targetWord)
                }
              >
                Play Demo Again
              </StudioButton>
            </div>
          </footer>
        </section>
      ) : null}
    </div>
  );
}
