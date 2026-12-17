import { db } from '../../db/knex';
import { logger } from '../../lib/logger';

export interface AttemptNotice {
  userId: number;
  loanId: number;
  title: string;
  body: string;
}

export interface AttemptNotifier {
  notify(notice: AttemptNotice): Promise<void>;
}

const inApp: AttemptNotifier = {
  async notify(notice) {
    await db('notifications').insert({
      user_id: notice.userId,
      loan_id: notice.loanId,
      title: notice.title,
      body: notice.body,
    });
  },
};

function stub(channel: 'email' | 'sms'): AttemptNotifier {
  return {
    async notify(notice) {
      logger.info({ channel, userId: notice.userId, loanId: notice.loanId }, 'auto-repay notice stub');
    },
  };
}

export async function notifyAttempt(notice: AttemptNotice): Promise<void> {
  await inApp.notify(notice);
  await Promise.all(
    [stub('email'), stub('sms')].map((channel) =>
      channel.notify(notice).catch((error) => {
        logger.error({ err: error, userId: notice.userId }, 'auto-repay notice stub failed');
      }),
    ),
  );
}
