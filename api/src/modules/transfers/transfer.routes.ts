import { Router } from 'express';
import { db } from '../../db/knex';
import { AppError, ConflictError, ValidationError } from '../../lib/errors';
import { requireUser } from '../../middleware/authenticate';
import { rateLimit } from '../../middleware/rate-limit';
import { input, validate } from '../../middleware/validate';
import { beginIdempotency, hashRequest, isDuplicateKey, storeResponse } from '../idempotency/idempotency.repository';
import { createTransferSchema, idempotencyKeySchema } from './transfer.schemas';
import { createTransfer } from './transfer.service';

export const transferRouter = Router();

transferRouter.post(
  '/',
  rateLimit({ name: 'transfers', limit: 30, windowSeconds: 60, key: (req) => String(req.user?.id) }),
  validate('body', createTransferSchema),
  async (req, res) => {
    const user = requireUser(req);
    const parsedKey = idempotencyKeySchema.safeParse(req.header('idempotency-key'));
    if (!parsedKey.success) {
      throw new ValidationError([{ path: 'Idempotency-Key', message: 'A valid Idempotency-Key header is required' }]);
    }
    const key = parsedKey.data;
    const body = input(req, 'body', createTransferSchema);
    const requestHash = hashRequest(body);
    const decision = await beginIdempotency(user.id, key, requestHash);

    if (decision.action === 'replay') {
      res.setHeader('Idempotent-Replayed', 'true');
      res.status(decision.stored.status).json(decision.stored.body);
      return;
    }
    if (decision.action === 'reused') {
      throw new AppError(422, 'IDEMPOTENCY_KEY_REUSED', 'This Idempotency-Key was used with a different request');
    }
    if (decision.action === 'in_progress') {
      throw new ConflictError('IDEMPOTENCY_REQUEST_IN_PROGRESS', 'This transfer is already being processed');
    }

    try {
      const responseBody = await db.transaction(async (trx) => {
        const receipt = await createTransfer(user, body, trx);
        const payload = { data: receipt };
        await storeResponse(user.id, key, { requestHash, status: 201, body: payload }, trx);
        return payload;
      });
      res.status(201).json(responseBody);
    } catch (error) {
      if (isDuplicateKey(error)) {
        const decisionAfterRace = await beginIdempotency(user.id, key, requestHash);
        if (decisionAfterRace.action === 'replay') {
          res.setHeader('Idempotent-Replayed', 'true');
          res.status(decisionAfterRace.stored.status).json(decisionAfterRace.stored.body);
          return;
        }
      }
      if (error instanceof AppError && error.status < 500 && error.code !== 'IDEMPOTENCY_REQUEST_IN_PROGRESS') {
        await storeResponse(user.id, key, {
          requestHash,
          status: error.status,
          body: { error: { code: error.code, message: error.message, details: error.details, requestId: req.id } },
        });
      }
      throw error;
    }
  },
);
