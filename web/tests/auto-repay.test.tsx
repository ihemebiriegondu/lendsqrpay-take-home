import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AutoRepayTimeline } from '@/components/organisms/auto-repay-timeline';
import { AutoRepayToggle } from '@/components/organisms/auto-repay-toggle';
import { QueryProvider } from '@/providers/query-provider';

const setting = {
  data: {
    enabled: false,
    nextAttempt: { at: '2026-06-10T07:00:00.000Z', amount: 10_500 },
  },
};

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

describe('auto-repay toggle', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('asks for confirmation and shows the next collection before turning on', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === 'PUT') return json({ data: { enabled: true, nextAttempt: setting.data.nextAttempt } });
      if (url.includes('/attempts')) return json({ data: [] });
      return json(setting);
    });
    vi.stubGlobal('fetch', fetchMock);

    render(
      <QueryProvider>
        <AutoRepayToggle loanId={4} />
      </QueryProvider>,
    );

    expect(await screen.findByRole('switch', { name: 'Auto-repay' })).toHaveAttribute('aria-checked', 'false');
    fireEvent.click(screen.getByRole('switch', { name: 'Auto-repay' }));
    const confirm = screen.getByRole('dialog', { name: 'Turn on auto-repay' });
    expect(confirm).toHaveTextContent(/10 Jun/);
    expect(confirm).toHaveTextContent(/08:00/);
    expect(confirm).toHaveTextContent(/10,500/);

    fireEvent.click(screen.getByRole('button', { name: 'Turn on' }));
    await waitFor(() => {
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining('/loans/4/auto-repay'),
        expect.objectContaining({ method: 'PUT', body: JSON.stringify({ enabled: true }) }),
      );
    });
    expect(await screen.findByRole('switch', { name: 'Auto-repay' })).toHaveAttribute('aria-checked', 'true');
  });
});

describe('auto-repay timeline', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('shows a loading state, then an empty list', async () => {
    let resolveFetch: (value: Response) => void = () => undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn(
        () =>
          new Promise<Response>((resolve) => {
            resolveFetch = resolve;
          }),
      ),
    );

    const view = render(
      <QueryProvider>
        <AutoRepayTimeline loanId={4} setting={setting.data} />
      </QueryProvider>,
    );
    expect(screen.getByText('Loading attempts')).toBeInTheDocument();

    resolveFetch(json({ data: [] }));
    expect(await screen.findByText('No attempts yet.')).toBeInTheDocument();
    view.unmount();
  });

  it('shows an error and a finished attempt', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ error: { message: 'nope' } }, 500)));
    const failed = render(
      <QueryProvider>
        <AutoRepayTimeline loanId={4} setting={setting.data} />
      </QueryProvider>,
    );
    expect(await screen.findByRole('alert')).toHaveTextContent('We could not load auto-repay attempts.');
    failed.unmount();

    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        json({
          data: [
            {
              id: 9,
              scheduledAt: '2026-06-10T07:00:00.000Z',
              amountAttempted: 10500,
              amountCollected: 10000,
              result: 'partial',
              reason: 'Collected part of the instalment',
            },
          ],
        }),
      ),
    );
    render(
      <QueryProvider>
        <AutoRepayTimeline loanId={4} setting={{ ...setting.data, enabled: true, nextAttempt: { at: '2020-01-01T00:00:00.000Z', amount: 500 } }} />
      </QueryProvider>,
    );
    expect(await screen.findByText('Partial')).toBeInTheDocument();
    expect(screen.getByText(/Tried/)).toHaveTextContent('₦10,500.00');
    expect(screen.getByText(/collected/)).toHaveTextContent('₦10,000.00');
    expect(screen.getByText('The next collection is already due.')).toBeInTheDocument();
  });
});
