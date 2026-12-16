import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { RequestOptions, IncomingMessage } from 'node:http';
import request from 'supertest';
import { createApp } from '../../src/app';
import { clock } from '../../src/lib/clock';
import { checkKarma } from '../../src/integrations/adjutor/karma.client';
import { closeConnections, createUserWithWallet, resetDatabase } from '../helpers/factories';

const HOUR_MS = 60 * 60 * 1000;
const app = createApp();

let mode: 'hang' | 'clear' | 'blacklisted' = 'clear';
let port = 0;
const originalRequest = http.request;

const server = http.createServer((_req, res) => {
  if (mode === 'hang') {
    return;
  }
  const blacklisted = mode === 'blacklisted';
  res.writeHead(200, { 'content-type': 'application/json' });
  res.end(
    JSON.stringify({
      status: 'success',
      message: 'Successful',
      data: blacklisted ? { karma_identity: 'x', reason: 'Loan default' } : null,
    }),
  );
});

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  port = (server.address() as AddressInfo).port;
  http.request = ((input: RequestOptions | string | URL, options?: RequestOptions, callback?: (res: IncomingMessage) => void) => {
    const opts = (typeof input === 'string' || input instanceof URL ? options : input) as RequestOptions | undefined;
    if (opts && (opts.hostname === 'adjutor.test' || opts.host?.startsWith('adjutor.test'))) {
      opts.hostname = '127.0.0.1';
      opts.port = port;
      opts.host = `127.0.0.1:${port}`;
    }
    return originalRequest(input as never, options as never, callback as never);
  }) as typeof http.request;
});

afterAll(async () => {
  http.request = originalRequest;
  server.closeAllConnections?.();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  await closeConnections();
});

beforeEach(() => {
  mode = 'clear';
  clock.unfreeze();
  return resetDatabase();
});

afterEach(() => {
  clock.unfreeze();
});

describe('karma', () => {
  it('answers a signup within 5 seconds when Karma does not respond', async () => {
    mode = 'hang';
    const started = Date.now();
    const pending = request(app).post('/auth/signup').send({
      firstName: 'Ada',
      lastName: 'Obi',
      email: 'lp109.hang@example.ng',
      phone: '08039876543',
      password: 'Password123!',
    });

    const result = await Promise.race([
      pending,
      new Promise<'hung'>((resolve) => setTimeout(() => resolve('hung'), 5_000)),
    ]);

    expect(result).not.toBe('hung');
    if (result !== 'hung') {
      expect(Date.now() - started).toBeLessThan(5_000);
      expect(result.status).not.toBe(201);
    }
    server.closeAllConnections?.();
  });

  it('does not lend on a Karma result older than one hour', async () => {
    mode = 'clear';
    const borrower = await createUserWithWallet(0);
    const first = await checkKarma(borrower.user.email);
    expect(first.blacklisted).toBe(false);

    clock.freeze(new Date(Date.parse(first.checkedAt) + HOUR_MS + 60_000));
    mode = 'blacklisted';

    const res = await request(app)
      .post('/loans')
      .set('Authorization', `Bearer ${borrower.token}`)
      .send({ principal: 5_000, tenureMonths: 1 });

    expect(res.status).toBe(403);
    expect(res.body.error.message).toBe('We are unable to offer you a loan at this time');
  });
});
