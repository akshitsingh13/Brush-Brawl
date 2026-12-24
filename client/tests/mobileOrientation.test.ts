import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  isMobilePhoneViewport,
  isPortraitViewport,
  tryLockLandscapeOrientation,
} from '../src/features/mobile/mobileOrientation.js';
import { MobileOrientationPrompt } from '../src/features/mobile/MobileOrientationPrompt.js';

describe('Mobile detection and landscape orientation prompt', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('detects common phone portrait and landscape sizes with touch/coarse pointer', () => {
    for (const width of [360, 375, 390, 414, 430]) {
      expect(
        isMobilePhoneViewport({
          innerWidth: width,
          innerHeight: 844,
          hasCoarsePointer: true,
          maxTouchPoints: 5,
          matchesPortraitMedia: true,
        }),
      ).toBe(true);
    }

    expect(
      isMobilePhoneViewport({
        innerWidth: 844,
        innerHeight: 390,
        hasCoarsePointer: true,
        maxTouchPoints: 5,
        matchesPortraitMedia: false,
      }),
    ).toBe(true);
  });

  it('does not detect desktop or tablet viewports as mobile phones', () => {
    expect(
      isMobilePhoneViewport({
        innerWidth: 1440,
        innerHeight: 900,
        hasCoarsePointer: false,
        maxTouchPoints: 0,
        matchesPortraitMedia: false,
      }),
    ).toBe(false);

    expect(
      isMobilePhoneViewport({
        innerWidth: 768,
        innerHeight: 1024,
        hasCoarsePointer: true,
        maxTouchPoints: 5,
        matchesPortraitMedia: true,
      }),
    ).toBe(false);

    expect(
      isMobilePhoneViewport({
        innerWidth: 390,
        innerHeight: 844,
        hasCoarsePointer: false,
        maxTouchPoints: 0,
        matchesPortraitMedia: true,
      }),
    ).toBe(false);
  });

  it('distinguishes portrait and landscape viewports accurately', () => {
    expect(
      isPortraitViewport({
        innerWidth: 390,
        innerHeight: 844,
        hasCoarsePointer: true,
        maxTouchPoints: 5,
        matchesPortraitMedia: true,
      }),
    ).toBe(true);

    expect(
      isPortraitViewport({
        innerWidth: 844,
        innerHeight: 390,
        hasCoarsePointer: true,
        maxTouchPoints: 5,
        matchesPortraitMedia: false,
      }),
    ).toBe(false);
  });

  it('handles unsupported or rejected screen.orientation.lock gracefully', async () => {
    vi.stubGlobal('screen', {});
    await expect(tryLockLandscapeOrientation()).resolves.toBe('unavailable');

    vi.stubGlobal('screen', {
      orientation: {
        lock: vi.fn().mockRejectedValue(new Error('NotAllowedError')),
      },
    });
    await expect(tryLockLandscapeOrientation()).resolves.toBe('unavailable');

    vi.stubGlobal('screen', {
      orientation: {
        lock: vi.fn().mockResolvedValue(undefined),
      },
    });
    await expect(tryLockLandscapeOrientation()).resolves.toBe('locked');
  });

  it('renders nothing during SSR / non-mobile initial pass without throwing', () => {
    const html = renderToStaticMarkup(createElement(MobileOrientationPrompt));
    expect(html).toBe('');
  });
});
