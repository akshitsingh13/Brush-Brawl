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
