import fs from 'node:fs';
import path from 'node:path';
import { Queue, Worker, type Job } from 'bullmq';
import IORedis from 'ioredis';
import pino from 'pino';
import { z } from 'zod';
import { createDb } from '@flowledger/database';
import { createMessagingProvider } from '@flowledger/messaging';
import { evaluatePromises, generateMonthlyStatements, requeueStale, RetryableSendError, scanReminders, sendReminder, type ReminderJobData } from './jobs';

const envFile = path.resolve(__dirname, '../../../.env');
if (fs.existsSync(envFile)) process.loadEnvFile(envFile);

const env = z
  .object({
    DATABASE_URL: z.string().url(),
    REDIS_URL: z.string().url(),
    MESSAGING_PROVIDER: z.enum(['none', 'mock']).default('none'),
    SMTP_URL: z.string().url().optional(),
    EMAIL_FROM: z.string().min(3).optional(),
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  })
  .parse(Object.fromEntries(Object.entries(process.env).filter(([, v]) => v !== '')));

const log = pino({ name: 'flowledger-worker' });
const QUEUE = 'flowledger';

async function main() {
  const connection = new IORedis(env.REDIS_URL, { maxRetriesPerRequest: null });
  const db = createDb(env.DATABASE_URL, { max: 5, statement_timeout: 120_000 });
  const provider = createMessagingProvider(env, env.NODE_ENV === 'development' ? (l) => log.info(l) : undefined);
  const queue = new Queue(QUEUE, {
    connection,
    defaultJobOptions: { attempts: 5, backoff: { type: 'exponential', delay: 60_000 }, removeOnComplete: 1000, removeOnFail: 5000 },
  });

  const enqueue = async (data: ReminderJobData, jobId: string) => {
    await queue.add('reminders.send', data, { jobId });
  };

  await queue.upsertJobScheduler('promises-hourly', { every: 60 * 60 * 1000 }, { name: 'promises.evaluate' });
  await queue.upsertJobScheduler('reminders-scan', { every: 30 * 60 * 1000 }, { name: 'reminders.scan' });
  await queue.upsertJobScheduler('reminders-requeue', { every: 2 * 60 * 60 * 1000 }, { name: 'reminders.requeue' });
  await queue.upsertJobScheduler('statements-monthly', { every: 6 * 60 * 60 * 1000 }, { name: 'statements.monthly' });

  const worker = new Worker(
    QUEUE,
    async (job: Job) => {
      const now = new Date();
      switch (job.name) {
        case 'promises.evaluate': {
          const r = await evaluatePromises(db, now);
          return { orgs: r.length, changed: r.reduce((n, o) => n + o.changed.length, 0) };
        }
        case 'reminders.scan':
          return scanReminders(db, provider, now, enqueue);
        case 'reminders.requeue':
          return { requeued: await requeueStale(db, now, enqueue) };
        case 'statements.monthly': {
          const r = await generateMonthlyStatements(db, now);
          return { created: r.reduce((n, o) => n + o.created, 0) };
        }
        case 'reminders.send':
          return { outcome: await sendReminder(db, provider, job.data as ReminderJobData, now) };
        default:
          throw new Error(`Unknown job ${job.name}`);
      }
    },
    { connection, concurrency: 5 },
  );

  worker.on('completed', (job, result) => log.info({ job: job.name, id: job.id, result }, 'job completed'));
  worker.on('failed', (job, err) =>
    log[err instanceof RetryableSendError ? 'warn' : 'error']({ job: job?.name, id: job?.id, attempts: job?.attemptsMade, err: err.message }, 'job failed'),
  );

  const shutdown = async () => {
    log.info('shutting down');
    await worker.close();
    await queue.close();
    await db.close();
    connection.disconnect();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
  log.info('worker started');
}

main().catch((err: unknown) => {
  log.error(err);
  process.exit(1);
});
