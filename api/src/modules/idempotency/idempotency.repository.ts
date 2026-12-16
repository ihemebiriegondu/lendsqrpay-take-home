import { createHash } from 'node:crypto';
import { db, type Executor } from '../../db/knex';
import { clock } from '../../lib/clock';

const REPLAY_WINDOW_MS = 24 * 60 * 60 * 1000;
const CLAIM_LEASE_MS = 2 * 60 * 1000;

export interface StoredResponse {
  requestHash: string;
  status: number;
  body: unknown;
  createdAt: Date;
}

export type IdempotencyDecision =
  | { action: 'proceed' }
  | { action: 'replay'; stored: StoredResponse }
  | { action: 'in_progress' }
  | { action: 'reused' };

export function hashRequest(payload: unknown): string {
  return createHash('sha256').update(JSON.stringify(payload)).digest('hex');
}

export async function findStoredResponse(userId: number, key: string, conn: Executor = db) {
  const row = await conn('idempotency_keys')
    .where({ user_id: userId, idempotency_key: key })
    .orderBy('id', 'desc')
    .first<
      | { request_hash: string; response_status: number; response_body: unknown; created_at: Date | string }
      | undefined
    >('request_hash', 'response_status', 'response_body', 'created_at');
  if (!row) {
    return undefined;
  }
  return {
    requestHash: row.request_hash,
    status: row.response_status,
    body: typeof row.response_body === 'string' ? JSON.parse(row.response_body) : row.response_body,
    createdAt: new Date(row.created_at),
  } satisfies StoredResponse;
}

export async function storeResponse(
  userId: number,
  key: string,
  response: Omit<StoredResponse, 'createdAt'>,
  conn: Executor = db,
): Promise<void> {
  await conn('idempotency_keys').insert({
    user_id: userId,
    idempotency_key: key,
    request_hash: response.requestHash,
    response_status: response.status,
    response_body: JSON.stringify(response.body),
    created_at: clock.now(),
  });
}

export async function beginIdempotency(userId: number, key: string, requestHash: string): Promise<IdempotencyDecision> {
  const stored = await findStoredResponse(userId, key);
  if (stored && isFresh(stored.createdAt, REPLAY_WINDOW_MS)) {
    return stored.requestHash === requestHash ? { action: 'replay', stored } : { action: 'reused' };
  }

  if (stored) {
    await db('idempotency_keys').where({ user_id: userId, idempotency_key: key }).delete();
    await db('idempotency_claims').where({ user_id: userId, idempotency_key: key }).delete();
  }

  try {
    await db('idempotency_claims').insert({
      user_id: userId,
      idempotency_key: key,
      request_hash: requestHash,
      claimed_at: clock.now(),
    });
    return { action: 'proceed' };
  } catch (error) {
    if (!isDuplicateKey(error)) {
      throw error;
    }
  }

  const claim = await db('idempotency_claims')
    .where({ user_id: userId, idempotency_key: key })
    .first<{ request_hash: string; claimed_at: Date | string }>();
  const again = await findStoredResponse(userId, key);
  if (again && isFresh(again.createdAt, REPLAY_WINDOW_MS)) {
    return again.requestHash === requestHash ? { action: 'replay', stored: again } : { action: 'reused' };
  }
  if (!claim || claim.request_hash !== requestHash) {
    return { action: 'reused' };
  }
  if (isFresh(new Date(claim.claimed_at), CLAIM_LEASE_MS)) {
    return { action: 'in_progress' };
  }

  const taken = await db('idempotency_claims')
    .where({ user_id: userId, idempotency_key: key, claimed_at: claim.claimed_at })
    .update({ claimed_at: clock.now(), request_hash: requestHash });
  return taken === 1 ? { action: 'proceed' } : { action: 'in_progress' };
}

function isFresh(value: Date, windowMs: number): boolean {
  return clock.now().getTime() - value.getTime() < windowMs;
}

export function isDuplicateKey(error: unknown): boolean {
  if (typeof error !== 'object' || error === null) {
    return false;
  }
  const candidate = error as { code?: string; errno?: number; cause?: unknown };
  return candidate.code === 'ER_DUP_ENTRY' || candidate.errno === 1062 || isDuplicateKey(candidate.cause);
}
