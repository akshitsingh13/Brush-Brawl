import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { LoadingGameScreen } from '../src/features/loading/LoadingGameScreen.js';

describe('LoadingGameScreen', () => {
  it('renders Concept B loading heading, Art Master illustration, and indeterminate progress bar', () => {
    const html = renderToStaticMarkup(createElement(LoadingGameScreen));

    expect(html).toContain('data-testid="loading-game-screen"');
    expect(html).toContain('aria-busy="true"');
    expect(html).toContain('Getting Your Game Ready!');
    expect(html).toContain('Preparing your sketchbook duel...');
    expect(html).toContain('The Art Master');
    expect(html).toContain('Checking your session...');
    expect(html).toContain('role="progressbar"');
    expect(html).not.toContain('aria-valuenow=');
    expect(html).toContain('Draw Battle • Preparing your sketchbook studio');
  });
});
