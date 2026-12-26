import { type DynamicModule, type MiddlewareConsumer, Module, type NestModule } from '@nestjs/common';
import { CONFIG, type Config } from './config.js';
import { Db } from './db/db.js';
import { ShopDecider } from './decide/decider.js';
import { HealthController } from './health.controller.js';
import { PaymentsClient } from './payments/payments.client.js';
import { CloudflareModel } from './reader/model.js';
import { Reader } from './reader/reader.js';
import { DailyReport } from './refunds/daily.report.js';
import { RefundActions } from './refunds/refund.actions.js';
import { RefundWorker } from './refunds/refund.worker.js';
import { AuditData } from './staff/audit.data.js';
import { staffHeaders } from './staff/http.js';
import { LoginController } from './staff/login.controller.js';
import { StaffLogin } from './staff/login.js';
import { PolicyAdmin } from './staff/policy-admin.js';
import { Returns } from './staff/returns.js';
import { StaffController } from './staff/staff.controller.js';
import { StaffData } from './staff/staff.data.js';
import { TestCustomers } from './staff/test-customers.js';
import { Gate } from './webhook/gate.js';
import { MessagesStore } from './webhook/messages.store.js';
import { MessagePickup } from './webhook/pickup.js';
import { DECIDER, type Decider, MessageProcessor } from './webhook/process.js';
import { WebhookController } from './webhook/webhook.controller.js';

/** Without a key for the model, the reader works in rules mode. */
const shopDecider = ({ cloudflare, copies }: Config): Decider => {
  const reader = new Reader(cloudflare && new CloudflareModel(cloudflare.account, cloudflare.token), Math.floor(60 / copies));
  return new ShopDecider(reader.read, undefined, reader.away);
};

@Module({})
export class AppModule implements NestModule {
  /** `decider` is only for tests. With null, messages are saved and wait. */
  static with(config: Config, decider: Decider | null = shopDecider(config)): DynamicModule {
    return {
      module: AppModule,
      controllers: [HealthController, WebhookController, LoginController, StaffController],
      providers: [
        { provide: CONFIG, useValue: config }, Db, PaymentsClient, Gate, MessagesStore, RefundWorker, DailyReport, RefundActions, MessageProcessor, MessagePickup,
        StaffLogin, StaffData, AuditData, Returns, TestCustomers, PolicyAdmin,
        ...(decider ? [{ provide: DECIDER, useValue: decider }] : []),
      ],
    };
  }

  configure(consumer: MiddlewareConsumer): void {
    consumer.apply(staffHeaders).forRoutes('staff{/*path}');
  }
}
