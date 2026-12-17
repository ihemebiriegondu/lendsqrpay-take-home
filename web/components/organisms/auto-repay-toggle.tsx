'use client';

import { useEffect, useState } from 'react';
import { Button } from '@/components/atoms/button';
import { Spinner } from '@/components/atoms/spinner';
import { useAutoRepay } from '@/hooks/use-auto-repay';
import { formatDateTime, formatNaira } from '@/lib/format';

export function AutoRepayToggle({ loanId }: { loanId: number }) {
  const { setting, update, unavailable } = useAutoRepay(loanId);
  const [confirming, setConfirming] = useState(false);

  useEffect(() => {
    if (!confirming) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !update.isPending) setConfirming(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [confirming, update.isPending]);

  if (setting.isPending) {
    return <div className="h-24 animate-pulse rounded-2xl border bg-muted/40" aria-hidden />;
  }
  if (unavailable || setting.isError || !setting.data) return null;

  const { enabled, nextAttempt } = setting.data;
  const turningOn = !enabled;
  const close = () => {
    if (!update.isPending) setConfirming(false);
  };
  const confirm = () => {
    update.mutate(turningOn, { onSuccess: () => setConfirming(false) });
  };

  return (
    <section className="grid gap-4 rounded-2xl border p-6">
      <div className="flex items-start justify-between gap-4">
        <div className="space-y-1">
          <h2 className="text-base font-semibold">Auto-repay</h2>
          <p className="text-sm text-muted-foreground">
            {enabled ? 'On. We collect from your wallet on the due date.' : 'Off. You repay this loan yourself.'}
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={enabled}
          aria-label="Auto-repay"
          disabled={update.isPending}
          onClick={() => setConfirming(true)}
          className={`relative h-7 w-12 shrink-0 rounded-full transition-colors ${enabled ? 'bg-brand' : 'bg-muted'}`}
        >
          <span className={`absolute top-0.5 size-6 rounded-full bg-white transition-transform ${enabled ? 'left-5' : 'left-0.5'}`} />
        </button>
      </div>
      {confirming ? (
        <div className="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4" onClick={close}>
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="auto-repay-confirm-title"
            className="grid w-full max-w-md gap-4 rounded-2xl border bg-background p-6 shadow-lg"
            onClick={(event) => event.stopPropagation()}
          >
            <h2 id="auto-repay-confirm-title" className="text-base font-semibold">
              {turningOn ? 'Turn on auto-repay' : 'Turn off auto-repay'}
            </h2>
            {turningOn && nextAttempt ? (
              <p className="text-sm text-muted-foreground">
                The next collection is {formatDateTime(nextAttempt.at)} for {formatNaira(nextAttempt.amount)}.
              </p>
            ) : turningOn ? (
              <p className="text-sm text-muted-foreground">There is nothing left to collect on this loan.</p>
            ) : (
              <p className="text-sm text-muted-foreground">
                An attempt that has already started will still finish. Later collections will not run.
              </p>
            )}
            {update.isError ? (
              <p role="alert" className="text-sm text-destructive">
                {update.error.message}
              </p>
            ) : null}
            <div className="flex justify-end gap-2">
              <Button type="button" size="sm" variant="outline" onClick={close} disabled={update.isPending}>
                Cancel
              </Button>
              <Button type="button" size="sm" onClick={confirm} disabled={update.isPending}>
                {update.isPending ? <Spinner /> : turningOn ? 'Turn on' : 'Turn off'}
              </Button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
