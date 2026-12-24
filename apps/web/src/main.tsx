import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { createHashRouter, Navigate } from 'react-router';
import { RouterProvider } from 'react-router/dom';
import { Toaster } from 'sonner';
import { AuthProvider } from './auth/AuthProvider';
import { AppLayout } from './components/AppLayout';
import { ConfigError } from './components/ConfigError';
import { RequireAuth } from './components/RequireAuth';
import { Spinner } from './components/ui';
import { UpdatePrompt } from './components/UpdatePrompt';
import { createBackend } from './lib/config';
import { InboxPage } from './pages/InboxPage';
import { LoginPage } from './pages/LoginPage';
import { SettingsPage } from './pages/SettingsPage';
import { applyInitialTheme, ThemeProvider, useTheme } from './theme';
import './index.css';

applyInitialTheme();

const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 30_000, retry: 1, refetchOnWindowFocus: true },
  },
});

// Hash router: GitHub Pages has no SPA fallback and the repo path is not hard-coded anywhere.
const router = createHashRouter([
  { path: '/prijava', element: <LoginPage /> },
  {
    path: '/',
    // Shown while a lazy page loads on the first visit.
    hydrateFallbackElement: (
      <div className="flex min-h-full items-center justify-center">
        <Spinner label="Nalaganje …" />
      </div>
    ),
    element: (
      <RequireAuth>
        <AppLayout />
      </RequireAuth>
    ),
    children: [
      { index: true, element: <Navigate to="/novo" replace /> },
      { path: 'novo', element: <InboxPage /> },
      // Larger pages load on first visit.
      { path: 'triage', lazy: async () => ({ Component: (await import('./pages/TriagePage')).TriagePage }) },
      { path: 'ciscenje', lazy: async () => ({ Component: (await import('./pages/CleanupPage')).CleanupPage }) },
      { path: 'uvoz', lazy: async () => ({ Component: (await import('./pages/ImportPage')).ImportPage }) },
      { path: 'zgodovina', lazy: async () => ({ Component: (await import('./pages/HistoryPage')).HistoryPage }) },
      { path: 'skupine', lazy: async () => ({ Component: (await import('./pages/GroupsPage')).GroupsPage }) },
      { path: 'tematike', lazy: async () => ({ Component: (await import('./pages/TopicsPage')).TopicsPage }) },
      { path: 'plani', lazy: async () => ({ Component: (await import('./pages/PlansPage')).PlansPage }) },
      { path: 'pravila', lazy: async () => ({ Component: (await import('./pages/RulesPage')).RulesPage }) },
      { path: 'statistika', lazy: async () => ({ Component: (await import('./pages/StatsPage')).StatsPage }) },
      { path: 'kakovost', lazy: async () => ({ Component: (await import('./pages/QualityPage')).QualityPage }) },
      { path: 'nastavitve', element: <SettingsPage /> },
      { path: '*', element: <Navigate to="/novo" replace /> },
    ],
  },
]);

function ThemedToaster() {
  const { preference } = useTheme();
  return <Toaster theme={preference} position="bottom-center" offset={{ bottom: 88 }} mobileOffset={{ bottom: 88 }} />;
}

const config = createBackend();
const root = createRoot(document.getElementById('root')!);

root.render(
  <StrictMode>
    <ThemeProvider>
      {config.ok ? (
        <QueryClientProvider client={queryClient}>
          <AuthProvider backend={config.backend}>
            <RouterProvider router={router} />
          </AuthProvider>
        </QueryClientProvider>
      ) : (
        <ConfigError missing={config.missing} invalid={config.invalid} />
      )}
      <ThemedToaster />
      {import.meta.env.PROD ? <UpdatePrompt /> : null}
    </ThemeProvider>
  </StrictMode>,
);
