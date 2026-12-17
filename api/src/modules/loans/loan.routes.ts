import { Router } from 'express';
import { authenticate, requireUser } from '../../middleware/authenticate';
import { rateLimit } from '../../middleware/rate-limit';
import { input, validate } from '../../middleware/validate';
import { isAutoRepayEnabled } from '../../config';
import { NotFoundError } from '../../lib/errors';
import {
  autoRepayView,
  listAttempts,
  setAutoRepay,
} from '../auto-repay/auto-repay.service';
import { repayLoan } from '../repayments/repayment.service';
import { applyForLoanSchema, autoRepaySchema, loanIdParamsSchema, repaymentSchema } from './loan.schemas';
import * as loanService from './loan.service';

export const loanRouter = Router();

loanRouter.use(authenticate);

loanRouter.get('/', async (req, res) => {
  res.json({ data: await loanService.listLoans(requireUser(req)) });
});

loanRouter.post(
  '/',
  rateLimit({ name: 'loan-apply', limit: 5, windowSeconds: 60, key: (req) => String(req.user?.id) }),
  validate('body', applyForLoanSchema),
  async (req, res) => {
    const loan = await loanService.applyForLoan(requireUser(req), input(req, 'body', applyForLoanSchema));
    res.status(201).json({ data: loan });
  },
);

loanRouter.get('/:id', validate('params', loanIdParamsSchema), async (req, res) => {
  const { id } = input(req, 'params', loanIdParamsSchema);
  res.json({ data: await loanService.getLoan(requireUser(req), id) });
});

loanRouter.get('/:id/auto-repay', validate('params', loanIdParamsSchema), async (req, res) => {
  if (!isAutoRepayEnabled()) throw new NotFoundError('Auto-repay');
  const { id } = input(req, 'params', loanIdParamsSchema);
  res.json({ data: await autoRepayView(requireUser(req), id) });
});

loanRouter.put(
  '/:id/auto-repay',
  validate('params', loanIdParamsSchema),
  validate('body', autoRepaySchema),
  async (req, res) => {
    if (!isAutoRepayEnabled()) throw new NotFoundError('Auto-repay');
    const { id } = input(req, 'params', loanIdParamsSchema);
    const { enabled } = input(req, 'body', autoRepaySchema);
    res.json({ data: await setAutoRepay(requireUser(req), id, enabled) });
  },
);

loanRouter.get('/:id/auto-repay/attempts', validate('params', loanIdParamsSchema), async (req, res) => {
  if (!isAutoRepayEnabled()) throw new NotFoundError('Auto-repay');
  const { id } = input(req, 'params', loanIdParamsSchema);
  res.json({ data: await listAttempts(requireUser(req), id) });
});

loanRouter.post(
  '/:id/repayments',
  validate('params', loanIdParamsSchema),
  validate('body', repaymentSchema),
  async (req, res) => {
    const { id } = input(req, 'params', loanIdParamsSchema);
    const result = await repayLoan(requireUser(req), id, input(req, 'body', repaymentSchema));
    res.status(201).json({ data: result });
  },
);
