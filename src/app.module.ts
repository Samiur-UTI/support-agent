import { type DynamicModule, type MiddlewareConsumer, Module, type NestModule } from '@nestjs/common';
import { CONFIG, type Config } from './config.js';
import { Db } from './db/db.js';
import { HealthController } from './health.controller.js';
import { PaymentsClient } from './payments/payments.client.js';
import { RefundActions } from './refunds/refund.actions.js';
import { RefundWorker } from './refunds/refund.worker.js';
import { staffHeaders } from './staff/http.js';
import { LoginController } from './staff/login.controller.js';
import { StaffLogin } from './staff/login.js';
import { PolicyAdmin } from './staff/policy-admin.js';
import { StaffController } from './staff/staff.controller.js';
import { StaffData } from './staff/staff.data.js';
import { TestCustomers } from './staff/test-customers.js';
import { MessagesStore } from './webhook/messages.store.js';
import { MessagePickup } from './webhook/pickup.js';
import { MessageProcessor } from './webhook/process.js';
import { WebhookController } from './webhook/webhook.controller.js';

@Module({})
export class AppModule implements NestModule {
  static with(config: Config): DynamicModule {
    return {
      module: AppModule,
      controllers: [HealthController, WebhookController, LoginController, StaffController],
      providers: [
        { provide: CONFIG, useValue: config }, Db, PaymentsClient, MessagesStore, RefundWorker, RefundActions, MessageProcessor, MessagePickup,
        StaffLogin, StaffData, TestCustomers, PolicyAdmin,
      ],
    };
  }

  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(staffHeaders).forRoutes('staff{/*path}');
  }
}
