import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import {
  DrawingWorkspace,
  type DrawingWorkspaceProps,
} from './components/DrawingWorkspace';

/**
 * Mounts DrawingWorkspace into a host element and returns an unmount cleanup callback.
 */
export function mountDrawingWorkspace(
  container: HTMLElement,
  props?: DrawingWorkspaceProps,
  options?: { strictMode?: boolean },
): () => void {
  const root = createRoot(container);
  const element = <DrawingWorkspace {...props} />;
  root.render(
    options?.strictMode ? <StrictMode>{element}</StrictMode> : element,
  );
  return () => root.unmount();
}
