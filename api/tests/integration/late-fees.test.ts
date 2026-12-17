import request from 'supertest';
import { vi } from 'vitest';
import { createApp } from '../../src/app';
import { db } from '../../src/db/knex';
import { accrueLateFees } from '../../src/jobs/accrue-late-fees';
import { clock } from '../../src/lib/clock';
import { parseSchedule } from '../../src/modules/loans/loan.presenter';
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

async function overdueLoan() {
  const borrower = await createUserWithWallet(0);
  const created = await request(app)
    .post('/loans')
    .set('Authorization', `Bearer ${borrower.token}`)
    .send({ principal: 10_000, tenureMonths: 1 });
  expect(created.status).toBe(201);

  const loanId = created.body.data.id as number;
  const stored = await db('loans').where({ id: loanId }).first();
  const schedule = parseSchedule(stored.schedule);
  schedule[0] = { ...schedule[0], dueDate: '2026-06-01' };
  await db('loans').where({ id: loanId }).update({
    schedule: JSON.stringify(schedule),
    next_due_date: '2026-06-01',
  });

  return { borrower, loanId };
}

describe('late fees', () => {
  beforeEach(resetDatabase);
  afterEach(() => clock.unfreeze());
  afterAll(closeConnections);

  it('charges each overdue Lagos day once when the job runs twice', async () => {
    const { borrower, loanId } = await overdueLoan();
    clock.freeze(new Date('2026-06-04T10:00:00.000Z'));

    const first = await accrueLateFees();
    const second = await accrueLateFees();

    expect(first).toEqual({ loans: 1, charged: 3 });
    expect(second).toEqual({ loans: 0, charged: 0 });

    const rows = await db('late_fee_accruals')
      .where({ loan_id: loanId })
      .select(db.raw("DATE_FORMAT(accrued_on, '%Y-%m-%d') as accrued_on"), 'fee_amount', 'unpaid_principal', 'daily_rate');
    expect(rows.map((row) => row.accrued_on).sort()).toEqual(['2026-06-02', '2026-06-03', '2026-06-04']);
    expect(rows.every((row) => Number(row.fee_amount) === 50)).toBe(true);
    expect(rows.every((row) => Number(row.unpaid_principal) === 10_000)).toBe(true);
    expect(rows.every((row) => Number(row.daily_rate) === 0.005)).toBe(true);

    const res = await request(app).get(`/loans/${loanId}`).set('Authorization', `Bearer ${borrower.token}`);
    expect(res.status).toBe(200);
    expect(res.body.data.outstanding).toBe(10_650);
    expect(res.body.data.schedule[0]).toMatchObject({
      lateFee: 150,
      lateFeePaid: 0,
      interestPaid: 0,
      principalPaid: 0,
    });
  });

  it('collects the fee before interest and principal', async () => {
    const { borrower, loanId } = await overdueLoan();
    clock.freeze(new Date('2026-06-04T10:00:00.000Z'));
    await accrueLateFees();

    const feeOnly = await request(app)
      .post(`/loans/${loanId}/repayments`)
      .set('Authorization', `Bearer ${borrower.token}`)
      .send({ amount: 50 });

    expect(feeOnly.status).toBe(201);
    expect(feeOnly.body.data.loan.amountPaid).toBe(0);
    expect(feeOnly.body.data.loan.outstanding).toBe(10_600);
    expect(feeOnly.body.data.loan.schedule[0]).toMatchObject({
      lateFee: 150,
      lateFeePaid: 50,
      interestPaid: 0,
      principalPaid: 0,
      amountPaid: 0,
    });
    expect(await walletBalance(borrower.user.walletId)).toBe(9_950);

    const next = await request(app)
      .post(`/loans/${loanId}/repayments`)
      .set('Authorization', `Bearer ${borrower.token}`)
      .send({ amount: 600 });

    expect(next.status).toBe(201);
    expect(next.body.data.loan.amountPaid).toBe(500);
    expect(next.body.data.loan.outstanding).toBe(10_000);
    expect(next.body.data.loan.schedule[0]).toMatchObject({
      lateFeePaid: 150,
      interestPaid: 500,
      principalPaid: 0,
      amountPaid: 500,
    });

    const split = await db('repayments').where({ loan_id: loanId }).orderBy('id', 'asc');
    expect(split.map((row) => ({ fee: Number(row.fee_paid), interest: Number(row.interest_paid), principal: Number(row.principal_paid) }))).toEqual([
      { fee: 50, interest: 0, principal: 0 },
      { fee: 100, interest: 500, principal: 0 },
    ]);
  });

  it('shows a repayment made without the fee columns as interest, and keeps the fee', async () => {
    const { borrower, loanId } = await overdueLoan();
    clock.freeze(new Date('2026-06-04T10:00:00.000Z'));
    await accrueLateFees();

    const stored = await db('loans').where({ id: loanId }).first();
    const schedule = parseSchedule(stored.schedule);
    schedule[0] = { ...schedule[0], amountPaid: 200, status: 'partially_paid' };
    await db('loans').where({ id: loanId }).update({ schedule: JSON.stringify(schedule), amount_paid: 200 });
    await db('repayments').insert({
      reference: 'RPY-OLD-API',
      loan_id: loanId,
      wallet_id: borrower.user.walletId,
      amount: 200,
      source: 'manual',
    });

    const saved = await db('repayments').where({ reference: 'RPY-OLD-API' }).first();
    expect(Number(saved.fee_paid)).toBe(0);
    expect(Number(saved.interest_paid)).toBe(0);
    expect(Number(saved.principal_paid)).toBe(0);

    const res = await request(app).get(`/loans/${loanId}`).set('Authorization', `Bearer ${borrower.token}`);
    expect(res.status).toBe(200);
    expect(res.body.data.outstanding).toBe(10_450);
    expect(res.body.data.schedule[0]).toMatchObject({
      lateFee: 150,
      lateFeePaid: 0,
      interestPaid: 200,
      principalPaid: 0,
      amountPaid: 200,
    });
  });
});
