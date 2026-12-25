import { timingSafeEqual } from 'node:crypto';
import { Controller, Get, Headers, HttpCode, Inject, Post, ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { CONFIG, type Config } from './config.js';
import { Db } from './db/db.js';
import { PaymentsClient } from './payments/payments.client.js';

const PROBE = { brand: 'internal-test', order: 'DEPLOY-PROBE', key: 'probe:DEPLOY-PROBE' };

@Controller('health')
export class HealthController {
  constructor(
    @Inject(PaymentsClient) private readonly payments: PaymentsClient,
    @Inject(Db) private readonly db: Db,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  /** Names the release, because during a deploy the old app still answers here. */
  @Get()
  alive() {
    return { ok: true, release: this.config.release };
  }

  /** For the uptime check. Not a part of /health: Railway would restart a healthy app because of a slow database. */
  @Get('database')
  async databaseReachable() {
    try {
      await this.db.asLogin((tx) => tx.query('select 1'));
    } catch {
      throw new ServiceUnavailableException({ reachable: false });
    }
    return { reachable: true };
  }

  /** Proves the private call works, and whether the provider still remembers the test refund. */
  @Get('payments')
  async paymentsReachable() {
    const found = await this.payments.lookup(PROBE.brand, PROBE.order);
    if (found === null) throw new ServiceUnavailableException({ reachable: false });
    return { reachable: true, probe_refunds: found.length };
  }

  /** Makes one BDT 1 test refund. The key is fixed, so calling it again never adds a second one. */
  @Post('payments/probe')
  @HttpCode(200)
  async probe(@Headers('x-probe-key') given = '') {
    const a = Buffer.from(given);
    const b = Buffer.from(this.config.probeKey);
    if (a.length !== b.length || !timingSafeEqual(a, b)) throw new UnauthorizedException('X-Probe-Key is missing or wrong');
    const answer = await this.payments.pay(PROBE.brand, PROBE.order, 1, PROBE.key);
    return { provider_status: answer.status };
  }
}
