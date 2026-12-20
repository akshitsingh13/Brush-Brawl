import {
  PRESET_AVATARS,
  USERNAME_MAX_LENGTH,
  USERNAME_MIN_LENGTH,
  usernameSchema,
  type Avatar,
  type CreateGuestRequest,
} from '@draw-battle/shared';
import { useState, type FormEvent } from 'react';
import { MascotAvatar, StudioButton } from '../../components/ui';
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
    <form className="studio-form" onSubmit={handleSubmit} noValidate>
      <div className="studio-field">
        <label className="studio-label" htmlFor="guest-username">
          Username
        </label>
        <input
          id="guest-username"
          name="username"
          type="text"
          className="studio-input"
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
        <p id="guest-username-hint" className="studio-hint">
          3–16 characters: letters, numbers, and underscores only.
        </p>
      </div>

      <fieldset className="studio-field" disabled={isSubmitting}>
        <legend className="studio-label">Choose your mascot</legend>
        <div className="studio-avatar-grid">
          {PRESET_AVATARS.map((presetId) => {
            const meta = AVATAR_DISPLAY[presetId];
            const isSelected = avatar === presetId;

            return (
              <button
                key={presetId}
                type="button"
                className={
                  isSelected
                    ? 'studio-avatar-option is-selected'
                    : 'studio-avatar-option'
                }
                aria-pressed={isSelected}
                onClick={() => setAvatar(presetId)}
              >
                <MascotAvatar
                  avatar={presetId}
                  size="md"
                  ring={isSelected ? 'primary' : 'outline'}
                  alt=""
                />
                <span className="studio-avatar-option__name">
                  {meta.mascotName}
                </span>
              </button>
            );
          })}
        </div>
      </fieldset>

      {displayedError ? (
        <p id="guest-form-error" className="studio-alert" role="alert">
          {displayedError}
        </p>
      ) : null}

      <StudioButton
        type="submit"
        variant="primary"
        size="lg"
        disabled={isSubmitting}
      >
        {isSubmitting ? 'Creating guest session…' : 'Continue as Guest'}
      </StudioButton>
    </form>
  );
}
