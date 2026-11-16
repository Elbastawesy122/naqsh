// In-process scheduler with a database lock (F2, §16.2 "the scheduler with pg_advisory_lock").
// Reminders, escalation, expiry and report jobs are registered by their phases (N1, N2, D3);
// F2 provides the mechanism only and registers no business job.
//
// A job never runs twice at the same time, across every API instance:
//  1. In-process: a run is skipped while the previous run of the same job is still going.
//  2. Across processes: the run holds a session-level pg_try_advisory_lock on a dedicated
//     connection (not a pooled Prisma connection, which could be handed to other work). If another
//     instance holds it, the run is skipped. If the process dies, PostgreSQL drops the connection
//     and the lock with it.
import pg from 'pg';

import { ADVISORY_LOCKS } from '../db/locks.js';
import { errorFields, type Logger } from '../logger.js';

export interface JobContext {
  readonly name: string;
  readonly startedAt: Date;
  readonly logger: Logger;
}

export interface JobDefinition {
  /** Unique, stable name: it is also the lock key. */
  readonly name: string;
  readonly intervalMs: number;
  readonly run: (context: JobContext) => Promise<void>;
}

export type RunOutcome = 'ran' | 'skipped' | 'failed';

export interface Scheduler {
  register(job: JobDefinition): void;
  /** Runs a job now, under the same locks as a scheduled run. */
  runOnce(name: string): Promise<RunOutcome>;
  start(): void;
  /** Stops the timers, waits for running jobs and closes the lock connections. */
  stop(): Promise<void>;
}

export const createScheduler = (options: {
  connectionString: string;
  logger: Logger;
}): Scheduler => {
  const pool = new pg.Pool({ connectionString: options.connectionString, max: 4 });
  pool.on('error', (error) => {
    options.logger.error('scheduler lock connection error', errorFields(error));
  });
  const jobs = new Map<string, JobDefinition>();
  const running = new Map<string, Promise<RunOutcome>>();
  const timers: NodeJS.Timeout[] = [];
  let stopping: Promise<void> | undefined;

  const execute = async (job: JobDefinition): Promise<RunOutcome> => {
    const logger = options.logger.child({ job: job.name });
    const client = await pool.connect();
    let healthy = true;
    try {
      const { rows } = await client.query<{ locked: boolean }>(
        'SELECT pg_try_advisory_lock($1::int, hashtext($2)) AS locked',
        [ADVISORY_LOCKS.schedulerNamespace, job.name],
      );
      if (!rows[0]?.locked) {
        logger.debug('job skipped: running in another instance');
        return 'skipped';
      }
      try {
        await job.run({ name: job.name, startedAt: new Date(), logger });
        return 'ran';
      } catch (error) {
        logger.error('job failed', errorFields(error));
        return 'failed';
      } finally {
        await client.query('SELECT pg_advisory_unlock($1::int, hashtext($2))', [
          ADVISORY_LOCKS.schedulerNamespace,
          job.name,
        ]);
      }
    } catch (error) {
      // The lock connection itself failed: drop it so a stale lock can't linger in the pool.
      healthy = false;
      throw error;
    } finally {
      client.release(!healthy);
    }
  };

  const runOnce = (name: string): Promise<RunOutcome> => {
    const job = jobs.get(name);
    if (!job) return Promise.reject(new Error(`Unknown job "${name}"`));
    if (stopping) return Promise.resolve('skipped');
    if (running.has(name)) return Promise.resolve('skipped');
    const run = execute(job).finally(() => running.delete(name));
    running.set(name, run);
    return run;
  };

  return {
    register(job) {
      if (jobs.has(job.name)) throw new Error(`Job "${job.name}" is already registered`);
      if (!Number.isInteger(job.intervalMs) || job.intervalMs < 1000) {
        throw new Error(`Job "${job.name}": intervalMs must be an integer >= 1000`);
      }
      jobs.set(job.name, job);
    },
    runOnce,
    start() {
      for (const job of jobs.values()) {
        const timer = setInterval(() => {
          runOnce(job.name).catch((error: unknown) => {
            options.logger.error('scheduler run error', { job: job.name, ...errorFields(error) });
          });
        }, job.intervalMs);
        timer.unref();
        timers.push(timer);
      }
    },
    stop() {
      // Idempotent: a second call (e.g. SIGTERM then SIGINT) waits for the same shutdown instead
      // of ending the pool twice, which pg rejects.
      stopping ??= (async () => {
        for (const timer of timers.splice(0)) clearInterval(timer);
        await Promise.allSettled(running.values());
        await pool.end();
      })();
      return stopping;
    },
  };
};
