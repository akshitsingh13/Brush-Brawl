import {
  PRESET_AVATARS,
  USERNAME_MAX_LENGTH,
  USERNAME_MIN_LENGTH,
  usernameSchema,
  type Avatar,
  type GuestIdentity,
  type UpdateGuestProfileRequest,
} from '@draw-battle/shared';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { getErrorMessage } from '../../utils/errors';
import { AVATAR_DISPLAY } from './avatarDisplay';

export interface ProfileEditorProps {
  readonly isOpen: boolean;
  readonly guest: GuestIdentity;
  readonly disabled?: boolean;
  readonly returnFocusTo?: HTMLElement | null;
  readonly onClose: () => void;
  readonly onSave: (input: UpdateGuestProfileRequest) => Promise<void>;
}

/**
 * Modular lobby profile editor (separate from initial GuestEntryForm) allowing
 * an authenticated guest to update their display name and preset avatar.
 */
export function ProfileEditor({
  isOpen,
  guest,
  disabled = false,
  returnFocusTo = null,
  onClose,
  onSave,
}: ProfileEditorProps) {
  const [username, setUsername] = useState(guest.username);
  const [avatar, setAvatar] = useState<Avatar>(guest.avatar);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const wasOpenRef = useRef(false);

  useEffect(() => {
    if (isOpen) {
      setUsername(guest.username);
      setAvatar(guest.avatar);
      setValidationError(null);
      setSubmitError(null);
      wasOpenRef.current = true;
      inputRef.current?.focus();
    } else if (wasOpenRef.current) {
      wasOpenRef.current = false;
      returnFocusTo?.focus();
    }
  }, [guest.avatar, guest.username, isOpen, returnFocusTo]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !isSaving) {
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, isSaving, onClose]);

  if (!isOpen) {
    return null;
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled || isSaving) {
      return;
    }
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
    setIsSaving(true);
    try {
      await onSave({
        username: parsedUsername.data,
        avatar,
      });
      onClose();
    } catch (error) {
      setSubmitError(
        getErrorMessage(error, 'Unable to update profile. Please try again.'),
      );
    } finally {
      setIsSaving(false);
    }
  }

  const displayedError = validationError ?? submitError;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
      data-testid="profile-editor-backdrop"
      onClick={(event) => {
        if (event.target === event.currentTarget && !isSaving) {
          onClose();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="profile-editor-title"
        className="flex max-h-[85vh] w-full max-w-md flex-col gap-4 overflow-y-auto rounded-3xl border-2 border-[var(--db-border-strong,#242238)] bg-[var(--db-paper,#FFFDF7)] p-6 text-[var(--db-ink,#242238)] shadow-xl"
        data-testid="profile-editor"
      >
        <div className="flex items-center justify-between gap-2">
          <h2 id="profile-editor-title" className="text-xl font-extrabold">
            Edit Profile
          </h2>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={isSaving}
            data-testid="close-profile-editor-btn"
            onClick={onClose}
          >
            Close
          </button>
        </div>

        <form className="guest-form" onSubmit={handleSubmit} noValidate>
          <div className="field">
            <label className="field-label" htmlFor="edit-profile-username">
              Display Name
            </label>
            <input
              ref={inputRef}
              id="edit-profile-username"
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
              minLength={USERNAME_MIN_LENGTH}
              maxLength={USERNAME_MAX_LENGTH}
              disabled={disabled || isSaving}
              aria-invalid={Boolean(validationError)}
              data-testid="profile-username-input"
            />
            <p className="field-hint">
              3–16 characters: letters, numbers, and underscores only.
            </p>
          </div>

          <fieldset
            className="field avatar-fieldset"
            disabled={disabled || isSaving}
          >
            <legend className="field-label">Preset Avatar</legend>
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
                    data-testid={`profile-avatar-${presetId}`}
                    onClick={() => setAvatar(presetId)}
                  >
                    <span className="avatar-symbol" aria-hidden="true">
                      {meta.symbol}
                    </span>
                    <span className="avatar-label">{meta.label}</span>
                  </button>
                );
              })}
            </div>
          </fieldset>

          {displayedError ? (
            <p
              className="form-alert"
              role="alert"
              data-testid="profile-editor-error"
            >
              {displayedError}
            </p>
          ) : null}

          <div className="flex flex-wrap justify-end gap-2 pt-2">
            <button
              type="button"
              className="btn btn-tertiary btn-sm"
              disabled={isSaving}
              data-testid="cancel-profile-editor-btn"
              onClick={onClose}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="btn btn-primary btn-sm"
              disabled={disabled || isSaving}
              data-testid="save-profile-btn"
            >
              {isSaving ? 'Saving…' : 'Save Profile'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
