import { StrictMode, Suspense, lazy } from 'react';
import { createRoot } from 'react-dom/client';
import App from './app/App';
import './index.css';

const rootElement = document.getElementById('root');

if (!rootElement) {
  throw new Error('Root element "#root" was not found.');
}

const isDevDrawingPlayground =
  import.meta.env.DEV &&
  typeof window !== 'undefined' &&
  new URLSearchParams(window.location.search).get('dev') === 'draw';

const DevDrawingPlayground = isDevDrawingPlayground
  ? lazy(() => import('./features/drawing/DevDrawingPlayground'))
  : null;

createRoot(rootElement).render(
  <StrictMode>
    {DevDrawingPlayground ? (
      <Suspense fallback={null}>
        <DevDrawingPlayground />
      </Suspense>
    ) : (
      <App />
    )}
  </StrictMode>,
);
