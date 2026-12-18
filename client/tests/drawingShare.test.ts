import {
  LOGICAL_CANVAS_HEIGHT,
  LOGICAL_CANVAS_WIDTH,
  type RevealedDrawingArtifactResponse,
} from '@draw-battle/shared';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  buildRevealedDrawingFilename,
  composeRevealedDrawingPng,
  copySharePresetMessage,
  PRODUCTION_SHARE_URL,
  renderCanonicalArtworkBlob,
  SHARE_PRESET_MESSAGE,
  shareRevealedDrawing,
} from '../src/features/drawing/canvas/drawingShare.js';

function makeArtifact(
  submissionId: string,
  guestId: string,
): RevealedDrawingArtifactResponse {
  return {
    roomId: 'room_1',
    roundId: 'round_1',
    submissionId,
    guestId,
    isBlank: false,
    operations: [
      {
        type: 'stroke',
        tool: 'brush',
        color: '#242238',
        size: 8,
        opacity: 100,
        points: [
          { x: 0.2, y: 0.2 },
          { x: 0.6, y: 0.5 },
        ],
      },
    ],
  };
}

function installFakeCanvasDom() {
  const fillTextCalls: string[] = [];
  const createdCanvases: Array<{ width: number; height: number }> = [];
  const originalDocument = globalThis.document;
  const originalCreateImageBitmap = globalThis.createImageBitmap;

  globalThis.createImageBitmap = vi.fn(
    async () =>
      ({
        width: LOGICAL_CANVAS_WIDTH,
        height: LOGICAL_CANVAS_HEIGHT,
        close: () => undefined,
      }) as unknown as ImageBitmap,
  );

  globalThis.document = {
    createElement: vi.fn((tag: string) => {
      if (tag !== 'canvas') {
        throw new Error(`Unexpected tag: ${tag}`);
      }
      const canvas = {
        width: 0,
        height: 0,
        getContext: vi.fn(() => ({
          fillStyle: '',
          strokeStyle: '',
          font: '',
          lineWidth: 1,
          textAlign: 'left',
          textBaseline: 'alphabetic',
          fillRect: vi.fn(),
          strokeRect: vi.fn(),
          drawImage: vi.fn(),
          fillText: vi.fn((text: string) => {
            fillTextCalls.push(text);
          }),
        })),
        toBlob: vi.fn((cb: (blob: Blob | null) => void, type?: string) => {
          createdCanvases.push({
            width: canvas.width,
            height: canvas.height,
          });
          cb(new Blob(['png-bytes'], { type: type ?? 'image/png' }));
        }),
      };
      return canvas as unknown as HTMLCanvasElement;
    }),
  } as unknown as Document;

  return {
    fillTextCalls,
    createdCanvases,
    restore: () => {
      globalThis.document = originalDocument;
      globalThis.createImageBitmap = originalCreateImageBitmap;
    },
  };
}

describe('M6.2 Drawing downloads and share actions', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('builds sanitized, PII-free filenames for regular and Sudden Death rounds', () => {
    expect(
      buildRevealedDrawingFilename({
        roundNumber: 2,
        isSuddenDeath: false,
        ownerLabel: 'Alex!!',
        variant: 'clean',
      }),
    ).toBe('brush-brawl-round-2-alex.png');

    expect(
      buildRevealedDrawingFilename({
        roundNumber: 4,
        isSuddenDeath: true,
        ownerLabel: 'you',
        variant: 'branded',
      }),
    ).toBe('brush-brawl-sd-round-4-you-branded.png');
  });

  it('blocks pre-reveal and demo mode exports', async () => {
    const artifact = makeArtifact('sub_1', 'guest_1');

    await expect(
      renderCanonicalArtworkBlob({
        isRevealReady: false,
        isBlank: false,
        artifact,
      }),
    ).rejects.toThrow(/before the reveal is ready/i);

    await expect(
      renderCanonicalArtworkBlob({
        isRevealReady: true,
        isDemoMode: true,
        isBlank: false,
        artifact,
      }),
    ).rejects.toThrow(/Demo mode/i);

    await expect(
      renderCanonicalArtworkBlob({
        isRevealReady: true,
        isBlank: false,
        artifact: undefined,
      }),
    ).rejects.toThrow(/still loading/i);

    await expect(
      shareRevealedDrawing({
        blob: new Blob(['png'], { type: 'image/png' }),
        filename: 'test.png',
        isDemoMode: true,
      }),
    ).rejects.toThrow(/Demo mode/i);
  });

  it('exports Clean (1200x900, unbranded) and Branded (with production URL) PNGs for either player', async () => {
    const env = installFakeCanvasDom();
    try {
      const canonicalStub = vi.fn(
        async () => new Blob(['canonical-png'], { type: 'image/png' }),
      );

      const cleanBlob = await composeRevealedDrawingPng(
        {
          isRevealReady: true,
          isBlank: false,
          artifact: makeArtifact('sub_self', 'guest_1'),
          variant: 'clean',
          roundNumber: 1,
          isSuddenDeath: false,
          targetWord: 'rocket',
          ownerLabel: 'you',
        },
        canonicalStub,
      );
      expect(cleanBlob.type).toBe('image/png');
      expect(env.createdCanvases[0]).toEqual({
        width: LOGICAL_CANVAS_WIDTH,
        height: LOGICAL_CANVAS_HEIGHT,
      });
      expect(env.fillTextCalls).toEqual([]);

      const brandedBlob = await composeRevealedDrawingPng(
        {
          isRevealReady: true,
          isBlank: false,
          artifact: makeArtifact('sub_opp', 'guest_2'),
          variant: 'branded',
          roundNumber: 1,
          isSuddenDeath: false,
          targetWord: 'rocket',
          ownerLabel: 'Opponent',
        },
        canonicalStub,
      );
      expect(brandedBlob.type).toBe('image/png');
      expect(env.createdCanvases[1]).toEqual({
        width: LOGICAL_CANVAS_WIDTH,
        height: 1040,
      });
      expect(env.fillTextCalls).toContain('BRUSH-BRAWL');
      expect(env.fillTextCalls).toContain(PRODUCTION_SHARE_URL);
      expect(env.fillTextCalls).toContain('Drawn by Opponent');
    } finally {
      env.restore();
    }
  });

  it('uses Web Share API with preset URL message, handles cancellation cleanly, and propagates real failures', async () => {
    const blob = new Blob(['png'], { type: 'image/png' });
    expect(SHARE_PRESET_MESSAGE).toContain(PRODUCTION_SHARE_URL);

    // 1. Supported Web Share API
    const shareSpy = vi.fn(async () => undefined);
    const shared = await shareRevealedDrawing(
      { blob, filename: 'brush-brawl-round-1-you-branded.png' },
      {
        navigatorObj: {
          canShare: () => true,
          share: shareSpy,
        },
      },
    );
    expect(shared.outcome).toBe('shared');
    expect(shareSpy).toHaveBeenCalledTimes(1);
    const shareArg = shareSpy.mock.calls[0]?.[0];
    expect(shareArg?.text).toBe(SHARE_PRESET_MESSAGE);
    expect(shareArg?.files).toHaveLength(1);

    // 2. User cancellation (AbortError) -> no error thrown
    const abortErr = Object.assign(new Error('Share cancelled'), {
      name: 'AbortError',
    });
    const cancelled = await shareRevealedDrawing(
      { blob, filename: 'brush-brawl-round-1-you-branded.png' },
      {
        navigatorObj: {
          canShare: () => true,
          share: async () => {
            throw abortErr;
          },
        },
      },
    );
    expect(cancelled).toEqual({
      outcome: 'cancelled',
      method: 'web_share_file',
      message: null,
    });

    // 3. Real failure -> rejects (never claims shared)
    await expect(
      shareRevealedDrawing(
        { blob, filename: 'brush-brawl-round-1-you-branded.png' },
        {
          navigatorObj: {
            canShare: () => true,
            share: async () => {
              throw new Error('Share target failed');
            },
          },
        },
      ),
    ).rejects.toThrow('Share target failed');
  });

  it('falls back to downloading image and copying preset message when file sharing is unsupported', async () => {
    const blob = new Blob(['png'], { type: 'image/png' });
    const downloadSpy = vi.fn();
    const copySpy = vi.fn(async () => true);

    const result = await shareRevealedDrawing(
      { blob, filename: 'brush-brawl-round-1-alex.png' },
      {
        navigatorObj: {
          canShare: () => false,
          share: vi.fn(),
        },
        downloadFile: downloadSpy,
        copyText: copySpy,
      },
    );

    expect(downloadSpy).toHaveBeenCalledWith(
      blob,
      'brush-brawl-round-1-alex.png',
    );
    expect(copySpy).toHaveBeenCalledWith(SHARE_PRESET_MESSAGE);
    expect(result.outcome).toBe('fallback_downloaded');
    expect(result.copiedMessage).toBe(true);

    const clipboardWrite = vi.fn(async () => undefined);
    expect(
      await copySharePresetMessage({
        clipboard: { writeText: clipboardWrite },
      }),
    ).toBe(true);
    expect(clipboardWrite).toHaveBeenCalledWith(SHARE_PRESET_MESSAGE);
  });
});
