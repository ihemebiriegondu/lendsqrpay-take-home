import { db, type Executor } from '../../db/knex';
import { isAutoRepayEnabled } from '../../config';
import { clock } from '../../lib/clock';
import { lagosDateString } from '../../lib/dates';
import { BusinessRuleError, NotFoundError } from '../../lib/errors';
import { generateReference } from '../../lib/ids';
import { logger } from '../../lib/logger';
import { roundMoney } from '../../lib/money';
import type { AuthenticatedUser } from '../auth/auth.types';
import { accruedFeesForLoan } from '../loans/late-fee.repository';
import { stillOwed, withAccruedFees } from '../loans/late-fees';
import { parseSchedule } from '../loans/loan.presenter';
import type { Instalment, LoanRow } from '../loans/loan.types';
import { settleLoan } from '../repayments/repayment.service';
import { insertLedgerEntries } from '../wallets/ledger.repository';
import { lockWalletById, setWalletBalance } from '../wallets/wallet.repository';
import { notifyAttempt } from './notifier';
import { collectionSlots, nextOpenSlot, nextSlotAfter } from './slots';

const CLAIM_FRESH_MS = 60_000;

export const autoRepayControls: { afterDebit: null | (() => Promise<void>) } = { afterDebit: null };

interface AttemptRow {
  id: number;
  loan_id: number;
  user_id: number;
  instalment_number: number;
  scheduled_at: Date | string;
  status: 'pending' | 'debited' | 'settled';
  amount_attempted: number;
  amount_collected: number;
  result: 'collected' | 'partial' | 'nothing_collected' | 'failed' | null;
  reason: string | null;
  debit_reference: string | null;
  notified_at: Date | null;
  created_at: Date;
}

function money(value: unknown): number {
  return roundMoney(Number(value));
}

function atMillis(value: Date | string): number {
  return new Date(value).getTime();
}

function dueInstalment(schedule: Instalment[], now: Date): Instalment | null {
  const today = lagosDateString(now);
  return schedule.find((instalment) => stillOwed(instalment) > 0 && instalment.dueDate <= today) ?? null;
}

async function preparedSchedule(loan: LoanRow, trx: Executor = db) {
  const fees = await accruedFeesForLoan(loan.id, trx);
  return withAccruedFees(parseSchedule(loan.schedule), fees);
}

async function publish(attemptId: number): Promise<void> {
  const attempt = await db<AttemptRow>('auto_repay_attempts').where({ id: attemptId }).first();
  if (!attempt || attempt.status !== 'settled' || attempt.notified_at) return;

  const stamped = await db('auto_repay_attempts')
    .where({ id: attemptId, notified_at: null })
    .update({ notified_at: clock.now() });
  if (stamped === 0) return;

  const collected = money(attempt.amount_collected);
  const attempted = money(attempt.amount_attempted);
  try {
    await notifyAttempt({
      userId: attempt.user_id,
      loanId: attempt.loan_id,
      title: 'Auto-repay',
      body: `${attempt.result ?? 'failed'}: tried NGN ${attempted.toFixed(2)}, collected NGN ${collected.toFixed(2)}. ${attempt.reason ?? ''}`.trim(),
    });
  } catch (error) {
    logger.error({ err: error, attemptId }, 'auto-repay notice failed');
    await db('auto_repay_attempts').where({ id: attemptId }).update({ notified_at: null });
  }
}

async function settleAttempt(
  trx: Executor,
  attemptId: number,
  input: { collected: number; attempted: number; result: AttemptRow['result']; reason: string },
): Promise<void> {
  await trx('auto_repay_attempts').where({ id: attemptId }).update({
    status: 'settled',
    amount_attempted: input.attempted,
    amount_collected: input.collected,
    result: input.result,
    reason: input.reason,
  });
}

async function debitAttempt(attemptId: number, loanId: number): Promise<'debited' | 'settled' | 'busy'> {
  return db.transaction(async (trx) => {
    const loan = await trx<LoanRow>('loans').where({ id: loanId }).first();
    if (!loan) return 'busy';

    // Wallet first, then the loan, same order as a manual repayment.
    const wallet = await lockWalletById(loan.wallet_id, trx);
    const locked = await trx<LoanRow>('loans').where({ id: loanId }).forUpdate().first();
    const attempt = await trx<AttemptRow>('auto_repay_attempts').where({ id: attemptId }).forUpdate().first();
    if (!wallet || !locked || !attempt) return 'busy';
    if (attempt.status === 'debited') return 'debited';
    if (attempt.status !== 'pending') return 'busy';

    const schedule = await preparedSchedule(locked, trx);
    const target = schedule.find((instalment) => instalment.number === attempt.instalment_number);
    const owed = target ? stillOwed(target) : 0;
    const collectable = money(Math.min(Math.max(wallet.balance, 0), owed));

    if (collectable <= 0) {
      await settleAttempt(trx, attemptId, {
        collected: 0,
        attempted: owed,
        result: 'nothing_collected',
        reason: owed <= 0 ? 'The instalment was already repaid' : 'The wallet had nothing to collect',
      });
      return 'settled';
    }

    const reference = generateReference('RPY');
    await setWalletBalance(wallet.id, roundMoney(wallet.balance - collectable), trx);
    await insertLedgerEntries(
      [
        {
          wallet_id: wallet.id,
          direction: 'debit',
          amount: collectable,
          category: 'loan_repayment',
          reference,
          narration: `Auto-repay for loan ${locked.reference}`,
        },
      ],
      trx,
    );
    await trx('auto_repay_attempts').where({ id: attemptId }).update({
      status: 'debited',
      amount_attempted: owed,
      amount_collected: collectable,
      debit_reference: reference,
    });
    return 'debited';
  });
}

async function allocateAttempt(attemptId: number, loanId: number): Promise<void> {
  await db.transaction(async (trx) => {
    const loan = await trx<LoanRow>('loans').where({ id: loanId }).first();
    if (!loan) return;
    const wallet = await lockWalletById(loan.wallet_id, trx);
    const locked = await trx<LoanRow>('loans').where({ id: loanId }).forUpdate().first();
    const attempt = await trx<AttemptRow>('auto_repay_attempts').where({ id: attemptId }).forUpdate().first();
    if (!wallet || !locked || !attempt || attempt.status !== 'debited') return;

    const schedule = await preparedSchedule(locked, trx);
    const target = schedule.find((instalment) => instalment.number === attempt.instalment_number);
    const owed = target ? stillOwed(target) : 0;
    const debited = money(attempt.amount_collected);
    const attempted = money(attempt.amount_attempted);
    const apply = money(Math.min(debited, Math.max(owed, 0)));
    const refund = money(debited - apply);

    if (refund > 0) {
      await setWalletBalance(wallet.id, roundMoney(wallet.balance + refund), trx);
      await insertLedgerEntries(
        [
          {
            wallet_id: wallet.id,
            direction: 'credit',
            amount: refund,
            category: 'loan_repayment',
            reference: generateReference('RPY'),
            narration: `Auto-repay returned unused amount for loan ${locked.reference}`,
          },
        ],
        trx,
      );
    }

    if (apply > 0) {
      const refreshed = await trx<LoanRow>('loans').where({ id: loanId }).forUpdate().first();
      await settleLoan(trx, refreshed ?? locked, { ...wallet, balance: roundMoney(wallet.balance + refund) }, apply, 'auto_repay', {
        skipDebit: true,
        reference: attempt.debit_reference ?? generateReference('RPY'),
      });
    }

    const collected = apply;
    const result = collected <= 0 ? 'nothing_collected' : collected < attempted ? 'partial' : 'collected';
    const reason =
      collected <= 0
        ? 'The instalment was repaid before this collection finished'
        : collected < attempted
          ? 'Collected part of the instalment'
          : 'The instalment was collected';
    await settleAttempt(trx, attemptId, { collected, attempted, result, reason });
  });
}

async function runSlot(loan: LoanRow, instalmentNumber: number, slot: Date): Promise<void> {
  let attemptId: number;
  try {
    const [id] = await db('auto_repay_attempts').insert({
      loan_id: loan.id,
      user_id: loan.user_id,
      instalment_number: instalmentNumber,
      scheduled_at: slot,
      status: 'pending',
    });
    attemptId = Number(id);
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code !== 'ER_DUP_ENTRY') throw error;
    const rows = await db<AttemptRow>('auto_repay_attempts').where({
      loan_id: loan.id,
      instalment_number: instalmentNumber,
    });
    const existing = rows.find((row) => Math.abs(atMillis(row.scheduled_at) - slot.getTime()) < 1500);
    if (!existing) return;
    attemptId = existing.id;
    if (existing.status === 'settled') return;
    if (existing.status === 'pending' && clock.now().getTime() - new Date(existing.created_at).getTime() < CLAIM_FRESH_MS) {
      return;
    }
  }

  const step = await debitAttempt(attemptId, loan.id);
  if (step === 'busy') return;
  if (step === 'settled') {
    await publish(attemptId);
    return;
  }

  // The debit is already committed. A crash here is resumed on the next sweep,
  // which allocates this row and does not debit the wallet again.
  if (autoRepayControls.afterDebit) await autoRepayControls.afterDebit();
  await allocateAttempt(attemptId, loan.id);
  await publish(attemptId);
}

export async function processLoan(loanId: number): Promise<boolean> {
  const loan = await db<LoanRow>('loans').where({ id: loanId }).first();
  if (!loan || !loan.auto_repay_enabled || loan.status === 'closed') return false;

  const now = clock.now();
  const schedule = await preparedSchedule(loan);
  const target = dueInstalment(schedule, now);
  if (!target) return false;

  const attempts = await db<AttemptRow>('auto_repay_attempts').where({
    loan_id: loan.id,
    instalment_number: target.number,
  });
  const settledAt = new Set(
    attempts.filter((attempt) => attempt.status === 'settled').map((attempt) => atMillis(attempt.scheduled_at)),
  );
  const due = collectionSlots(target.dueDate, now);
  const slot = due[due.length - 1];
  // An earlier slot that was skipped is not collected later. The latest slot
  // that has come due is the one collection for this sweep.
  if (!slot || settledAt.has(slot.getTime())) return false;

  await runSlot(loan, target.number, slot);
  return true;
}

async function mapPool<T>(items: T[], limit: number, task: (item: T) => Promise<void>): Promise<void> {
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = cursor;
      cursor += 1;
      if (index >= items.length) return;
      await task(items[index] as T);
    }
  });
  await Promise.all(workers);
}

export async function runAutoRepay(): Promise<{ loans: number }> {
  if (!isAutoRepayEnabled()) return { loans: 0 };

  const today = lagosDateString();
  let lastId = 0;
  let loans = 0;

  for (;;) {
    const batch = await db<LoanRow>('loans')
      .where('auto_repay_enabled', 1)
      .whereIn('status', ['active', 'overdue'])
      .whereNotNull('next_due_date')
      .where('next_due_date', '<=', today)
      .where('id', '>', lastId)
      .orderBy('id', 'asc')
      .limit(100)
      .select('id');
    if (batch.length === 0) break;

    await mapPool(batch, 8, async (loan) => {
      try {
        const ran = await processLoan(Number(loan.id));
        if (ran) loans += 1;
      } catch (error) {
        logger.error({ err: error, loanId: loan.id }, 'auto-repay loan failed');
      }
    });
    lastId = Number(batch[batch.length - 1]?.id);
  }

  return { loans };
}

async function ownedLoan(user: AuthenticatedUser, loanId: number): Promise<LoanRow> {
  const loan = await db<LoanRow>('loans').where({ id: loanId, user_id: user.id }).first();
  if (!loan) throw new NotFoundError('Loan');
  return loan;
}

export async function autoRepayView(user: AuthenticatedUser, loanId: number) {
  const loan = await ownedLoan(user, loanId);
  const now = clock.now();
  const schedule = await preparedSchedule(loan);
  const open = schedule.find((instalment) => stillOwed(instalment) > 0) ?? null;
  if (!open) return { enabled: Boolean(loan.auto_repay_enabled), nextAttempt: null };

  const attempts = await db<AttemptRow>('auto_repay_attempts').where({
    loan_id: loan.id,
    instalment_number: open.number,
  });
  const settledAt = new Set(
    attempts.filter((attempt) => attempt.status === 'settled').map((attempt) => atMillis(attempt.scheduled_at)),
  );
  const at = open.dueDate > lagosDateString(now) ? nextSlotAfter(open.dueDate, new Date(now.getTime() - 1)) : nextOpenSlot(open.dueDate, now, settledAt);

  return {
    enabled: Boolean(loan.auto_repay_enabled),
    nextAttempt: { at: at.toISOString(), amount: stillOwed(open) },
  };
}

export async function setAutoRepay(user: AuthenticatedUser, loanId: number, enabled: boolean) {
  const loan = await ownedLoan(user, loanId);
  if (loan.status === 'closed') {
    throw new BusinessRuleError('LOAN_CLOSED', 'This loan is already fully repaid');
  }
  await db('loans').where({ id: loan.id }).update({ auto_repay_enabled: enabled });
  const view = await autoRepayView(user, loanId);
  return { enabled, nextAttempt: enabled ? view.nextAttempt : null };
}

export async function listAttempts(user: AuthenticatedUser, loanId: number) {
  await ownedLoan(user, loanId);
  const rows = await db<AttemptRow>('auto_repay_attempts')
    .where({ loan_id: loanId })
    .whereNotNull('result')
    .orderBy('scheduled_at', 'desc')
    .orderBy('id', 'desc');

  return rows.map((row) => ({
    id: row.id,
    scheduledAt: new Date(row.scheduled_at).toISOString(),
    amountAttempted: money(row.amount_attempted),
    amountCollected: money(row.amount_collected),
    result: row.result,
    reason: row.reason,
  }));
}

export async function listNotifications(user: AuthenticatedUser) {
  const rows = await db('notifications').where({ user_id: user.id }).orderBy('created_at', 'desc').orderBy('id', 'desc').limit(50);
  return rows.map((row) => ({
    id: row.id,
    loanId: row.loan_id,
    title: row.title,
    body: row.body,
    createdAt: new Date(row.created_at).toISOString(),
  }));
}
