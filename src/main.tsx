import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import {AppErrorBoundary} from './components/AppErrorBoundary.tsx';
import {tryAutoReloadForChunkError} from './utils/chunkRecovery.ts';
import './index.css';

window.addEventListener('vite:preloadError', (event) => {
  if (tryAutoReloadForChunkError()) {
    event.preventDefault();
  }
});

createRoot(document.getElementById('root')!).render(
  <AppErrorBoundary>
    <App />
  </AppErrorBoundary>
);
