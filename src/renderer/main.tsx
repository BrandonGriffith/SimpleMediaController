import { createRoot } from 'react-dom/client';
import type { AppApi } from '../shared/types.ts';
import { App } from './App.tsx';
import { ErrorBoundary } from './ErrorScreen.tsx';
import './styles.css';

declare global {
  interface Window {
    media: AppApi;
  }
}

createRoot(document.getElementById('root')!).render(
  <ErrorBoundary>
    <App />
  </ErrorBoundary>,
);
