import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeSessionUser, renderWithProviders } from '../test/utils';
import { CommissionCard } from './CommissionCard';

const hoisted = vi.hoisted(() => ({ api: vi.fn(), roles: ['SUPER_ADMIN'] as string[] }));
vi.mock('../lib/api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../lib/api')>()),
  api: hoisted.api,
}));
vi.mock('../auth/AuthContext', () => ({
  useUser: () => ({ ...makeSessionUser({ permissions: ['charge_rules.read', 'charge_rules.manage'] }), roleCodes: hoisted.roles }),
  useAuth: () => ({ status: 'signedIn' }),
}));

const rate = (value: string) => ({ rate: value, exempt: false, effectiveFrom: '2026-01-01', effectiveTo: null });
const state = {
  mode: 'PER_DEPARTMENT',
  since: '2026-01-01',
  asAt: '2026-12-04',
  general: { current: rate('10'), upcoming: null },
  departments: [
    { id: 'd1', code: 'PHARM', name: 'Pharmacy', isActive: true, current: rate('5'), upcoming: null },
    { id: 'd2', code: 'LAB', name: 'Laboratory', isActive: true, current: null, upcoming: null },
  ],
  channelRules: 0,
};

function start() {
  hoisted.api.mockImplementation(async () => state);
  renderWithProviders(<CommissionCard hospitalId="h1" />, { path: '/', route: '/' });
}

describe('commission card', () => {
  beforeEach(() => {
    hoisted.api.mockReset();
    hoisted.roles = ['SUPER_ADMIN'];
  });

  it('shows each department rate and points out the ones without a percentage', async () => {
    start();
    expect(await screen.findByText('Different percentage per department', { exact: false })).toBeInTheDocument();
    expect(screen.getByText('5%')).toBeInTheDocument();
    expect(screen.getByText('Not set')).toBeInTheDocument();
    expect(screen.getByText('1 department has no percentage yet.')).toBeInTheDocument();
  });

  it('lets only a super admin change it', async () => {
    hoisted.roles = ['ADMIN'];
    start();
    await screen.findByText('Not set');
    expect(screen.queryByRole('button', { name: 'Change commission' })).not.toBeInTheDocument();
  });

  it('sends only the departments that changed, leaving the unchanged general rate out', async () => {
    start();
    await userEvent.click(await screen.findByRole('button', { name: 'Change commission' }));
    await userEvent.type(screen.getByLabelText('Rate for Laboratory'), '2.5');
    await userEvent.click(screen.getByRole('button', { name: 'Save commission' }));
    await waitFor(() =>
      expect(hoisted.api).toHaveBeenCalledWith('/hospitals/h1/commission', {
        method: 'PUT',
        body: { mode: 'PER_DEPARTMENT', effectiveFrom: '2026-12-04', departments: [{ departmentId: 'd2', rate: 2.5 }] },
      }),
    );
  });

  it('refuses a rate above 100', async () => {
    start();
    await userEvent.click(await screen.findByRole('button', { name: 'Change commission' }));
    await userEvent.type(screen.getByLabelText('Rate for Laboratory'), '101');
    expect(screen.getByText('Laboratory: enter a rate from 0 to 100.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save commission' })).toBeDisabled();
  });
});
