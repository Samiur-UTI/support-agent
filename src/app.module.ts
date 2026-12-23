import { type DynamicModule, Module } from '@nestjs/common';
import { CONFIG, type Config } from './config.js';
import { Db } from './db/db.js';
import { HealthController } from './health.controller.js';
import { PaymentsClient } from './payments/payments.client.js';
import { RefundActions } from './refunds/refund.actions.js';
import { RefundWorker } from './refunds/refund.worker.js';
import { MessagesStore } from './webhook/messages.store.js';
import { MessagePickup } from './webhook/pickup.js';
import { WebhookController } from './webhook/webhook.controller.js';

@Module({})
export class AppModule {
  static with(config: Config): DynamicModule {
    return {
      module: AppModule,
      controllers: [HealthController, WebhookController],
      providers: [{ provide: CONFIG, useValue: config }, Db, PaymentsClient, MessagesStore, RefundWorker, RefundActions, MessagePickup],
    };
  }
}
