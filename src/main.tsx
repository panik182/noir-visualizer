import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App.tsx';
import './index.css';

// `?bench=1` runs the render benchmark instead of the app, so timings come from
// the same canvas the export uses. `?bench=Y,E` runs only those checks.
const mode = new URLSearchParams(location.search);

if (mode.has('bench')) {
  import('./bench').then(m => m.runBenchmark(mode.get('bench') ?? ''));
} else if (mode.has('icon')) {
  import('./icon').then(m => m.writeIcons());
} else {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}
