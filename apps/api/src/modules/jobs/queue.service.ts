import { Inject, Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { Queue, Worker } from 'bullmq';
import { ENV, Env } from '../../config/env';

type Processor = (data: Record<string, unknown>) => Promise<void>;

/**
 * Background jobs. Uses BullMQ when REDIS_URL is configured (production); otherwise jobs run in-process
 * asynchronously (development only). Processors are registered by feature modules (notifications,
 * interest posting, overdue marking…) in later phases.
 */
@Injectable()
export class QueueService implements OnModuleDestroy {
  private readonly logger = new Logger('Jobs');
  private readonly processors = new Map<string, Processor>();
  private queue?: Queue;
  private worker?: Worker;

  constructor(@Inject(ENV) private readonly env: Env) {
    if (env.REDIS_URL) {
      const connection = { url: env.REDIS_URL };
      this.queue = new Queue('cssl', { connection });
      this.worker = new Worker(
        'cssl',
        async (job) => {
          const p = this.processors.get(job.name);
          if (!p) throw new Error(`No processor for job ${job.name}`);
          await p(job.data as Record<string, unknown>);
        },
        { connection, concurrency: 4 },
      );
      this.worker.on('failed', (job, err) => this.logger.error(`Job ${job?.name}#${job?.id} failed: ${err.message}`));
    }
  }

  register(name: string, processor: Processor) {
    this.processors.set(name, processor);
  }

  async enqueue(name: string, data: Record<string, unknown>, opts: { jobId?: string; delayMs?: number } = {}) {
    if (this.queue) {
      await this.queue.add(name, data, {
        jobId: opts.jobId,
        delay: opts.delayMs,
        attempts: 5,
        backoff: { type: 'exponential', delay: 5_000 },
        removeOnComplete: 1000,
        removeOnFail: 5000,
      });
      return;
    }
    const p = this.processors.get(name);
    if (!p) {
      this.logger.warn(`No processor registered for ${name}; job dropped (in-process mode)`);
      return;
    }
    setImmediate(() => p(data).catch((e) => this.logger.error(`In-process job ${name} failed: ${(e as Error).message}`)));
  }

  async onModuleDestroy() {
    await this.worker?.close();
    await this.queue?.close();
  }
}
