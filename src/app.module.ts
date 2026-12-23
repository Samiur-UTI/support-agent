import { type DynamicModule, Module } from '@nestjs/common';
import { CONFIG, type Config } from './config.js';
import { Db } from './db/db.js';
import { HealthController } from './health.controller.js';
import { PaymentsClient } from './payments/payments.client.js';

@Module({})
export class AppModule {
  static with(config: Config): DynamicModule {
    return {
      module: AppModule,
      controllers: [HealthController],
      providers: [{ provide: CONFIG, useValue: config }, Db, PaymentsClient],
    };
  }
}
