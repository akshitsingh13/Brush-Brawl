import {
  PRESET_AVATARS,
  USERNAME_MAX_LENGTH,
  USERNAME_MIN_LENGTH,
  usernameSchema,
  type Avatar,
  type CreateGuestRequest,
} from '@draw-battle/shared';
import { useState, type FormEvent } from 'react';
import { getErrorMessage } from '../../utils/errors';
import { AVATAR_DISPLAY } from './avatarDisplay';

export interface GuestEntryFormProps {
  initialUsername?: string;
  initialAvatar?: Avatar;
  initialError?: string | null;
  onSubmit: (input: CreateGuestRequest) => Promise<void>;
}

export function GuestEntryForm({
  initialUsername = '',
  initialAvatar = PRESET_AVATARS[0],
  initialError = null,
  onSubmit,
}: GuestEntryFormProps) {
  const [username, setUsername] = useState(initialUsername);
  const [avatar, setAvatar] = useState<Avatar>(initialAvatar);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(initialError);
  const [isSubmitting, setIsSubmitting] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitError(null);

    const parsedUsername = usernameSchema.safeParse(username);
    if (!parsedUsername.success) {
      setValidationError(
        parsedUsername.error.issues[0]?.message ??
          `Username must be ${USERNAME_MIN_LENGTH}-${USERNAME_MAX_LENGTH} characters using letters, numbers, and underscores only`,
      );
      return;
    }

    setValidationError(null);
    setIsSubmitting(true);

    try {
      await onSubmit({
        username: parsedUsername.data,
        avatar,
      });
    } catch (error) {
      setSubmitError(
        getErrorMessage(
          error,
          'Unable to start guest session. Please try again.',
        ),
      );
    } finally {
      setIsSubmitting(false);
    }
  }

  const displayedError = validationError ?? submitError;

  return (
    <form className="guest-form" onSubmit={handleSubmit} noValidate>
      <div className="field">
        <label className="field-label" htmlFor="guest-username">
          Username
        </label>
        <input
          id="guest-username"
          name="username"
          type="text"
          className="text-input"
          value={username}
          onChange={(event) => {
            setUsername(event.target.value);
            if (validationError) {
              setValidationError(null);
            }
          }}
          placeholder="e.g. Sketch_Master"
          autoComplete="nickname"
          minLength={USERNAME_MIN_LENGTH}
          maxLength={USERNAME_MAX_LENGTH}
          disabled={isSubmitting}
          aria-invalid={Boolean(validationError)}
          aria-describedby={
            displayedError
              ? 'guest-username-hint guest-form-error'
              : 'guest-username-hint'
          }
        />
        <p id="guest-username-hint" className="field-hint">
          3–16 characters: letters, numbers, and underscores only.
        </p>
      </div>

      <fieldset className="field avatar-fieldset" disabled={isSubmitting}>
        <legend className="field-label">Choose your avatar</legend>
        <div className="avatar-grid">
          {PRESET_AVATARS.map((presetId) => {
            const meta = AVATAR_DISPLAY[presetId];
            const isSelected = avatar === presetId;

            return (
              <button
                key={presetId}
                type="button"
                className={
                  isSelected ? 'avatar-option is-selected' : 'avatar-option'
                }
                aria-pressed={isSelected}
                onClick={() => setAvatar(presetId)}
              >
                <span className="avatar-symbol" aria-hidden="true">
                  {meta.symbol}
                </span>
                <span className="avatar-name">{meta.label}</span>
              </button>
            );
          })}
        </div>
      </fieldset>

      {displayedError ? (
        <p id="guest-form-error" className="form-error" role="alert">
          {displayedError}
        </p>
      ) : null}

      <button type="submit" className="primary-button" disabled={isSubmitting}>
        {isSubmitting ? 'Creating guest session…' : 'Continue as Guest'}
      </button>
    </form>
  );
}
