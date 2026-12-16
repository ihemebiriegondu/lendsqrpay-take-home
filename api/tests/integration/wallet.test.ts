import request from 'supertest';
import { createApp } from '../../src/app';
import { db } from '../../src/db/knex';
import { closeConnections, createUserWithWallet, resetDatabase } from '../helpers/factories';

const app = createApp();

describe('wallet endpoints', () => {
  beforeEach(resetDatabase);
  afterAll(closeConnections);

  it('returns the wallet summary for the signed-in user', async () => {
    const owner = await createUserWithWallet(7_500);
    const res = await request(app).get('/wallet').set('Authorization', `Bearer ${owner.token}`);

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ accountNumber: owner.accountNumber, balance: 7_500, currency: 'NGN' });
  });

  it('lists transactions newest first with pagination', async () => {
    const owner = await createUserWithWallet(0);
    const other = await createUserWithWallet(0);
    await db('ledger_entries').insert(
      Array.from({ length: 25 }, (_, index) => ({
        wallet_id: owner.user.walletId,
        direction: 'credit',
        amount: 100 + index,
        category: index % 2 === 0 ? 'funding' : 'transfer_in',
        reference: `REF-${index}`,
        counterparty_wallet_id: index % 2 === 0 ? null : other.user.walletId,
        created_at: new Date(Date.UTC(2025, 0, 1 + index)),
      })),
    );

    const res = await request(app)
      .get('/wallet/transactions?page=1&limit=10')
      .set('Authorization', `Bearer ${owner.token}`);

    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(10);
    expect(res.body.data[0].reference).toBe('REF-24');
    expect(res.body.data[0].counterparty).toBeNull();
    expect(res.body.data[1].counterparty.accountNumber).toBe(other.accountNumber);
    expect(res.body.meta).toEqual({ page: 1, limit: 10, total: 25, pages: 3 });
  });

  it('rejects requests without a token', async () => {
    const res = await request(app).get('/wallet/transactions');
    expect(res.status).toBe(401);
  });

  it('does not return another customer when walletId points at their wallet', async () => {
    const owner = await createUserWithWallet(0);
    const stranger = await createUserWithWallet(0);
    await db('ledger_entries').insert([
      {
        wallet_id: owner.user.walletId,
        direction: 'credit',
        amount: 500,
        category: 'funding',
        reference: 'lp106-owner',
        narration: 'Owner salary',
      },
      {
        wallet_id: stranger.user.walletId,
        direction: 'credit',
        amount: 800,
        category: 'funding',
        reference: 'lp106-stranger',
        narration: 'Stranger salary',
      },
    ]);

    const res = await request(app)
      .get(`/wallet/transactions?walletId=${owner.user.walletId}&page=1&limit=10`)
      .set('Authorization', `Bearer ${stranger.token}`);

    expect(res.status).toBe(200);
    expect(res.body.data.map((row: { reference: string }) => row.reference)).toEqual(['lp106-stranger']);
    expect(res.body.meta).toEqual({ page: 1, limit: 10, total: 1, pages: 1 });
  });

  it('reads one wallet page from an index instead of scanning the ledger', async () => {
    const owner = await createUserWithWallet(0);
    const [plan] = await db.raw(
      'EXPLAIN SELECT id FROM ledger_entries WHERE wallet_id = ? ORDER BY created_at DESC, id DESC LIMIT 10',
      [owner.user.walletId],
    );

    expect(plan[0].type).not.toBe('ALL');
    expect(plan[0].key).toBe('idx_ledger_wallet_created');
  });

  it('loads the other party for a page in one query', async () => {
    const owner = await createUserWithWallet(0);
    const other = await createUserWithWallet(0);
    await db('ledger_entries').insert(
      Array.from({ length: 10 }, (_, index) => ({
        wallet_id: owner.user.walletId,
        direction: 'credit',
        amount: 100,
        category: 'transfer_in',
        reference: `LP105-${index}`,
        counterparty_wallet_id: other.user.walletId,
        narration: `Incoming ${index}`,
      })),
    );

    const sql: string[] = [];
    const capture = (query: { sql: string }) => sql.push(query.sql);
    db.on('query', capture);
    try {
      const res = await request(app)
        .get('/wallet/transactions?page=1&limit=10')
        .set('Authorization', `Bearer ${owner.token}`);
      expect(res.status).toBe(200);
      expect(res.body.data).toHaveLength(10);
      expect(res.body.data[0].counterparty.accountNumber).toBe(other.accountNumber);
      expect(res.body.meta).toEqual({ page: 1, limit: 10, total: 10, pages: 1 });
    } finally {
      db.removeListener('query', capture);
    }

    const ownerLookups = sql.filter((statement) => statement.includes('users'));
    expect(ownerLookups).toHaveLength(1);
  });
});
