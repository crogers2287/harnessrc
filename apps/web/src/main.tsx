import { applyPreferences } from './preferences.tsx';
import { prepareMobileHistory } from './navigation.ts';
import { trackViewport } from './viewport.ts';
import { installSelectMenus } from './selectMenu.ts';
import './install.ts';
import React from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { App } from './App.tsx';
import './style.css';
import './workbench.css';
import { selectTransport } from '@harnessrc/client-sdk';

const savedTheme = localStorage.getItem('relay-theme') ?? 'workbench';
document.documentElement.dataset.theme = savedTheme;
document.documentElement.dataset.accent = localStorage.getItem('relay-accent') ?? 'teal';
applyPreferences();
trackViewport();
installSelectMenus();
const client = new QueryClient({
  defaultOptions: { queries: { retry: false, refetchOnWindowFocus: true } },
});
prepareMobileHistory();
const root = createRoot(document.getElementById('root')!);
root.render(
  <main className="pairing">
    <p role="status">Connecting to your gateway…</p>
  </main>,
);
void selectTransport().then(() => {
  root.render(
    <React.StrictMode>
      <QueryClientProvider client={client}>
        <App />
      </QueryClientProvider>
    </React.StrictMode>,
  );
});
if ('serviceWorker' in navigator)
  window.addEventListener('load', () => void navigator.serviceWorker.register('/sw.js'));
