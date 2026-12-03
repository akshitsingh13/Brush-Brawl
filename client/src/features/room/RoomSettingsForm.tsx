import {
  DIFFICULTIES,
  ROUND_COUNTS,
  ROUND_DURATION_MAX_SECONDS,
  ROUND_DURATION_MIN_SECONDS,
  type Difficulty,
  type RoomSettings,
} from '@draw-battle/shared';
import { useEffect, useState, type FormEvent } from 'react';

export interface RoomSettingsFormProps {
  settings: RoomSettings;
  isHost: boolean;
  isSaving: boolean;
  onSaveSettings: (settings: RoomSettings) => Promise<void>;
}

const DIFFICULTY_LABELS: Record<Difficulty, string> = {
  easy: 'Easy',
  medium: 'Medium',
  hard: 'Hard',
};

export function RoomSettingsForm({
  settings,
  isHost,
  isSaving,
  onSaveSettings,
}: RoomSettingsFormProps) {
  const [draft, setDraft] = useState<RoomSettings>(settings);

  // Always sync local draft to authoritative server settings when server state updates,
  // preventing stale local edits from overwriting newer server state.
  useEffect(() => {
    setDraft(settings);
  }, [settings]);

  const isDirty =
    draft.difficulty !== settings.difficulty ||
    draft.rounds !== settings.rounds ||
    draft.roundDurationSeconds !== settings.roundDurationSeconds;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!isHost || !isDirty || isSaving) {
      return;
    }
    await onSaveSettings(draft);
  }

  if (!isHost) {
    return (
      <section className="panel-card" aria-labelledby="settings-heading">
        <h2 id="settings-heading" className="panel-title">
          Match Settings
        </h2>
        <p className="panel-copy">Only the host can change match settings.</p>
        <dl className="settings-summary" data-testid="settings-summary">
          <div className="settings-summary-row">
            <dt>Difficulty</dt>
            <dd>{DIFFICULTY_LABELS[settings.difficulty]}</dd>
          </div>
          <div className="settings-summary-row">
            <dt>Rounds</dt>
            <dd>{settings.rounds} rounds</dd>
          </div>
          <div className="settings-summary-row">
            <dt>Round Timer</dt>
            <dd>{settings.roundDurationSeconds} seconds</dd>
          </div>
        </dl>
      </section>
    );
  }

  return (
    <section className="panel-card" aria-labelledby="settings-heading">
      <h2 id="settings-heading" className="panel-title">
        Host Match Settings
      </h2>
      <form className="settings-form" onSubmit={(e) => void handleSubmit(e)}>
        <fieldset className="field">
          <legend className="field-label">Difficulty</legend>
          <div className="segmented-group" role="group" aria-label="Difficulty">
            {DIFFICULTIES.map((level) => {
              const selected = draft.difficulty === level;
              return (
                <button
                  key={level}
                  type="button"
                  className={`segmented-btn ${
                    selected ? 'segmented-btn--active' : ''
                  }`}
                  aria-pressed={selected}
                  disabled={isSaving}
                  onClick={() =>
                    setDraft((prev) => ({ ...prev, difficulty: level }))
                  }
                >
                  {DIFFICULTY_LABELS[level]}
                </button>
              );
            })}
          </div>
        </fieldset>

        <fieldset className="field">
          <legend className="field-label">Regular Rounds</legend>
          <div
            className="segmented-group"
            role="group"
            aria-label="Regular Rounds"
          >
            {ROUND_COUNTS.map((count) => {
              const selected = draft.rounds === count;
              return (
                <button
                  key={count}
                  type="button"
                  className={`segmented-btn ${
                    selected ? 'segmented-btn--active' : ''
                  }`}
                  aria-pressed={selected}
                  disabled={isSaving}
                  onClick={() =>
                    setDraft((prev) => ({ ...prev, rounds: count }))
                  }
                >
                  {count} Rounds
                </button>
              );
            })}
          </div>
        </fieldset>

        <div className="field">
          <label className="field-label" htmlFor="round-duration-slider">
            Round Duration:{' '}
            <span className="numeric-value">{draft.roundDurationSeconds}s</span>
          </label>
          <input
            id="round-duration-slider"
            type="range"
            min={ROUND_DURATION_MIN_SECONDS}
            max={ROUND_DURATION_MAX_SECONDS}
            step={5}
            value={draft.roundDurationSeconds}
            disabled={isSaving}
            onChange={(e) =>
              setDraft((prev) => ({
                ...prev,
                roundDurationSeconds: Number(e.target.value),
              }))
            }
          />
          <p className="field-hint">
            {ROUND_DURATION_MIN_SECONDS}–{ROUND_DURATION_MAX_SECONDS} seconds
            per round
          </p>
        </div>

        <button
          type="submit"
          className="btn btn-primary"
          disabled={!isDirty || isSaving}
        >
          {isSaving ? 'Saving Settings…' : 'Save Settings'}
        </button>
      </form>
    </section>
  );
}
