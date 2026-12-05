import { DrawingWorkspace } from './index';

/**
 * Development-only playground for manually testing the M2 Drawing Engine.
 */
export default function DevDrawingPlayground() {
  return (
    <main className="shell">
      <section className="shell-card shell-card--wide">
        <header
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '1rem',
            marginBottom: '1rem',
            flexWrap: 'wrap',
          }}
        >
          <div>
            <p className="eyebrow">Dev Mode</p>
            <h1 style={{ margin: 0 }}>M2 Drawing Engine Playground</h1>
          </div>
          <a className="button button--secondary" href="/">
            Back to App
          </a>
        </header>
        <DrawingWorkspace />
      </section>
    </main>
  );
}
