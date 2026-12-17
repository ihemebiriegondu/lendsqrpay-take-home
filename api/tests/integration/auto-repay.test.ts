import request from 'supertest';
import { vi } from 'vitest';
import { createApp } from '../../src/app';
import { db } from '../../src/db/knex';
import { accrueLateFees } from '../../src/jobs/accrue-late-fees';
import { clock } from '../../src/lib/clock';
import { autoRepayControls, runAutoRepay } from '../../src/modules/auto-repay/auto-repay.service';
import { parseSchedule } from '../../src/modules/loans/loan.presenter';
import { insertLedgerEntries } from '../../src/modules/wallets/ledger.repository';
import { creditWallet } from '../../src/modules/wallets/wallet.repository';
import { closeConnections, createUserWithWallet, resetDatabase, walletBalance } from '../helpers/factories';

vi.mock('../../src/integrations/adjutor/karma.client', () => ({
  checkKarma: vi.fn(async (identity: string) => ({
    identity,
    blacklisted: false,
    reason: null,
    checkedAt: new Date().toISOString(),
  })),
}));

const app = createApp();

async function borrow(balance: number, dueDate: string) {
  const borrower = await createUserWithWallet(balance);
  const created = await request(app)
    .post('/loans')
    .set('Authorization', `Bearer ${borrower.token}`)
    .send({ principal: 10_000, tenureMonths: 1 });
  expect(created.status).toBe(201);
  const loanId = created.body.data.id as number;
  const stored = await db('loans').where({ id: loanId }).first();
  const schedule = parseSchedule(stored.schedule);
  schedule[0] = { ...schedule[0], dueDate };
  await db('loans').where({ id: loanId }).update({
    schedule: JSON.stringify(schedule),
    next_due_date: dueDate,
    auto_repay_enabled: 1,
  });
  return { borrower, loanId };
}

describe('auto-repay', () => {
  beforeEach(() => {
    process.env.AUTO_REPAY_ENABLED = 'true';
    autoRepayControls.afterDebit = null;
    return resetDatabase();
  });

  afterEach(() => {
    autoRepayControls.afterDebit = null;
    clock.unfreeze();
  });

  afterAll(closeConnections);

  it('collects the instalment due at 08:00 Lagos and not one minute earlier', async () => {
    const { borrower, loanId } = await borrow(500, '2026-06-10');
    clock.freeze(new Date('2026-06-10T06:59:00.000Z'));
    expect(await runAutoRepay()).toEqual({ loans: 0 });

    clock.freeze(new Date('2026-06-10T07:00:00.000Z'));
    expect(await runAutoRepay()).toEqual({ loans: 1 });
    expect(await runAutoRepay()).toEqual({ loans: 0 });

    expect(await walletBalance(borrower.user.walletId)).toBe(0);
    const attempts = await request(app)
      .get(`/loans/${loanId}/auto-repay/attempts`)
      .set('Authorization', `Bearer ${borrower.token}`);
    expect(attempts.status).toBe(200);
    expect(attempts.body.data).toHaveLength(1);
    expect(attempts.body.data[0]).toMatchObject({
      amountAttempted: 10_500,
      amountCollected: 10_500,
      result: 'collected',
    });
    expect(attempts.body.data[0].scheduledAt).toBe('2026-06-10T07:00:00.000Z');

    const notes = await request(app).get('/notifications').set('Authorization', `Bearer ${borrower.token}`);
    expect(notes.status).toBe(200);
    expect(notes.body.data[0].title).toBe('Auto-repay');
    expect(notes.body.data[0].loanId).toBe(loanId);
  });

  it('takes a partial amount at 08:00 and the rest at 14:00', async () => {
    const { borrower, loanId } = await borrow(0, '2026-06-10');
    clock.freeze(new Date('2026-06-10T07:00:00.000Z'));
    await runAutoRepay();

    clock.freeze(new Date('2026-06-10T13:00:00.000Z'));
    await creditWallet(borrower.user.walletId, 500);
    await insertLedgerEntries([
      {
        wallet_id: borrower.user.walletId,
        direction: 'credit',
        amount: 500,
        category: 'funding',
        reference: 'FUND-1400',
        narration: 'Top up',
      },
    ]);
    await runAutoRepay();

    const attempts = await request(app)
      .get(`/loans/${loanId}/auto-repay/attempts`)
      .set('Authorization', `Bearer ${borrower.token}`);
    expect(attempts.body.data.map((row: { result: string; amountCollected: number }) => [row.result, row.amountCollected])).toEqual([
      ['collected', 500],
      ['partial', 10_000],
    ]);
    expect(await walletBalance(borrower.user.walletId)).toBe(0);
  });

  it('lets only one of two workers debit the same instalment', async () => {
    const { borrower } = await borrow(500, '2026-06-10');
    clock.freeze(new Date('2026-06-10T07:00:00.000Z'));

    await Promise.all([runAutoRepay(), runAutoRepay()]);

    expect(await walletBalance(borrower.user.walletId)).toBe(0);
    const debits = await db('ledger_entries').where({
      wallet_id: borrower.user.walletId,
      direction: 'debit',
      category: 'loan_repayment',
    });
    expect(debits).toHaveLength(1);
    expect(await db('auto_repay_attempts').where({ result: 'collected' })).toHaveLength(1);
  });

  it('does not debit twice when the worker crashes after the debit', async () => {
    const { borrower, loanId } = await borrow(500, '2026-06-10');
    clock.freeze(new Date('2026-06-10T07:00:00.000Z'));
    autoRepayControls.afterDebit = async () => {
      throw new Error('crash');
    };

    await runAutoRepay();
    expect(await walletBalance(borrower.user.walletId)).toBe(0);
    expect(await db('loans').where({ id: loanId }).first()).toMatchObject({ amount_paid: 0 });

    autoRepayControls.afterDebit = null;
    await runAutoRepay();

    const debits = await db('ledger_entries').where({
      wallet_id: borrower.user.walletId,
      direction: 'debit',
      category: 'loan_repayment',
    });
    expect(debits).toHaveLength(1);
    expect(Number((await db('loans').where({ id: loanId }).first()).amount_paid)).toBe(10_500);
    expect(await walletBalance(borrower.user.walletId)).toBe(0);
  });

  it('does not overpay when a manual repayment lands during an attempt', async () => {
    const { borrower, loanId } = await borrow(10_000, '2026-06-10');
    clock.freeze(new Date('2026-06-10T07:00:00.000Z'));
    autoRepayControls.afterDebit = async () => {
      const res = await request(app)
        .post(`/loans/${loanId}/repayments`)
        .set('Authorization', `Bearer ${borrower.token}`)
        .send({ amount: 4_000 });
      expect(res.status).toBe(201);
    };

    await runAutoRepay();

    expect(await walletBalance(borrower.user.walletId)).toBe(9_500);
    expect(Number((await db('loans').where({ id: loanId }).first()).amount_paid)).toBe(10_500);
    const debits = await db('ledger_entries').where({
      wallet_id: borrower.user.walletId,
      direction: 'debit',
      category: 'loan_repayment',
    });
    expect(debits).toHaveLength(2);
    expect(debits.reduce((sum, row) => sum + Number(row.amount), 0)).toBe(14_500);
    const credits = await db('ledger_entries').where({
      wallet_id: borrower.user.walletId,
      direction: 'credit',
      category: 'loan_repayment',
    });
    expect(credits).toHaveLength(1);
    expect(Number(credits[0].amount)).toBe(4_000);
  });

  it('keeps the same slot when the sweep crosses Lagos midnight', async () => {
    const { borrower, loanId } = await borrow(0, '2026-06-10');
    clock.freeze(new Date('2026-06-10T22:30:00.000Z'));
    autoRepayControls.afterDebit = async () => {
      clock.freeze(new Date('2026-06-10T23:30:00.000Z'));
    };

    await runAutoRepay();
    await runAutoRepay();

    const rows = await db('auto_repay_attempts').where({ loan_id: loanId });
    expect(rows).toHaveLength(1);
    expect(new Date(rows[0].scheduled_at).toISOString()).toBe('2026-06-10T19:00:00.000Z');
    expect(rows[0].result).toBe('partial');
    expect(await walletBalance(borrower.user.walletId)).toBe(0);
  });

  it('finishes an attempt that already started after auto-repay is turned off', async () => {
    const { borrower, loanId } = await borrow(0, '2026-06-10');
    clock.freeze(new Date('2026-06-10T07:00:00.000Z'));
    autoRepayControls.afterDebit = async () => {
      await db('loans').where({ id: loanId }).update({ auto_repay_enabled: 0 });
    };

    await runAutoRepay();
    clock.freeze(new Date('2026-06-10T13:00:00.000Z'));
    await creditWallet(borrower.user.walletId, 500);
    await runAutoRepay();

    expect(await db('auto_repay_attempts').where({ loan_id: loanId })).toHaveLength(1);
    expect(await walletBalance(borrower.user.walletId)).toBe(500);
  });

  it('includes a late fee that is already on the instalment', async () => {
    const { borrower, loanId } = await borrow(550, '2026-06-01');
    clock.freeze(new Date('2026-06-02T07:00:00.000Z'));
    await accrueLateFees();
    await runAutoRepay();

    const loan = await request(app).get(`/loans/${loanId}`).set('Authorization', `Bearer ${borrower.token}`);
    expect(loan.body.data.schedule[0]).toMatchObject({ lateFee: 50, lateFeePaid: 50, amountPaid: 10_500 });
    expect(await walletBalance(borrower.user.walletId)).toBe(0);
  });

  it('turns the setting on and off through the API', async () => {
    const { borrower, loanId } = await borrow(500, '2026-06-10');
    clock.freeze(new Date('2026-06-09T12:00:00.000Z'));

    const enabled = await request(app)
      .put(`/loans/${loanId}/auto-repay`)
      .set('Authorization', `Bearer ${borrower.token}`)
      .send({ enabled: true });
    expect(enabled.status).toBe(200);
    expect(enabled.body.data.enabled).toBe(true);
    expect(enabled.body.data.nextAttempt).toMatchObject({ at: '2026-06-10T07:00:00.000Z', amount: 10_500 });

    const disabled = await request(app)
      .put(`/loans/${loanId}/auto-repay`)
      .set('Authorization', `Bearer ${borrower.token}`)
      .send({ enabled: false });
    expect(disabled.body.data).toEqual({ enabled: false, nextAttempt: null });
  });

  it('stays off when the flag is not set', async () => {
    process.env.AUTO_REPAY_ENABLED = 'false';
    const { borrower, loanId } = await borrow(500, '2026-06-10');
    clock.freeze(new Date('2026-06-10T07:00:00.000Z'));

    const res = await request(app)
      .put(`/loans/${loanId}/auto-repay`)
      .set('Authorization', `Bearer ${borrower.token}`)
      .send({ enabled: true });
    expect(res.status).toBe(404);
    expect(await runAutoRepay()).toEqual({ loans: 0 });
    expect(await walletBalance(borrower.user.walletId)).toBe(10_500);
  });
});
