process.env.NODE_ENV = 'test';
process.env.DB_NAME = 'lendsqrpay_test';
process.env.AUTO_REPAY_ENABLED = 'true';
process.env.LOG_LEVEL = 'error';

const COUNT = 20_000;
const FIRST_ID = 2_000_000;
const LAST_ID = FIRST_ID + COUNT - 1;
const DUE = '2026-06-10';
const OWED = 10_500;

const schedule = JSON.stringify([
  {
    number: 1,
    dueDate: DUE,
    principal: 10_000,
    interest: 500,
    amount: OWED,
    amountPaid: 0,
    status: 'pending',
    paidAt: null,
    lateFee: 0,
    lateFeePaid: 0,
    interestPaid: 0,
    principalPaid: 0,
  },
]);

async function main(): Promise<void> {
  if (process.env.DB_NAME !== 'lendsqrpay_test') {
    throw new Error('Refusing to measure against anything other than lendsqrpay_test');
  }

  const { mkdir, writeFile } = await import('node:fs/promises');
  const path = await import('node:path');
  const { db } = await import('../src/db/knex');
  const { clock } = await import('../src/lib/clock');
  const { runAutoRepay } = await import('../src/modules/auto-repay/auto-repay.service');

  const paused = await db('loans').where('auto_repay_enabled', 1).whereNotBetween('id', [FIRST_ID, LAST_ID]).pluck('id');

  try {
    await clearBench(db);
    if (paused.length > 0) {
      await db('loans').whereIn('id', paused).update({ auto_repay_enabled: 0 });
    }
    await seed(db);

    clock.freeze(new Date('2026-06-10T07:00:00.000Z'));
    const started = Date.now();
    const run = await runAutoRepay();
    const elapsedMs = Date.now() - started;

    const attempts = Number(
      (await db('auto_repay_attempts').whereBetween('loan_id', [FIRST_ID, LAST_ID]).where({ result: 'collected' }).count({ total: '*' }).first())
        ?.total ?? 0,
    );
    const minutes = (elapsedMs / 60_000).toFixed(2);
    const within = elapsedMs <= 15 * 60_000;
    const text = [
      'Auto-repay 08:00 Lagos sweep',
      `Database: lendsqrpay_test`,
      `Due instalments: ${COUNT}`,
      `Loans the sweep ran: ${run.loans}`,
      `Attempts collected: ${attempts}`,
      `Elapsed: ${elapsedMs} ms (${minutes} minutes)`,
      `Within 15 minutes: ${within ? 'yes' : 'no'}`,
      `Measured at: ${new Date().toISOString()}`,
    ].join('\n');

    const out = path.join(__dirname, '..', 'benchmarks', 'auto-repay-20000.txt');
    await mkdir(path.dirname(out), { recursive: true });
    await writeFile(out, `${text}\n`);
    console.log(text);
    if (!within || attempts !== COUNT) process.exitCode = 1;
  } finally {
    clock.unfreeze();
    await clearBench(db);
    if (paused.length > 0) {
      await db('loans').whereIn('id', paused).update({ auto_repay_enabled: 1 });
    }
    await db.destroy();
  }
}

async function seed(db: import('knex').Knex): Promise<void> {
  const chunk = 500;
  for (let offset = 0; offset < COUNT; offset += chunk) {
    const users = [];
    const wallets = [];
    const credits = [];
    const loans = [];
    const size = Math.min(chunk, COUNT - offset);
    for (let i = 0; i < size; i += 1) {
      const id = FIRST_ID + offset + i;
      users.push({
        id,
        first_name: 'Bench',
        last_name: 'Borrower',
        email: `bench.${id}@example.ng`,
        phone: `8${String(id).padStart(10, '0')}`,
        password_hash: 'bench',
        status: 'active',
      });
      wallets.push({
        id,
        user_id: id,
        account_number: `92${String(id).padStart(8, '0')}`,
        balance: OWED,
        currency: 'NGN',
        status: 'active',
      });
      credits.push({
        wallet_id: id,
        direction: 'credit',
        amount: OWED,
        category: 'funding',
        reference: `BENCH-FUND-${id}`,
        narration: 'Benchmark funding',
      });
      loans.push({
        id,
        reference: `LN-BENCH-${id}`,
        user_id: id,
        wallet_id: id,
        principal: 10_000,
        interest_rate: 0.05,
        interest: 500,
        total_repayable: OWED,
        amount_paid: 0,
        tenure_months: 1,
        status: 'active',
        schedule,
        next_due_date: DUE,
        disbursed_at: new Date('2026-05-10T07:00:00.000Z'),
        auto_repay_enabled: 1,
      });
    }
    await db('users').insert(users);
    await db('wallets').insert(wallets);
    await db('ledger_entries').insert(credits);
    await db('loans').insert(loans);
  }
}

async function clearBench(db: import('knex').Knex): Promise<void> {
  const loanIds = db('loans').select('id').whereBetween('id', [FIRST_ID, LAST_ID]);
  const walletIds = db('wallets').select('id').whereBetween('id', [FIRST_ID, LAST_ID]);
  await db('auto_repay_attempts').whereIn('loan_id', loanIds).delete();
  await db('notifications').whereBetween('user_id', [FIRST_ID, LAST_ID]).delete();
  await db('repayments').whereIn('loan_id', loanIds).delete();
  await db('ledger_entries').whereIn('wallet_id', walletIds).delete();
  await db('loans').whereBetween('id', [FIRST_ID, LAST_ID]).delete();
  await db('wallets').whereBetween('id', [FIRST_ID, LAST_ID]).delete();
  await db('users').whereBetween('id', [FIRST_ID, LAST_ID]).delete();
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
