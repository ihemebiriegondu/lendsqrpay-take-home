import { focusManager } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import { WalletSummary } from '@/components/organisms/wallet-summary';
import { formatNaira } from '@/lib/format';
import { QueryProvider } from '@/providers/query-provider';

let balance = 7_500;

function walletBody() {
  return {
    data: {
      id: 2,
      accountNumber: '9000000002',
      accountName: 'Tunde Bakare',
      balance,
      currency: 'NGN',
      status: 'active',
    },
  };
}

beforeEach(() => {
  balance = 7_500;
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(JSON.stringify(walletBody()), { status: 200, headers: { 'Content-Type': 'application/json' } })),
  );
});

afterEach(() => {
  focusManager.setFocused(true);
  vi.unstubAllGlobals();
});

describe('home balance', () => {
  it('shows a balance that changed while the tab was in the background', async () => {
    render(
      <QueryProvider>
        <WalletSummary />
      </QueryProvider>,
    );

    expect(await screen.findByText(formatNaira(7_500))).toBeInTheDocument();
    balance = 6_500;
    focusManager.setFocused(false);
    focusManager.setFocused(true);

    expect(await screen.findByText(formatNaira(6_500))).toBeInTheDocument();
  });

  it('shows a balance that changed while Home was closed', async () => {
    const view = render(
      <QueryProvider>
        <WalletSummary />
      </QueryProvider>,
    );

    expect(await screen.findByText(formatNaira(7_500))).toBeInTheDocument();
    balance = 6_500;
    view.rerender(
      <QueryProvider>
        <div />
      </QueryProvider>,
    );
    view.rerender(
      <QueryProvider>
        <WalletSummary />
      </QueryProvider>,
    );

    expect(await screen.findByText(formatNaira(6_500))).toBeInTheDocument();
  });
});
