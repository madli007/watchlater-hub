import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { RequireAuth } from '@/components/RequireAuth';
import { createMockBackend } from '@/lib/mock-backend';
import { LoginPage } from '@/pages/LoginPage';
import { AuthProvider } from './AuthProvider';

function setup(initial: string) {
  const backend = createMockBackend();
  const router = createMemoryRouter(
    [
      { path: '/prijava', element: <LoginPage /> },
      { path: '/triage', element: <RequireAuth><p>Triage vsebina</p></RequireAuth> },
      { path: '/novo', element: <RequireAuth><p>Novo vsebina</p></RequireAuth> },
    ],
    { initialEntries: [initial] },
  );
  render(
    <QueryClientProvider client={new QueryClient()}>
      <AuthProvider backend={backend}>
        <RouterProvider router={router} />
      </AuthProvider>
    </QueryClientProvider>,
  );
  return { router };
}

async function login(username: string, password: string) {
  fireEvent.change(await screen.findByLabelText('Uporabniško ime'), { target: { value: username } });
  fireEvent.change(screen.getByLabelText('Geslo'), { target: { value: password } });
  fireEvent.click(screen.getByRole('button', { name: 'Prijava' }));
}

describe('login flow (mock backend)', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => cleanup());

  it('redirects to login and back to the requested page after a successful sign-in', async () => {
    const { router } = setup('/triage');
    await waitFor(() => expect(router.state.location.pathname).toBe('/prijava'));
    expect(router.state.location.search).toBe('?next=%2Ftriage');
    await login('Test', 'pravilno-geslo-123');
    expect(await screen.findByText('Triage vsebina')).toBeTruthy();
  });

  it('shows an error for a wrong password and keeps the user on the login page', async () => {
    setup('/novo');
    await login('test', 'narobe');
    expect((await screen.findByRole('alert')).textContent).toMatch(/Napačno uporabniško ime ali geslo/);
    expect((screen.getByLabelText('Geslo') as HTMLInputElement).value).toBe('');
  });

  it('validates the username before calling the backend', async () => {
    setup('/novo');
    await login('ma tej', 'x');
    expect((await screen.findByRole('alert')).textContent).toMatch(/Dovoljene so/);
  });

  it('an expired session returns to login with a notice and keeps the address', async () => {
    const { router } = setup('/novo');
    await login('test', 'pravilno-geslo-123');
    await screen.findByText('Novo vsebina');
    await act(async () => router.navigate('/triage'));
    await act(async () => window.__wlhMock!.expireSession());
    await waitFor(() => expect(router.state.location.pathname).toBe('/prijava'));
    expect(router.state.location.search).toBe('?next=%2Ftriage');
    expect(screen.getByRole('status').textContent).toMatch(/Seja je potekla/);
  });
});
