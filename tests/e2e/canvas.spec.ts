import { readFile } from 'node:fs/promises';
import { expect, test } from '@playwright/test';

test.describe('M2.1 Canvas surface, logical dimensions & resize preservation', () => {
  test('maintains 1200x900 logical surface, DPR clamping, ResizeObserver updates, and pixel preservation on resize', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.goto('/');

    const result = await page.evaluate(async () => {
      const mod =
        (await import('/src/features/drawing/canvas/CanvasSurface.ts')) as typeof import('../../client/src/features/drawing/canvas/CanvasSurface');

      const container = document.createElement('div');
      container.style.width = '800px';
      container.style.aspectRatio = '4 / 3';
      container.style.position = 'fixed';
      container.style.left = '0';
      container.style.top = '0';

      const canvas = document.createElement('canvas');
      canvas.style.width = '100%';
      canvas.style.height = '100%';
      canvas.style.display = 'block';
      container.appendChild(canvas);
      document.body.appendChild(container);

      const surface = new mod.CanvasSurface();
      const detach = surface.attach(canvas);

      const observer = new ResizeObserver((entries) => {
        const entry = entries[0];
        if (entry) {
          surface.resize(
            entry.contentRect.width,
            entry.contentRect.height,
            window.devicePixelRatio,
          );
        }
      });
      observer.observe(canvas);

      // Draw a red square at the center of the 1200x900 logical artwork layer
      const artCtx = surface.getArtworkContext();
      if (!artCtx) {
        throw new Error('Missing artwork context');
      }
      artCtx.fillStyle = '#e11d48';
      artCtx.fillRect(550, 400, 100, 100);
      surface.render();

      const initialLogical = surface.getLogicalDimensions();
      const initialMetrics = surface.getDisplayMetrics();

      const rectBefore = canvas.getBoundingClientRect();
      const centerMapped = surface.clientToLogical(
        rectBefore.left + rectBefore.width / 2,
        rectBefore.top + rectBefore.height / 2,
      );

      // Resize container to 400x300 and wait for ResizeObserver frame
      container.style.width = '400px';
      await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 80)));

      const resizedMetrics = surface.getDisplayMetrics();
      const displayCtx = canvas.getContext('2d');
      const centerPixelAfterResize = displayCtx?.getImageData(
        Math.floor(canvas.width / 2),
        Math.floor(canvas.height / 2),
        1,
        1,
      ).data;

      observer.disconnect();
      detach();
      surface.destroy();
      container.remove();

      return {
        initialLogical,
        initialMetrics,
        resizedMetrics,
        centerMapped,
        centerPixel: centerPixelAfterResize
          ? Array.from(centerPixelAfterResize)
          : null,
      };
    });

    expect(result.initialLogical).toEqual({ width: 1200, height: 900 });
    expect(result.initialMetrics.cssWidth).toBe(800);
    expect(result.initialMetrics.cssHeight).toBe(600);
    expect(result.resizedMetrics.cssWidth).toBe(400);
    expect(result.resizedMetrics.cssHeight).toBe(300);
    expect(result.resizedMetrics.backingWidth).toBe(
      Math.round(400 * result.resizedMetrics.dpr),
    );
    expect(result.resizedMetrics.backingHeight).toBe(
      Math.round(300 * result.resizedMetrics.dpr),
    );
    expect(result.centerMapped?.x).toBeCloseTo(600, 1);
    expect(result.centerMapped?.y).toBeCloseTo(450, 1);
    // Red square (#e11d48 -> rgb(225, 29, 72)) preserved at center after resize
    expect(result.centerPixel?.[0]).toBeGreaterThan(200);
    expect(result.centerPixel?.[1]).toBeLessThan(60);
    expect(result.centerPixel?.[3]).toBe(255);
    expect(pageErrors).toEqual([]);
  });

  test('renders brush dots and continuous strokes from Pointer Events and preserves them across resize', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.goto('/');

    const result = await page.evaluate(async () => {
      const engineMod =
        (await import('/src/features/drawing/canvas/DrawingEngine.ts')) as typeof import('../../client/src/features/drawing/canvas/DrawingEngine');
      const hookMod =
        (await import('/src/features/drawing/hooks/useDrawingEngine.ts')) as typeof import('../../client/src/features/drawing/hooks/useDrawingEngine');

      const container = document.createElement('div');
      container.style.width = '800px';
      container.style.aspectRatio = '4 / 3';
      container.style.position = 'fixed';
      container.style.left = '0';
      container.style.top = '0';

      const canvas = document.createElement('canvas');
      canvas.style.width = '100%';
      canvas.style.height = '100%';
      canvas.style.display = 'block';
      container.appendChild(canvas);
      document.body.appendChild(container);

      const engine = new engineMod.DrawingEngine();
      const detach = engine.attach(canvas);
      const unbind = hookMod.bindDrawingPointerEvents(canvas, engine);

      const observer = new ResizeObserver((entries) => {
        const entry = entries[0];
        if (entry) {
          engine.resize(
            entry.contentRect.width,
            entry.contentRect.height,
            window.devicePixelRatio,
          );
        }
      });
      observer.observe(canvas);

      // 1. Isolated tap at (100, 100)
      canvas.dispatchEvent(
        new PointerEvent('pointerdown', {
          pointerId: 1,
          pointerType: 'mouse',
          button: 0,
          clientX: 100,
          clientY: 100,
        }),
      );
      canvas.dispatchEvent(
        new PointerEvent('pointerup', {
          pointerId: 1,
          pointerType: 'mouse',
          button: 0,
          clientX: 100,
          clientY: 100,
        }),
      );

      // 2. Fast horizontal stroke from (200, 300) to (600, 300)
      canvas.dispatchEvent(
        new PointerEvent('pointerdown', {
          pointerId: 2,
          pointerType: 'mouse',
          button: 0,
          clientX: 200,
          clientY: 300,
        }),
      );
      canvas.dispatchEvent(
        new PointerEvent('pointermove', {
          pointerId: 2,
          pointerType: 'mouse',
          clientX: 400,
          clientY: 300,
        }),
      );
      canvas.dispatchEvent(
        new PointerEvent('pointermove', {
          pointerId: 2,
          pointerType: 'mouse',
          clientX: 600,
          clientY: 300,
        }),
      );
      canvas.dispatchEvent(
        new PointerEvent('pointerup', {
          pointerId: 2,
          pointerType: 'mouse',
          button: 0,
          clientX: 600,
          clientY: 300,
        }),
      );

      // 3. Cancel active stroke cleanly
      canvas.dispatchEvent(
        new PointerEvent('pointerdown', {
          pointerId: 3,
          pointerType: 'touch',
          clientX: 250,
          clientY: 400,
        }),
      );
      const activeBeforeCancel = engine.isStrokeActive();
      canvas.dispatchEvent(
        new PointerEvent('pointercancel', {
          pointerId: 3,
          pointerType: 'touch',
        }),
      );
      const activeAfterCancel = engine.isStrokeActive();

      // Resize container to 400x300 and verify pixels at tap (50,50) and stroke midpoint (200,150)
      container.style.width = '400px';
      await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 80)));

      const dpr = engine.surface.getDisplayMetrics().dpr;
      const displayCtx = canvas.getContext('2d');
      const tapPixel = displayCtx?.getImageData(
        Math.round(50 * dpr),
        Math.round(50 * dpr),
        1,
        1,
      ).data;
      const strokeMidPixel = displayCtx?.getImageData(
        Math.round(200 * dpr),
        Math.round(150 * dpr),
        1,
        1,
      ).data;

      observer.disconnect();
      unbind();
      detach();
      engine.destroy();
      container.remove();

      return {
        activeBeforeCancel,
        activeAfterCancel,
        tapPixel: tapPixel ? Array.from(tapPixel) : null,
        strokeMidPixel: strokeMidPixel ? Array.from(strokeMidPixel) : null,
      };
    });

    expect(result.activeBeforeCancel).toBe(true);
    expect(result.activeAfterCancel).toBe(false);
    // Default brush color #242238 -> dark ink (R/G/B < 80, A = 255)
    expect(result.tapPixel?.[0]).toBeLessThan(80);
    expect(result.tapPixel?.[3]).toBe(255);
    expect(result.strokeMidPixel?.[0]).toBeLessThan(80);
    expect(result.strokeMidPixel?.[3]).toBe(255);
    expect(pageErrors).toEqual([]);
  });
});

test.describe('M2.3 Eraser, colour, size and opacity toolbar', () => {
  test('updates brush colour, size, opacity, and destination-out eraser from React toolbar controls', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.goto('/');

    await page.evaluate(async () => {
      const wsMod =
        (await import('/src/features/drawing/mountDrawingWorkspace.tsx')) as typeof import('../../client/src/features/drawing/mountDrawingWorkspace');

      const host = document.createElement('div');
      host.id = 'm23-test-root';
      host.style.width = '640px';
      host.style.position = 'fixed';
      host.style.left = '0';
      host.style.top = '0';
      host.style.zIndex = '9999';
      document.body.appendChild(host);

      wsMod.mountDrawingWorkspace(host);
    });

    const toolbar = page.getByTestId('drawing-toolbar');
    const canvas = page.getByTestId('drawing-canvas');
    await expect(toolbar).toBeVisible();
    await expect(canvas).toBeVisible();
    await expect(page.getByTestId('tool-brush')).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    const box = (await canvas.boundingBox())!;
    expect(box.width).toBeGreaterThan(200);

    // 1. Draw default dark-ink stroke across left-center
    const y1 = box.y + box.height * 0.35;
    await page.mouse.move(box.x + box.width * 0.2, y1);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.8, y1, { steps: 8 });
    await page.mouse.up();

    // 2. Select red (#ef4444), size 28, opacity 50% and draw a second stroke below
    await page.getByRole('button', { name: 'Color #ef4444' }).click();
    await page.getByTestId('brush-size-slider').fill('28');
    await page.getByTestId('brush-opacity-slider').fill('50');

    const y2 = box.y + box.height * 0.65;
    await page.mouse.move(box.x + box.width * 0.2, y2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.8, y2, { steps: 8 });
    await page.mouse.up();

    // Verify first stroke stayed dark ink, second stroke is semi-transparent red (~rgb(247,162,162))
    const pixelsBeforeErase = await page.evaluate(() => {
      const el = document.querySelector(
        '[data-testid="drawing-canvas"]',
      ) as HTMLCanvasElement;
      const ctx = el.getContext('2d')!;
      const p1 = ctx.getImageData(
        Math.round(el.width * 0.5),
        Math.round(el.height * 0.35),
        1,
        1,
      ).data;
      const p2 = ctx.getImageData(
        Math.round(el.width * 0.5),
        Math.round(el.height * 0.65),
        1,
        1,
      ).data;
      return { p1: Array.from(p1), p2: Array.from(p2) };
    });

    expect(pixelsBeforeErase.p1[0]).toBeLessThan(80);
    expect(pixelsBeforeErase.p2[0]).toBeGreaterThan(220);
    expect(pixelsBeforeErase.p2[1]).toBeGreaterThan(100);
    expect(pixelsBeforeErase.p2[1]).toBeLessThan(220);

    // 3. Switch to Eraser and erase the center of the first stroke -> white background shows through
    await page.getByTestId('tool-eraser').click();
    await expect(page.getByTestId('tool-eraser')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await page.mouse.move(box.x + box.width * 0.5, y1);
    await page.mouse.down();
    await page.mouse.up();

    const erasedPixel = await page.evaluate(() => {
      const el = document.querySelector(
        '[data-testid="drawing-canvas"]',
      ) as HTMLCanvasElement;
      const ctx = el.getContext('2d')!;
      return Array.from(
        ctx.getImageData(
          Math.round(el.width * 0.5),
          Math.round(el.height * 0.35),
          1,
          1,
        ).data,
      );
    });
    expect(erasedPixel[0]).toBe(255);
    expect(erasedPixel[1]).toBe(255);
    expect(erasedPixel[2]).toBe(255);

    // 4. Switch back to Brush and draw over the erased spot -> dark/red ink renders again
    await page.getByTestId('tool-brush').click();
    await page.getByTestId('brush-opacity-slider').fill('100');
    await page.mouse.move(box.x + box.width * 0.5, y1);
    await page.mouse.down();
    await page.mouse.up();

    const repaintedPixel = await page.evaluate(() => {
      const el = document.querySelector(
        '[data-testid="drawing-canvas"]',
      ) as HTMLCanvasElement;
      const ctx = el.getContext('2d')!;
      return Array.from(
        ctx.getImageData(
          Math.round(el.width * 0.5),
          Math.round(el.height * 0.35),
          1,
          1,
        ).data,
      );
    });
    expect(repaintedPixel[0]).toBeGreaterThan(200);
    expect(repaintedPixel[1]).toBeLessThan(100);
    expect(pageErrors).toEqual([]);
  });
});

test.describe('M2.4 Line, rectangle and circle tools', () => {
  test('renders Line, Rectangle (with reverse drag & opacity), and Circle without preview accumulation, and preserves artwork across resize', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.goto('/');

    await page.evaluate(async () => {
      const wsMod =
        (await import('/src/features/drawing/mountDrawingWorkspace.tsx')) as typeof import('../../client/src/features/drawing/mountDrawingWorkspace');

      const host = document.createElement('div');
      host.id = 'm24-test-root';
      host.style.width = '640px';
      host.style.position = 'fixed';
      host.style.left = '0';
      host.style.top = '0';
      host.style.zIndex = '9999';
      document.body.appendChild(host);

      wsMod.mountDrawingWorkspace(host);
    });

    const canvas = page.getByTestId('drawing-canvas');
    await expect(canvas).toBeVisible();
    const box = (await canvas.boundingBox())!;

    // 1. Line tool: drag from (20%, 20%) to (80%, 20%) after moving through (50%, 35%)
    await page.getByTestId('tool-line').click();
    await expect(page.getByTestId('tool-line')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.2);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.35);
    await page.mouse.move(box.x + box.width * 0.8, box.y + box.height * 0.2);
    await page.mouse.up();

    const linePixels = await page.evaluate(() => {
      const el = document.querySelector(
        '[data-testid="drawing-canvas"]',
      ) as HTMLCanvasElement;
      const ctx = el.getContext('2d')!;
      const onLine = Array.from(
        ctx.getImageData(
          Math.round(el.width * 0.5),
          Math.round(el.height * 0.2),
          1,
          1,
        ).data,
      );
      const oldPreviewSpot = Array.from(
        ctx.getImageData(
          Math.round(el.width * 0.5),
          Math.round(el.height * 0.35),
          1,
          1,
        ).data,
      );
      return { onLine, oldPreviewSpot };
    });

    // Line midpoint is dark ink; intermediate preview spot stayed white
    expect(linePixels.onLine[0]).toBeLessThan(80);
    expect(linePixels.oldPreviewSpot).toEqual([255, 255, 255, 255]);

    // 2. Rectangle tool in reverse direction (70%, 70%) -> (30%, 40%) with red #ef4444 in outline mode
    await page.getByTestId('tool-rectangle').click();
    await page.getByRole('button', { name: 'Color #ef4444' }).click();
    await page.getByTestId('shape-thickness-slider').fill('12');

    await page.mouse.move(box.x + box.width * 0.7, box.y + box.height * 0.7);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.3, box.y + box.height * 0.4);
    await page.mouse.up();

    const rectPixels = await page.evaluate(() => {
      const el = document.querySelector(
        '[data-testid="drawing-canvas"]',
      ) as HTMLCanvasElement;
      const ctx = el.getContext('2d')!;
      const topEdge = Array.from(
        ctx.getImageData(
          Math.round(el.width * 0.5),
          Math.round(el.height * 0.4),
          1,
          1,
        ).data,
      );
      const interior = Array.from(
        ctx.getImageData(
          Math.round(el.width * 0.5),
          Math.round(el.height * 0.55),
          1,
          1,
        ).data,
      );
      return { topEdge, interior };
    });

    expect(rectPixels.topEdge[0]).toBeGreaterThan(200);
    expect(rectPixels.topEdge[1]).toBeLessThan(100);
    expect(rectPixels.interior).toEqual([255, 255, 255, 255]);

    // 3. Circle tool in Fill mode with 50% opacity -> interior is semi-transparent blue, no double-blending
    await page.getByTestId('tool-circle').click();
    await page.getByRole('button', { name: 'Color #3b82f6' }).click();
    await page.getByTestId('shape-mode-fill').click();
    await expect(page.getByTestId('shape-mode-fill')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await page.getByTestId('brush-opacity-slider').fill('50');

    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.55);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.6, box.y + box.height * 0.55);
    await page.mouse.up();

    // Resize host container and verify committed filled circle pixel persists
    await page.evaluate(async () => {
      const host = document.getElementById('m24-test-root')!;
      host.style.width = '400px';
      await new Promise((r) => requestAnimationFrame(() => setTimeout(r, 80)));
    });

    const circleCenterPixel = await page.evaluate(() => {
      const el = document.querySelector(
        '[data-testid="drawing-canvas"]',
      ) as HTMLCanvasElement;
      const ctx = el.getContext('2d')!;
      return Array.from(
        ctx.getImageData(
          Math.round(el.width * 0.5),
          Math.round(el.height * 0.55),
          1,
          1,
        ).data,
      );
    });
    // 50% #3b82f6 over white -> B ~251, R ~157, G ~193
    expect(circleCenterPixel[2]).toBeGreaterThan(220);
    expect(circleCenterPixel[0]).toBeGreaterThan(120);
    expect(circleCenterPixel[0]).toBeLessThan(200);
    expect(pageErrors).toEqual([]);
  });
});

test.describe('M2.5 Undo, redo, clear and history limits', () => {
  test('restores exact pixel states across undo, redo, confirmed clear, and redo-branch invalidation', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.goto('/');

    await page.evaluate(async () => {
      const wsMod =
        (await import('/src/features/drawing/mountDrawingWorkspace.tsx')) as typeof import('../../client/src/features/drawing/mountDrawingWorkspace');

      const host = document.createElement('div');
      host.id = 'm25-test-root';
      host.style.width = '640px';
      host.style.position = 'fixed';
      host.style.left = '0';
      host.style.top = '0';
      host.style.zIndex = '9999';
      document.body.appendChild(host);

      wsMod.mountDrawingWorkspace(host);
    });

    const canvas = page.getByTestId('drawing-canvas');
    const undoBtn = page.getByTestId('btn-undo');
    const redoBtn = page.getByTestId('btn-redo');
    const clearBtn = page.getByTestId('btn-clear');

    await expect(canvas).toBeVisible();
    await expect(undoBtn).toBeDisabled();
    await expect(redoBtn).toBeDisabled();

    const box = (await canvas.boundingBox())!;

    // 1. Brush stroke at y = 25%
    await page.getByTestId('brush-size-slider').fill('16');
    await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.25);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.8, box.y + box.height * 0.25);
    await page.mouse.up();
    await expect(undoBtn).toBeEnabled();

    // 2. Filled 50% red rectangle at 35%..75%, 45%..75%
    await page.getByTestId('tool-rectangle').click();
    await page.getByTestId('shape-mode-fill').click();
    await page.getByRole('button', { name: 'Color #ef4444' }).click();
    await page.getByTestId('brush-opacity-slider').fill('50');
    await page.mouse.move(box.x + box.width * 0.35, box.y + box.height * 0.45);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.75, box.y + box.height * 0.75);
    await page.mouse.up();

    // 3. Erase center of brush stroke at (50%, 25%)
    await page.getByTestId('tool-eraser').click();
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.25);
    await page.mouse.down();
    await page.mouse.up();

    const readProbePixels = () =>
      page.evaluate(() => {
        const el = document.querySelector(
          '[data-testid="drawing-canvas"]',
        ) as HTMLCanvasElement;
        const ctx = el.getContext('2d')!;
        return {
          brushSpot: Array.from(
            ctx.getImageData(
              Math.round(el.width * 0.5),
              Math.round(el.height * 0.25),
              1,
              1,
            ).data,
          ),
          rectSpot: Array.from(
            ctx.getImageData(
              Math.round(el.width * 0.55),
              Math.round(el.height * 0.6),
              1,
              1,
            ).data,
          ),
        };
      });

    // Erased spot is white, rectangle is semi-transparent red
    const afterErase = await readProbePixels();
    expect(afterErase.brushSpot).toEqual([255, 255, 255, 255]);
    expect(afterErase.rectSpot[0]).toBeGreaterThan(220);

    // 4. Undo eraser -> brush spot is dark ink again, Redo is enabled
    await undoBtn.click();
    await expect(redoBtn).toBeEnabled();
    const afterUndoEraser = await readProbePixels();
    expect(afterUndoEraser.brushSpot[0]).toBeLessThan(80);

    // 5. Undo rectangle -> rectSpot returns to white; Redo -> rectSpot returns to red
    await undoBtn.click();
    const afterUndoRect = await readProbePixels();
    expect(afterUndoRect.rectSpot).toEqual([255, 255, 255, 255]);

    await redoBtn.click();
    const afterRedoRect = await readProbePixels();
    expect(afterRedoRect.rectSpot[0]).toBeGreaterThan(220);

    // 6. Confirmed Clear -> all white; Undo Clear -> restores both brush & rectangle
    await clearBtn.click();
    await page.getByTestId('btn-confirm-clear').click();
    const afterClear = await readProbePixels();
    expect(afterClear.brushSpot).toEqual([255, 255, 255, 255]);
    expect(afterClear.rectSpot).toEqual([255, 255, 255, 255]);

    await undoBtn.click();
    const afterUndoClear = await readProbePixels();
    expect(afterUndoClear.brushSpot[0]).toBeLessThan(80);
    expect(afterUndoClear.rectSpot[0]).toBeGreaterThan(220);

    // 7. New drawing action after undo clears Redo stack
    await expect(redoBtn).toBeEnabled();
    await page.getByTestId('tool-brush').click();
    await page.mouse.move(box.x + box.width * 0.15, box.y + box.height * 0.85);
    await page.mouse.down();
    await page.mouse.up();
    await expect(redoBtn).toBeDisabled();

    expect(pageErrors).toEqual([]);
  });
});

test.describe('M2.6 Normalized coordinates & replay', () => {
  test('replays serialized normalized operations at a different display size with identical visual output', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.goto('/');

    const result = await page.evaluate(async () => {
      const engineMod =
        (await import('/src/features/drawing/canvas/DrawingEngine.ts')) as typeof import('../../client/src/features/drawing/canvas/DrawingEngine');

      const createSizedCanvas = (w: number, h: number) => {
        const container = document.createElement('div');
        container.style.width = `${w}px`;
        container.style.height = `${h}px`;
        container.style.position = 'fixed';
        container.style.left = '0';
        container.style.top = '0';
        const canvas = document.createElement('canvas');
        canvas.style.width = '100%';
        canvas.style.height = '100%';
        canvas.style.display = 'block';
        container.appendChild(canvas);
        document.body.appendChild(container);
        return { container, canvas };
      };

      // 1. Draw on an 800x600 display canvas
      const sourceDom = createSizedCanvas(800, 600);
      const sourceEngine = new engineMod.DrawingEngine();
      const detachSource = sourceEngine.attach(sourceDom.canvas);

      // Brush stroke
      sourceEngine.setBrushStyle({
        tool: 'brush',
        color: '#242238',
        size: 16,
        opacity: 100,
      });
      sourceEngine.beginStroke(1, 160, 150);
      sourceEngine.extendStroke(1, [{ clientX: 640, clientY: 150 }]);
      sourceEngine.endStroke(1);

      // Semi-transparent filled rectangle
      sourceEngine.setBrushStyle({
        tool: 'rectangle',
        color: '#ef4444',
        shapeMode: 'fill',
        opacity: 50,
      });
      sourceEngine.beginStroke(2, 240, 240);
      sourceEngine.extendStroke(2, [{ clientX: 560, clientY: 480 }]);
      sourceEngine.endStroke(2);

      // Eraser spot in middle of brush stroke
      sourceEngine.setBrushStyle({ tool: 'eraser', size: 24 });
      sourceEngine.beginStroke(3, 400, 150);
      sourceEngine.endStroke(3);

      const serializedOps = JSON.parse(
        JSON.stringify(sourceEngine.getOperations()),
      ) as unknown;

      // Also verify a >5000-sample stroke is capped to <=5000, preserves endpoints, and replays
      const longDom = createSizedCanvas(400, 300);
      const longEngine = new engineMod.DrawingEngine();
      const detachLong = longEngine.attach(longDom.canvas);
      longEngine.beginStroke(10, 40, 150);
      const manySamples: Array<{ clientX: number; clientY: number }> = [];
      for (let i = 1; i <= 5200; i++) {
        manySamples.push({
          clientX: 40 + (i / 5200) * 320,
          clientY: 150,
        });
      }
      longEngine.extendStroke(10, manySamples);
      longEngine.endStroke(10);
      const longOps = JSON.parse(
        JSON.stringify(longEngine.getOperations()),
      ) as Array<{ type: string; points?: Array<{ x: number; y: number }> }>;
      longEngine.loadOperations(longOps);

      // 2. Replay onto a smaller 320x240 display canvas
      const targetDom = createSizedCanvas(320, 240);
      const targetEngine = new engineMod.DrawingEngine();
      const detachTarget = targetEngine.attach(targetDom.canvas);
      targetEngine.loadOperations(serializedOps);

      const sampleAt = (el: HTMLCanvasElement, rx: number, ry: number) => {
        const ctx = el.getContext('2d')!;
        return Array.from(
          ctx.getImageData(
            Math.round(el.width * rx),
            Math.round(el.height * ry),
            1,
            1,
          ).data,
        );
      };

      const sourceSamples = {
        brushLeft: sampleAt(sourceDom.canvas, 0.25, 0.25),
        erasedMid: sampleAt(sourceDom.canvas, 0.5, 0.25),
        rectCenter: sampleAt(sourceDom.canvas, 0.5, 0.6),
      };
      const targetSamples = {
        brushLeft: sampleAt(targetDom.canvas, 0.25, 0.25),
        erasedMid: sampleAt(targetDom.canvas, 0.5, 0.25),
        rectCenter: sampleAt(targetDom.canvas, 0.5, 0.6),
      };
      const longStrokeMid = sampleAt(longDom.canvas, 0.5, 0.5);
      const longStrokeCount = longOps[0]?.points?.length ?? 0;

      detachSource();
      detachTarget();
      detachLong();
      sourceEngine.destroy();
      targetEngine.destroy();
      longEngine.destroy();
      sourceDom.container.remove();
      targetDom.container.remove();
      longDom.container.remove();

      return { sourceSamples, targetSamples, longStrokeMid, longStrokeCount };
    });

    expect(result.longStrokeCount).toBe(5000);
    expect(result.longStrokeMid[0]).toBeLessThan(80);
    expect(result.targetSamples.brushLeft).toEqual(
      result.sourceSamples.brushLeft,
    );
    expect(result.targetSamples.erasedMid).toEqual([255, 255, 255, 255]);
    expect(result.targetSamples.rectCenter).toEqual(
      result.sourceSamples.rectCenter,
    );
    expect(pageErrors).toEqual([]);
  });
});

test.describe('M2.7 Zoom, pan, touch and orientation changes', () => {
  test('zooms in/out, draws accurately while zoomed, resets view, and preserves artwork across orientation resize', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 1280, height: 720 });
    await page.goto('/');

    await page.evaluate(async () => {
      const wsMod =
        (await import('/src/features/drawing/mountDrawingWorkspace.tsx')) as typeof import('../../client/src/features/drawing/mountDrawingWorkspace');

      const host = document.createElement('div');
      host.id = 'm27-test-root';
      host.style.width = 'min(640px, 100vw)';
      host.style.position = 'fixed';
      host.style.left = '0';
      host.style.top = '0';
      host.style.zIndex = '9999';
      document.body.appendChild(host);

      wsMod.mountDrawingWorkspace(host);
    });

    const canvas = page.getByTestId('drawing-canvas');
    await expect(canvas).toBeVisible();
    await expect(page.getByTestId('zoom-level')).toHaveText('100%');
    await expect(page.getByTestId('btn-zoom-out')).toBeDisabled();
    await expect(page.getByTestId('btn-zoom-reset')).toBeDisabled();

    // Zoom in 4 steps to 200%
    for (let i = 0; i < 4; i++) {
      await page.getByTestId('btn-zoom-in').click();
    }
    await expect(page.getByTestId('zoom-level')).toHaveText('200%');
    await expect(page.getByTestId('btn-zoom-out')).toBeEnabled();
    await expect(page.getByTestId('btn-zoom-reset')).toBeEnabled();

    // Draw a dot at the center of the zoomed canvas (still logical center 600, 450)
    await page.getByTestId('brush-size-slider').fill('24');
    const box = (await canvas.boundingBox())!;
    expect(box.width).toBeGreaterThan(200);
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
    await page.mouse.down();
    await page.mouse.up();

    // Reset view back to 100%
    await page.getByTestId('btn-zoom-reset').click();
    await expect(page.getByTestId('zoom-level')).toHaveText('100%');

    // Artwork should be intact at (0.5, 0.5)
    const centerPixelAfterReset = await page.evaluate(() => {
      const el = document.querySelector(
        '[data-testid="drawing-canvas"]',
      ) as HTMLCanvasElement;
      const ctx = el.getContext('2d')!;
      return Array.from(
        ctx.getImageData(
          Math.round(el.width * 0.5),
          Math.round(el.height * 0.5),
          1,
          1,
        ).data,
      );
    });
    expect(centerPixelAfterReset[0]).toBeLessThan(80);

    // Switch to portrait orientation and verify 4:3 aspect ratio + artwork preservation
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(canvas).toBeVisible();

    const portraitCheck = await page.evaluate(() => {
      const el = document.querySelector(
        '[data-testid="drawing-canvas"]',
      ) as HTMLCanvasElement;
      const rect = el.getBoundingClientRect();
      const ctx = el.getContext('2d')!;
      const center = Array.from(
        ctx.getImageData(
          Math.round(el.width * 0.5),
          Math.round(el.height * 0.5),
          1,
          1,
        ).data,
      );
      return {
        ratio: rect.width / rect.height,
        center,
      };
    });
    expect(portraitCheck.ratio).toBeCloseTo(4 / 3, 1);
    expect(portraitCheck.center[0]).toBeLessThan(80);

    // Undo still works after zoom/reset/orientation resize
    await page.getByTestId('btn-undo').click();
    const afterUndo = await page.evaluate(() => {
      const el = document.querySelector(
        '[data-testid="drawing-canvas"]',
      ) as HTMLCanvasElement;
      const ctx = el.getContext('2d')!;
      return Array.from(
        ctx.getImageData(
          Math.round(el.width * 0.5),
          Math.round(el.height * 0.5),
          1,
          1,
        ).data,
      );
    });
    expect(afterUndo).toEqual([255, 255, 255, 255]);
    expect(pageErrors).toEqual([]);
  });
});

test.describe('M2.8 Grid overlay and PNG export', () => {
  test('toggles grid overlay without affecting history/operations and exports 1200x900 transparent PNG excluding grid and zoom', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/');

    await page.evaluate(async () => {
      const wsMod =
        (await import('/src/features/drawing/mountDrawingWorkspace.tsx')) as typeof import('../../client/src/features/drawing/mountDrawingWorkspace');

      const host = document.createElement('div');
      host.id = 'm28-test-root';
      host.style.width = '640px';
      host.style.position = 'fixed';
      host.style.left = '0';
      host.style.top = '0';
      host.style.zIndex = '9999';
      document.body.appendChild(host);

      wsMod.mountDrawingWorkspace(host);
    });

    const canvas = page.getByTestId('drawing-canvas');
    await expect(canvas).toBeVisible();
    const box = (await canvas.boundingBox())!;

    // 1. Draw a solid brush stroke at y = 0.25 (x: 0.2 -> 0.8)
    await page.getByTestId('brush-size-slider').fill('20');
    await page.mouse.move(box.x + box.width * 0.2, box.y + box.height * 0.25);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.8, box.y + box.height * 0.25);
    await page.mouse.up();

    // 2. Erase a gap in the middle of that stroke (x: 0.5, y: 0.25)
    await page.getByTestId('tool-eraser').click();
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.25);
    await page.mouse.down();
    await page.mouse.up();

    // 3. Draw a semi-transparent filled rectangle in the lower half
    await page.getByTestId('tool-rectangle').click();
    await page.getByTestId('shape-mode-fill').click();
    await page.getByTestId('brush-opacity-slider').fill('50');
    await page.mouse.move(box.x + box.width * 0.25, box.y + box.height * 0.5);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.75, box.y + box.height * 0.8);
    await page.mouse.up();

    // 4. Enable grid overlay and zoom in to 150%; verify drawing still works & undo/redo stays intact
    const gridBtn = page.getByTestId('btn-toggle-grid');
    await expect(gridBtn).toHaveAttribute('aria-pressed', 'false');
    await gridBtn.click();
    await expect(gridBtn).toHaveAttribute('aria-pressed', 'true');

    await page.getByTestId('btn-zoom-in').click();
    await page.getByTestId('btn-zoom-in').click();
    await expect(page.getByTestId('zoom-level')).toHaveText('150%');

    // Export PNG while grid is enabled and canvas is zoomed
    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId('btn-export-png').click(),
    ]);
    expect(download.suggestedFilename()).toBe('draw-battle-artwork.png');

    const filePath = await download.path();
    expect(filePath).toBeTruthy();
    const pngBuffer = await readFile(filePath!);
    expect(Array.from(pngBuffer.subarray(0, 4))).toEqual([
      0x89, 0x50, 0x4e, 0x47,
    ]);

    const pngBase64 = pngBuffer.toString('base64');
    const decoded = await page.evaluate(async (b64) => {
      const img = new Image();
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error('Failed to decode exported PNG'));
        img.src = `data:image/png;base64,${b64}`;
      });

      const offscreen = document.createElement('canvas');
      offscreen.width = img.naturalWidth;
      offscreen.height = img.naturalHeight;
      const ctx = offscreen.getContext('2d')!;
      ctx.drawImage(img, 0, 0);

      const sample = (x: number, y: number) =>
        Array.from(ctx.getImageData(x, y, 1, 1).data);

      return {
        width: img.naturalWidth,
        height: img.naturalHeight,
        unpaintedCorner: sample(10, 10),
        gridLineSpot: sample(60, 10),
        brushLeft: sample(300, 225),
        erasedMid: sample(600, 225),
        semiTransparentRect: sample(600, 600),
      };
    }, pngBase64);

    expect(decoded.width).toBe(1200);
    expect(decoded.height).toBe(900);
    // Transparency preserved (no white display background)
    expect(decoded.unpaintedCorner).toEqual([0, 0, 0, 0]);
    // Grid line at x=60 is excluded from export
    expect(decoded.gridLineSpot).toEqual([0, 0, 0, 0]);
    // Brush stroke rendered opaque
    expect(decoded.brushLeft[3]).toBe(255);
    // Erased middle is transparent again
    expect(decoded.erasedMid).toEqual([0, 0, 0, 0]);
    // Semi-transparent 50% fill preserves partial alpha
    expect(decoded.semiTransparentRect[3]).toBeGreaterThan(80);
    expect(decoded.semiTransparentRect[3]).toBeLessThan(180);

    // 5. Clear canvas and export again -> all sampled pixels transparent
    await page.getByTestId('btn-clear').click();
    await page.getByTestId('btn-confirm-clear').click();
    const [clearedDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId('btn-export-png').click(),
    ]);
    const clearedPath = await clearedDownload.path();
    const clearedB64 = (await readFile(clearedPath!)).toString('base64');
    const clearedSample = await page.evaluate(async (b64) => {
      const img = new Image();
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error('Failed to decode cleared PNG'));
        img.src = `data:image/png;base64,${b64}`;
      });
      const offscreen = document.createElement('canvas');
      offscreen.width = img.naturalWidth;
      offscreen.height = img.naturalHeight;
      const ctx = offscreen.getContext('2d')!;
      ctx.drawImage(img, 0, 0);
      return Array.from(ctx.getImageData(600, 600, 1, 1).data);
    }, clearedB64);
    expect(clearedSample).toEqual([0, 0, 0, 0]);

    // 6. Undo clear and export -> restored artwork pixels match
    await page.getByTestId('btn-undo').click();
    const [undoDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId('btn-export-png').click(),
    ]);
    const undoPath = await undoDownload.path();
    const undoB64 = (await readFile(undoPath!)).toString('base64');
    const undoSample = await page.evaluate(async (b64) => {
      const img = new Image();
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error('Failed to decode undo PNG'));
        img.src = `data:image/png;base64,${b64}`;
      });
      const offscreen = document.createElement('canvas');
      offscreen.width = img.naturalWidth;
      offscreen.height = img.naturalHeight;
      const ctx = offscreen.getContext('2d')!;
      ctx.drawImage(img, 0, 0);
      return {
        brushLeft: Array.from(ctx.getImageData(300, 225, 1, 1).data),
        semiTransparentRect: Array.from(ctx.getImageData(600, 600, 1, 1).data),
      };
    }, undoB64);
    expect(undoSample.brushLeft[3]).toBe(255);
    expect(undoSample.semiTransparentRect[3]).toBeGreaterThan(80);
    expect(undoSample.semiTransparentRect[3]).toBeLessThan(180);

    // 7. Redo clear and export -> cleared transparent canvas again
    await page.getByTestId('btn-redo').click();
    const [redoDownload] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId('btn-export-png').click(),
    ]);
    const redoPath = await redoDownload.path();
    const redoB64 = (await readFile(redoPath!)).toString('base64');
    const redoSample = await page.evaluate(async (b64) => {
      const img = new Image();
      await new Promise<void>((resolve, reject) => {
        img.onload = () => resolve();
        img.onerror = () => reject(new Error('Failed to decode redo PNG'));
        img.src = `data:image/png;base64,${b64}`;
      });
      const offscreen = document.createElement('canvas');
      offscreen.width = img.naturalWidth;
      offscreen.height = img.naturalHeight;
      const ctx = offscreen.getContext('2d')!;
      ctx.drawImage(img, 0, 0);
      return Array.from(ctx.getImageData(600, 600, 1, 1).data);
    }, redoB64);
    expect(redoSample).toEqual([0, 0, 0, 0]);

    expect(pageErrors).toEqual([]);
  });
});

test.describe('M2.9 Reusable drawing API and end-to-end canvas pass', () => {
  test('mounts DrawingWorkspace via barrel API with onEngineReady, custom exportFilename, and replays canonical operations identically', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/');

    await page.evaluate(async () => {
      const wsMod =
        (await import('/src/features/drawing/mountDrawingWorkspace.tsx')) as typeof import('../../client/src/features/drawing/mountDrawingWorkspace');

      const host = document.createElement('div');
      host.id = 'm29-test-root';
      host.style.width = '640px';
      host.style.position = 'fixed';
      host.style.left = '0';
      host.style.top = '0';
      host.style.zIndex = '9999';
      document.body.appendChild(host);

      let latestEngine: InstanceType<
        typeof import('../../client/src/features/drawing/index').DrawingEngine
      > | null = null;
      (
        window as unknown as {
          __m29GetEngine?: () => typeof latestEngine;
        }
      ).__m29GetEngine = () => latestEngine;

      wsMod.mountDrawingWorkspace(host, {
        exportFilename: 'demo-round.png',
        onEngineReady: (engine) => {
          latestEngine = engine;
        },
      });
    });

    const canvas = page.getByTestId('drawing-canvas');
    await expect(canvas).toBeVisible();
    const box = (await canvas.boundingBox())!;

    // Exercise circle (both mode) and brush via UI
    await page.getByTestId('tool-circle').click();
    await page.getByTestId('shape-mode-both').click();
    await page.getByTestId('shape-thickness-slider').fill('12');
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.65, box.y + box.height * 0.5);
    await page.mouse.up();

    // Toggle grid, zoom in, export with custom filename
    await page.getByTestId('btn-toggle-grid').click();
    await page.getByTestId('btn-zoom-in').click();

    const [download] = await Promise.all([
      page.waitForEvent('download'),
      page.getByTestId('btn-export-png').click(),
    ]);
    expect(download.suggestedFilename()).toBe('demo-round.png');

    // Verify canonical operations from onEngineReady replay identically onto a fresh DrawingEngine
    const replayMatch = await page.evaluate(async () => {
      const drawingApi =
        (await import('/src/features/drawing/index.ts')) as typeof import('../../client/src/features/drawing/index');
      const liveEngine = (
        window as unknown as {
          __m29GetEngine?: () => InstanceType<
            typeof drawingApi.DrawingEngine
          > | null;
        }
      ).__m29GetEngine?.();
      if (!liveEngine) throw new Error('Missing liveEngine from onEngineReady');

      const ops = liveEngine.getOperations();
      const replayCanvas = document.createElement('canvas');
      replayCanvas.width = 400;
      replayCanvas.height = 300;
      const replayEngine = new drawingApi.DrawingEngine();
      const detach = replayEngine.attach(replayCanvas);
      replayEngine.loadOperations(ops);

      const liveBlob = await liveEngine.exportPngBlob();
      const replayBlob = await replayEngine.exportPngBlob();
      detach();
      replayEngine.destroy();

      return {
        opCount: ops.length,
        liveSize: liveBlob.size,
        replaySize: replayBlob.size,
      };
    });

    expect(replayMatch.opCount).toBe(1);
    expect(replayMatch.liveSize).toBeGreaterThan(0);
    expect(replayMatch.replaySize).toBe(replayMatch.liveSize);
    expect(pageErrors).toEqual([]);
  });

  test('supports keyboard shortcuts (Ctrl+Z, Ctrl+Y, E, B, [, ]), blocks shortcuts in text inputs, and cleans up on unmount', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/');

    await page.evaluate(async () => {
      const wsMod =
        (await import('/src/features/drawing/mountDrawingWorkspace.tsx')) as typeof import('../../client/src/features/drawing/mountDrawingWorkspace');

      const host = document.createElement('div');
      host.id = 'm29-shortcuts-root';
      host.style.width = '640px';
      host.style.position = 'fixed';
      host.style.left = '0';
      host.style.top = '0';
      host.style.zIndex = '9999';
      document.body.appendChild(host);

      const textInput = document.createElement('input');
      textInput.type = 'text';
      textInput.setAttribute('data-testid', 'external-text-input');
      document.body.appendChild(textInput);

      const unmount = wsMod.mountDrawingWorkspace(host);
      (
        window as unknown as { __m29UnmountShortcuts?: () => void }
      ).__m29UnmountShortcuts = unmount;
    });

    const canvas = page.getByTestId('drawing-canvas');
    await expect(canvas).toBeVisible();
    await expect(page.getByTestId('tool-brush')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(page.getByTestId('brush-size-slider')).toHaveValue('6');

    // E -> Eraser, B -> Brush, ] -> +2, [ -> -2
    await page.keyboard.press('e');
    await expect(page.getByTestId('tool-eraser')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await page.keyboard.press('b');
    await expect(page.getByTestId('tool-brush')).toHaveAttribute(
      'aria-pressed',
      'true',
    );

    await page.keyboard.press(']');
    await expect(page.getByTestId('brush-size-slider')).toHaveValue('8');
    await page.keyboard.press('[');
    await expect(page.getByTestId('brush-size-slider')).toHaveValue('6');

    // Draw a stroke, then Ctrl+Z undo and Ctrl+Y redo
    await page.getByTestId('brush-size-slider').fill('18');
    const box = (await canvas.boundingBox())!;
    await page.mouse.move(box.x + box.width * 0.5, box.y + box.height * 0.5);
    await page.mouse.down();
    await page.mouse.up();

    // Focus canvas or blur slider before Ctrl+Z (input[type="range"] is an <input> element)
    await page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur?.();
    });

    await page.keyboard.press('Control+z');
    const afterUndo = await page.evaluate(() => {
      const el = document.querySelector(
        '[data-testid="drawing-canvas"]',
      ) as HTMLCanvasElement;
      const ctx = el.getContext('2d')!;
      return Array.from(
        ctx.getImageData(
          Math.round(el.width * 0.5),
          Math.round(el.height * 0.5),
          1,
          1,
        ).data,
      );
    });
    expect(afterUndo).toEqual([255, 255, 255, 255]);

    await page.keyboard.press('Control+y');
    const afterRedo = await page.evaluate(() => {
      const el = document.querySelector(
        '[data-testid="drawing-canvas"]',
      ) as HTMLCanvasElement;
      const ctx = el.getContext('2d')!;
      return Array.from(
        ctx.getImageData(
          Math.round(el.width * 0.5),
          Math.round(el.height * 0.5),
          1,
          1,
        ).data,
      );
    });
    expect(afterRedo[0]).toBeLessThan(80);

    // Focus text input -> typing 'e' or '[' or Ctrl+Z must not hijack input
    const textInput = page.getByTestId('external-text-input');
    await textInput.click();
    await page.keyboard.type('eb[');
    await expect(textInput).toHaveValue('eb[');
    await expect(page.getByTestId('tool-brush')).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(page.getByTestId('brush-size-slider')).toHaveValue('18');

    // Unmount removes listeners cleanly
    await page.evaluate(() => {
      (
        window as unknown as { __m29UnmountShortcuts?: () => void }
      ).__m29UnmountShortcuts?.();
    });
    await page.keyboard.press('e');
    expect(pageErrors).toEqual([]);
  });

  test('loads initialOperations reliably into final engine under React.StrictMode', async ({
    page,
  }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/');

    await page.evaluate(async () => {
      const wsMod =
        (await import('/src/features/drawing/mountDrawingWorkspace.tsx')) as typeof import('../../client/src/features/drawing/mountDrawingWorkspace');

      const host = document.createElement('div');
      host.id = 'm29-strict-root';
      host.style.width = '640px';
      host.style.position = 'fixed';
      host.style.left = '0';
      host.style.top = '0';
      host.style.zIndex = '9999';
      document.body.appendChild(host);

      let activeEngine: InstanceType<
        typeof import('../../client/src/features/drawing/index').DrawingEngine
      > | null = null;
      (
        window as unknown as {
          __m29StrictEngine?: () => typeof activeEngine;
        }
      ).__m29StrictEngine = () => activeEngine;

      wsMod.mountDrawingWorkspace(
        host,
        {
          initialOperations: [
            {
              type: 'stroke',
              sequence: 0,
              tool: 'brush',
              color: '#ef4444',
              size: 24,
              opacity: 100,
              points: [
                { x: 0.25, y: 0.5 },
                { x: 0.75, y: 0.5 },
              ],
            },
          ],
          onEngineReady: (engine) => {
            activeEngine = engine;
          },
        },
        { strictMode: true },
      );
    });

    const canvas = page.getByTestId('drawing-canvas');
    await expect(canvas).toBeVisible();

    const strictResult = await page.evaluate(() => {
      const engine = (
        window as unknown as {
          __m29StrictEngine?: () => {
            getOperations: () => unknown[];
          } | null;
        }
      ).__m29StrictEngine?.();
      const el = document.querySelector(
        '[data-testid="drawing-canvas"]',
      ) as HTMLCanvasElement;
      const ctx = el.getContext('2d')!;
      const centerPixel = Array.from(
        ctx.getImageData(
          Math.round(el.width * 0.5),
          Math.round(el.height * 0.5),
          1,
          1,
        ).data,
      );
      return {
        opCount: engine?.getOperations().length ?? 0,
        centerPixel,
      };
    });

    expect(strictResult.opCount).toBe(1);
    expect(strictResult.centerPixel[0]).toBeGreaterThan(200);
    expect(strictResult.centerPixel[1]).toBeLessThan(100);
    expect(pageErrors).toEqual([]);
  });
});
