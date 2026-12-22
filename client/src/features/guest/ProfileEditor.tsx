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
import { MascotAvatar, StudioButton } from '../../components/ui';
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
 * an authenticated guest to update their display name and preset mascot avatar.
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
  const [showDiscardConfirm, setShowDiscardConfirm] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const wasOpenRef = useRef(false);

  const isDirty = username !== guest.username || avatar !== guest.avatar;

  useEffect(() => {
    if (isOpen) {
      setUsername(guest.username);
      setAvatar(guest.avatar);
      setValidationError(null);
      setSubmitError(null);
      setShowDiscardConfirm(false);
      wasOpenRef.current = true;
      inputRef.current?.focus();
    } else if (wasOpenRef.current) {
      wasOpenRef.current = false;
      setShowDiscardConfirm(false);
      returnFocusTo?.focus();
    }
  }, [guest.avatar, guest.username, isOpen, returnFocusTo]);

  useEffect(() => {
    if (!isOpen) {
      return;
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !isSaving) {
        if (isDirty) {
          setShowDiscardConfirm(true);
        } else {
          onClose();
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isDirty, isOpen, isSaving, onClose]);

  function handleAccidentalCloseAttempt() {
    if (isSaving) {
      return;
    }
    if (isDirty) {
      setShowDiscardConfirm(true);
      return;
    }
    onClose();
  }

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
      className="studio-modal-backdrop"
      data-testid="profile-editor-backdrop"
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          handleAccidentalCloseAttempt();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="profile-editor-title"
        className="studio-modal"
        data-testid="profile-editor"
      >
        <div className="studio-modal__header">
          <h2 id="profile-editor-title" className="studio-modal__title">
            Edit Profile
          </h2>
          <StudioButton
            variant="neutral"
            size="sm"
            disabled={isSaving}
            data-testid="close-profile-editor-btn"
            onClick={onClose}
          >
            Close
          </StudioButton>
        </div>

        <form className="studio-form" onSubmit={handleSubmit} noValidate>
          <div className="studio-field">
            <label className="studio-label" htmlFor="edit-profile-username">
              Display Name
            </label>
            <input
              ref={inputRef}
              id="edit-profile-username"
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
              minLength={USERNAME_MIN_LENGTH}
              maxLength={USERNAME_MAX_LENGTH}
              disabled={disabled || isSaving}
              aria-invalid={Boolean(validationError)}
              data-testid="profile-username-input"
            />
            <p className="studio-hint">
              3–16 characters: letters, numbers, and underscores only.
            </p>
          </div>

          <fieldset className="studio-field" disabled={disabled || isSaving}>
            <legend className="studio-label">Preset Mascot</legend>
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
                    data-testid={`profile-avatar-${presetId}`}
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
            <p
              className="studio-alert"
              role="alert"
              data-testid="profile-editor-error"
            >
              {displayedError}
            </p>
          ) : null}

          {showDiscardConfirm && isDirty ? (
            <div
              className="studio-banner studio-banner--warning"
              role="alertdialog"
              aria-label="Discard unsaved profile changes"
              data-testid="profile-discard-confirm"
            >
              <span>Discard unsaved profile changes?</span>
              <div style={{ display: 'flex', gap: '8px' }}>
                <StudioButton
                  variant="neutral"
                  size="sm"
                  data-testid="keep-editing-profile-btn"
                  onClick={() => setShowDiscardConfirm(false)}
                >
                  Keep Editing
                </StudioButton>
                <StudioButton
                  variant="secondary"
                  size="sm"
                  data-testid="discard-profile-changes-btn"
                  onClick={onClose}
                >
                  Discard
                </StudioButton>
              </div>
            </div>
          ) : null}

          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              justifyContent: 'flex-end',
              gap: '8px',
            }}
          >
            <StudioButton
              variant="neutral"
              size="sm"
              disabled={isSaving}
              data-testid="cancel-profile-editor-btn"
              onClick={onClose}
            >
              Cancel
            </StudioButton>
            <StudioButton
              type="submit"
              variant="primary"
              size="sm"
              disabled={disabled || isSaving}
              data-testid="save-profile-btn"
            >
              {isSaving ? 'Saving…' : 'Save Profile'}
            </StudioButton>
          </div>
        </form>
      </div>
    </div>
  );
}
