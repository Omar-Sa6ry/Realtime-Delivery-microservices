import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Outbox } from '../database/entities/outbox.entity';
import {
  ClientProxy,
  ClientProxyFactory,
  Transport,
} from '@nestjs/microservices';
import { ConfigService } from '@nestjs/config';
import { Logger, OnModuleDestroy } from '@nestjs/common';
import { lastValueFrom } from 'rxjs';

@Processor('outbox-queue')
export class OutboxProcessor extends WorkerHost implements OnModuleDestroy {
  private readonly logger = new Logger(OutboxProcessor.name);
  private client: ClientProxy;

  constructor(
    @InjectRepository(Outbox)
    private readonly outboxRepo: Repository<Outbox>,
    private readonly configService: ConfigService,
  ) {
    super();
    const natsUrl = this.configService.get<string>(
      'NATS_URL',
      'nats://localhost:4222',
    );
    this.client = ClientProxyFactory.create({
      transport: Transport.NATS,
      options: {
        servers: [natsUrl],
        queue: 'user-service',
      },
    });
  }

  onModuleDestroy(): void {
    this.client.close();
  }

  async process(job: Job<any, any, string>): Promise<void> {
    const { outboxId } = job.data;
    const event = await this.outboxRepo.findOne({ where: { id: outboxId } });

    if (!event || event.processed) {
      return;
    }

    try {
      await this.client.connect();

      // Publish event to NATS and await dispatch completion
      const emitResult = this.client.emit(event.eventType, event.payload);
      if (emitResult && typeof (emitResult as any).subscribe === 'function') {
        await lastValueFrom(emitResult, { defaultValue: undefined });
      }

      // Mark as processed
      event.processed = true;
      await this.outboxRepo.save(event);

      this.logger.log(
        `Outbox event [${event.eventType}] processed via BullMQ for aggregate ${event.aggregateId}`,
      );
    } catch (err) {
      this.logger.error(
        `Failed to process outbox event ${outboxId} via BullMQ`,
        err,
      );
      throw err;
    }
  }
}
