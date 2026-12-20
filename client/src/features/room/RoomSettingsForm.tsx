import {
  DIFFICULTIES,
  ROUND_COUNTS,
  ROUND_DURATION_MAX_SECONDS,
  ROUND_DURATION_MIN_SECONDS,
  type Difficulty,
  type RoomSettings,
} from '@draw-battle/shared';
import { useEffect, useState, type FormEvent } from 'react';
import { StudioButton } from '../../components/ui';
import { GaugeIcon, ListOrderedIcon, SaveIcon, TimerIcon } from './lobbyIcons';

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
      <section
        className="studio-settings-strip"
        aria-labelledby="settings-heading"
      >
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            flexWrap: 'wrap',
            gap: '8px',
            marginBottom: '12px',
          }}
        >
          <h2
            id="settings-heading"
            className="studio-settings-strip__label"
            style={{ margin: 0 }}
          >
            Match Settings
          </h2>
          <span className="studio-hint">
            Only the host can change match settings.
          </span>
        </div>
        <dl
          className="studio-settings-strip__form"
          data-testid="settings-summary"
          style={{ margin: 0 }}
        >
          <div className="studio-settings-strip__group">
            <dt className="studio-settings-strip__label">
              <GaugeIcon size={13} />
              <span>Difficulty</span>
            </dt>
            <dd style={{ margin: 0, fontWeight: 700 }}>
              {DIFFICULTY_LABELS[settings.difficulty]}
            </dd>
          </div>
          <span className="studio-settings-strip__divider" aria-hidden="true" />
          <div className="studio-settings-strip__group">
            <dt className="studio-settings-strip__label">
              <ListOrderedIcon size={13} />
              <span>Rounds</span>
            </dt>
            <dd style={{ margin: 0, fontWeight: 700 }}>
              {settings.rounds} rounds
            </dd>
          </div>
          <span className="studio-settings-strip__divider" aria-hidden="true" />
          <div className="studio-settings-strip__group">
            <dt className="studio-settings-strip__label">
              <TimerIcon size={13} />
              <span>Timer</span>
            </dt>
            <dd
              style={{
                margin: 0,
                fontFamily: 'var(--font-mono)',
                fontWeight: 700,
                color: 'var(--studio-primary)',
              }}
            >
              {settings.roundDurationSeconds}s
            </dd>
          </div>
        </dl>
      </section>
    );
  }

  return (
    <section
      className="studio-settings-strip"
      aria-labelledby="settings-heading"
    >
      <h2 id="settings-heading" className="sr-only">
        Host Match Settings
      </h2>
      <form
        className="studio-settings-strip__form"
        onSubmit={(e) => void handleSubmit(e)}
      >
        <fieldset className="studio-settings-strip__group">
          <legend className="studio-settings-strip__label">
            <GaugeIcon size={13} />
            <span>Difficulty</span>
          </legend>
          <div
            className="studio-settings-strip__pills"
            role="group"
            aria-label="Difficulty"
          >
            {DIFFICULTIES.map((level) => {
              const selected = draft.difficulty === level;
              return (
                <button
                  key={level}
                  type="button"
                  className={`studio-settings-pill ${
                    selected ? 'is-active' : ''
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

        <span className="studio-settings-strip__divider" aria-hidden="true" />

        <fieldset className="studio-settings-strip__group">
          <legend className="studio-settings-strip__label">
            <ListOrderedIcon size={13} />
            <span>Length</span>
          </legend>
          <div
            className="studio-settings-strip__pills"
            role="group"
            aria-label="Regular Rounds"
          >
            {ROUND_COUNTS.map((count) => {
              const selected = draft.rounds === count;
              return (
                <button
                  key={count}
                  type="button"
                  className={`studio-settings-pill ${
                    selected ? 'is-active' : ''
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

        <span className="studio-settings-strip__divider" aria-hidden="true" />

        <div className="studio-settings-strip__group">
          <label
            className="studio-settings-strip__label"
            htmlFor="round-duration-slider"
          >
            <TimerIcon size={13} />
            <span>
              Timer ({ROUND_DURATION_MIN_SECONDS}–{ROUND_DURATION_MAX_SECONDS}s)
            </span>
          </label>
          <div className="studio-settings-strip__timer">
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
            <span className="studio-settings-strip__timer-val">
              {draft.roundDurationSeconds}s
            </span>
          </div>
        </div>

        <StudioButton
          type="submit"
          variant="primary"
          size="sm"
          disabled={!isDirty || isSaving}
        >
          <SaveIcon size={14} />
          <span>{isSaving ? 'Saving…' : 'Save Settings'}</span>
        </StudioButton>
      </form>
    </section>
  );
}
