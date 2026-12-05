import { Queue, Worker, type ConnectionOptions } from 'bullmq'

/**
 * The only thing the rest of the code knows about the queue. Deliveries keep their
 * state in Postgres, so a lost job costs a delay, never an event.
 */
export interface DeliveryQueue {
  enqueue(deliveryId: string, delayMs?: number): Promise<void>
  close(): Promise<void>
}

const QUEUE_NAME = 'deliveries'

interface Job {
  deliveryId: string
}

export class BullDeliveryQueue implements DeliveryQueue {
  private readonly queue: Queue<Job>

  constructor(connection: ConnectionOptions) {
    this.queue = new Queue<Job>(QUEUE_NAME, {
      connection,
      defaultJobOptions: { removeOnComplete: 1000, removeOnFail: 5000 },
    })
  }

  async enqueue(deliveryId: string, delayMs = 0): Promise<void> {
    // Duplicate jobs are harmless: the worker claims the row before sending, and a
    // claimed or finished delivery is skipped.
    await this.queue.add('deliver', { deliveryId }, { delay: delayMs })
  }

  close(): Promise<void> {
    return this.queue.close()
  }
}

export function startBullWorker(
  connection: ConnectionOptions,
  handle: (deliveryId: string) => Promise<void>,
  concurrency: number,
): Worker<Job> {
  return new Worker<Job>(QUEUE_NAME, (job) => handle(job.data.deliveryId), {
    connection,
    concurrency,
  })
}

/** Keeps jobs in memory. Used by tests and handy for a single-process dev setup. */
export class MemoryDeliveryQueue implements DeliveryQueue {
  readonly jobs: { deliveryId: string; delayMs: number }[] = []

  async enqueue(deliveryId: string, delayMs = 0): Promise<void> {
    this.jobs.push({ deliveryId, delayMs })
  }

  take(): { deliveryId: string; delayMs: number } | undefined {
    return this.jobs.shift()
  }

  async close(): Promise<void> {}
}
