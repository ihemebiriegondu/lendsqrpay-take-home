import request from 'supertest';
import { createApp } from '../../src/app';
import { db } from '../../src/db/knex';
import { closeConnections, createUserWithWallet, resetDatabase, walletBalance } from '../helpers/factories';

const app = createApp();

describe('POST /wallet/transfers', () => {
  beforeEach(resetDatabase);
  afterAll(closeConnections);

  it('moves money between wallets and charges a fee', async () => {
    const sender = await createUserWithWallet(20_000);
    const receiver = await createUserWithWallet(0);

    const res = await request(app)
      .post('/wallet/transfers')
      .set('Authorization', `Bearer ${sender.token}`)
      .set('Idempotency-Key', 'transfer-test-0001')
      .send({ accountNumber: receiver.accountNumber, amount: 5_000, narration: 'Rent' });

    expect(res.status).toBe(201);
    expect(res.body.data.fee).toBe(25);
    expect(await walletBalance(sender.user.walletId)).toBe(14_975);
    expect(await walletBalance(receiver.user.walletId)).toBe(5_000);

    const entries = await db('ledger_entries').where({ reference: res.body.data.reference });
    expect(entries).toHaveLength(3);
  });

  it('replays the stored response when the same Idempotency-Key is retried', async () => {
    const sender = await createUserWithWallet(20_000);
    const receiver = await createUserWithWallet(0);
    const send = () =>
      request(app)
        .post('/wallet/transfers')
        .set('Authorization', `Bearer ${sender.token}`)
        .set('Idempotency-Key', 'transfer-test-0002')
        .send({ accountNumber: receiver.accountNumber, amount: 1_000 });

    const first = await send();
    const second = await send();

    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(second.body.data.reference).toBe(first.body.data.reference);
    expect(await walletBalance(sender.user.walletId)).toBe(18_990);
  });

  it('rejects transfers above the available balance', async () => {
    const sender = await createUserWithWallet(1_000);
    const receiver = await createUserWithWallet(0);

    const res = await request(app)
      .post('/wallet/transfers')
      .set('Authorization', `Bearer ${sender.token}`)
      .set('Idempotency-Key', 'transfer-test-0003')
      .send({ accountNumber: receiver.accountNumber, amount: 1_000 });

    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('INSUFFICIENT_FUNDS');
    expect(await walletBalance(sender.user.walletId)).toBe(1_000);
  });

  it('requires an Idempotency-Key header', async () => {
    const sender = await createUserWithWallet(5_000);
    const receiver = await createUserWithWallet(0);

    const res = await request(app)
      .post('/wallet/transfers')
      .set('Authorization', `Bearer ${sender.token}`)
      .send({ accountNumber: receiver.accountNumber, amount: 1_000 });

    expect(res.status).toBe(422);
  });

  it('debits once when two requests use the same Idempotency-Key together', async () => {
    const sender = await createUserWithWallet(20_000);
    const receiver = await createUserWithWallet(0);
    const hold = await db.transaction();
    let released = false;
    const release = async () => {
      if (released) {
        return;
      }
      released = true;
      await hold.rollback();
    };

    try {
      await hold('wallets').where({ id: sender.user.walletId }).forUpdate().first();
      const send = () =>
        request(app)
          .post('/wallet/transfers')
          .set('Authorization', `Bearer ${sender.token}`)
          .set('Idempotency-Key', 'transfer-test-lp102')
          .send({ accountNumber: receiver.accountNumber, amount: 1_000 });

      const pending = Promise.all([send(), send()]);
      await new Promise((resolve) => setTimeout(resolve, 500));
      await hold.commit();
      released = true;

      const responses = await pending;
      const statuses = responses.map((res) => res.status).sort((a, b) => a - b);
      expect(statuses).toEqual([201, 409]);
      expect(await walletBalance(sender.user.walletId)).toBe(18_990);
      expect(await walletBalance(receiver.user.walletId)).toBe(1_000);

      const saved = responses.find((res) => res.status === 201);
      const replay = await send();
      expect(replay.status).toBe(201);
      expect(replay.headers['idempotent-replayed']).toBe('true');
      expect(replay.body.data.reference).toBe(saved?.body.data.reference);
      expect(await walletBalance(sender.user.walletId)).toBe(18_990);
    } finally {
      await release();
    }
  });

  it('does not leave the recipient credited when the ledger write fails', async () => {
    const sender = await createUserWithWallet(20_000);
    const receiver = await createUserWithWallet(0);

    const res = await request(app)
      .post('/wallet/transfers')
      .set('Authorization', `Bearer ${sender.token}`)
      .set('Idempotency-Key', 'transfer-test-lp101')
      .send({
        accountNumber: receiver.accountNumber,
        amount: 1_000,
        narration: 'n'.repeat(150),
      });

    expect(res.status).toBe(500);
    expect(await walletBalance(sender.user.walletId)).toBe(20_000);
    expect(await walletBalance(receiver.user.walletId)).toBe(0);
    expect(await db('ledger_entries')).toHaveLength(0);
  });
});
