'use client';

import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { api } from '@/lib/api-client';
import type { Pagination, Transaction, Wallet } from '@/lib/types';
import { useSession } from './use-session';

export function useWallet() {
  return useQuery({
    queryKey: ['wallet'],
    queryFn: async () => (await api.get<{ data: Wallet }>('/wallet')).data,
    // The balance is the money in the account right now. A minute-old copy is not.
    staleTime: 0,
    refetchOnWindowFocus: true,
  });
}

export function useTransactions(page: number, limit = 10) {
  const { data: session } = useSession();
  return useQuery({
    queryKey: ['transactions', page, limit],
    enabled: Boolean(session),
    placeholderData: keepPreviousData,
    staleTime: 0,
    refetchOnWindowFocus: true,
    queryFn: ({ signal }) =>
      api.get<{ data: Transaction[]; meta: Pagination }>(
        `/wallet/transactions?walletId=${session?.walletId}&page=${page}&limit=${limit}&sort=desc`,
        { signal },
      ),
  });
}
