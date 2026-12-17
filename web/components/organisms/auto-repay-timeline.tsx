'use client';

import { ErrorState } from '@/components/molecules/error-state';
import { useAutoRepayAttempts } from '@/hooks/use-auto-repay';
import { formatDateTime, formatNaira } from '@/lib/format';
import type { AutoRepayAttempt, AutoRepaySetting } from '@/lib/types';

const RESULT_LABEL: Record<AutoRepayAttempt['result'], string> = {
  collected: 'Collected',
  partial: 'Partial',
  nothing_collected: 'Nothing collected',
  failed: 'Failed',
};

export function AutoRepayTimeline({ loanId, setting }: { loanId: number; setting?: AutoRepaySetting }) {
  const dueNow = Boolean(
    setting?.enabled && setting.nextAttempt && new Date(setting.nextAttempt.at).getTime() <= Date.now(),
  );
  const attempts = useAutoRepayAttempts(loanId, Boolean(setting), dueNow);
  if (!setting) return null;

  return (
    <section className="grid gap-3 rounded-2xl border p-6" aria-live="polite">
      <h2 className="text-base font-semibold">Auto-repay attempts</h2>
      {attempts.isPending ? (
        <p className="text-sm text-muted-foreground">Loading attempts</p>
      ) : attempts.isError ? (
        <ErrorState message="We could not load auto-repay attempts." onRetry={() => attempts.refetch()} />
      ) : attempts.data.length === 0 ? (
        <p className="text-sm text-muted-foreground">No attempts yet.</p>
      ) : (
        <ol className="grid gap-3">
          {attempts.data.map((attempt) => (
            <li key={attempt.id} className="grid gap-1 border-b pb-3 last:border-b-0 last:pb-0">
              <div className="flex items-baseline justify-between gap-3">
                <p className="text-sm font-medium">{RESULT_LABEL[attempt.result]}</p>
                <p className="text-sm text-muted-foreground">{formatDateTime(attempt.scheduledAt)}</p>
              </div>
              <p className="text-sm text-muted-foreground">
                Tried {formatNaira(attempt.amountAttempted)}, collected {formatNaira(attempt.amountCollected)}
              </p>
              {attempt.reason ? <p className="text-sm">{attempt.reason}</p> : null}
            </li>
          ))}
        </ol>
      )}
      {dueNow && !attempts.isPending ? (
        <p className="text-sm text-muted-foreground">The next collection is already due.</p>
      ) : null}
    </section>
  );
}
