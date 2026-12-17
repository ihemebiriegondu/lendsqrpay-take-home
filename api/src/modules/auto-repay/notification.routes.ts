import { Router } from 'express';
import { authenticate, requireUser } from '../../middleware/authenticate';
import { listNotifications } from './auto-repay.service';

export const notificationRouter = Router();

notificationRouter.use(authenticate);

notificationRouter.get('/', async (req, res) => {
  res.json({ data: await listNotifications(requireUser(req)) });
});
