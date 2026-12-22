import type { GuestIdentity } from '@draw-battle/shared';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { ProfileEditor } from '../src/features/guest/ProfileEditor.js';
import { RoomEntryPanel } from '../src/features/room/RoomEntryPanel.js';

const TEST_GUEST: GuestIdentity = {
  guestId: 'guest_home_1',
  username: 'akshit_s13',
  avatar: 'pencil',
};

describe('Home Screen Edit Profile', () => {
  it('renders an accessible Edit Profile button next to the player identity bar in RoomEntryPanel', () => {
    const html = renderToStaticMarkup(
      createElement(RoomEntryPanel, {
        guest: TEST_GUEST,
        outgoingJoinOutcome: null,
        onClearOutgoingJoinOutcome: () => undefined,
        notice: null,
        onClearNotice: () => undefined,
        onRoomCreated: () => undefined,
        onGuestUpdated: () => undefined,
      }),
    );

    expect(html).toContain('data-testid="guest-profile"');
    expect(html).toContain('akshit_s13');
    expect(html).toContain('Mascot: Specs Cat');
    expect(html).toContain('data-testid="home-edit-profile-btn"');
    expect(html).toContain('aria-label="Edit Profile"');
    expect(html).toContain('Edit Profile');
  });

  it('renders ProfileEditor with current guest username, mascot, and save/cancel controls', () => {
    const html = renderToStaticMarkup(
      createElement(ProfileEditor, {
        isOpen: true,
        guest: TEST_GUEST,
        onClose: () => undefined,
        onSave: async () => undefined,
      }),
    );

    expect(html).toContain('data-testid="profile-editor"');
    expect(html).toContain('value="akshit_s13"');
    expect(html).toContain('data-testid="profile-avatar-pencil"');
    expect(html).toContain('data-testid="cancel-profile-editor-btn"');
    expect(html).toContain('data-testid="save-profile-btn"');
  });
});
