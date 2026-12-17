'use client';

import { useEffect, useRef } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ApiError, api } from '@/lib/api-client';
import type { AutoRepayAttempt, AutoRepaySetting } from '@/lib/types';

function attemptSignature(attempts: AutoRepayAttempt[] | undefined): string | null {
  if (!attempts) return null;
  return attempts.map((attempt) => `${attempt.id}:${attempt.result}:${attempt.amountCollected}`).join('|');
}

export function useAutoRepay(loanId: number) {
  const queryClient = useQueryClient();
  const setting = useQuery({
    queryKey: ['auto-repay', loanId],
    queryFn: async () => (await api.get<{ data: AutoRepaySetting }>(`/loans/${loanId}/auto-repay`)).data,
    retry: false,
  });

  const update = useMutation({
    mutationFn: async (enabled: boolean) =>
      (await api.put<{ data: AutoRepaySetting }>(`/loans/${loanId}/auto-repay`, { enabled })).data,
    onSuccess: (data) => {
      queryClient.setQueryData(['auto-repay', loanId], data);
      void queryClient.invalidateQueries({ queryKey: ['auto-repay-attempts', loanId] });
    },
  });

  const unavailable = setting.error instanceof ApiError && setting.error.status === 404;

  return { setting, update, unavailable };
}

export function useAutoRepayAttempts(loanId: number, enabled: boolean, refreshWhileDue: boolean) {
  const queryClient = useQueryClient();
  const attempts = useQuery({
    queryKey: ['auto-repay-attempts', loanId],
    queryFn: async () => (await api.get<{ data: AutoRepayAttempt[] }>(`/loans/${loanId}/auto-repay/attempts`)).data,
    enabled,
    refetchInterval: refreshWhileDue ? 4_000 : false,
    retry: false,
  });
  const seen = useRef<string | null>(null);
  const signature = attemptSignature(attempts.data);

  useEffect(() => {
    if (signature === null) return;
    if (seen.current === null) {
      seen.current = signature;
      return;
    }
    if (seen.current === signature) return;
    seen.current = signature;
    void queryClient.refetchQueries({ queryKey: ['loan', loanId] });
    void queryClient.refetchQueries({ queryKey: ['auto-repay', loanId] });
  }, [signature, loanId, queryClient]);

  return attempts;
}
