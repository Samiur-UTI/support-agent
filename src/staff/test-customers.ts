import { randomInt } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { Db } from '../db/db.js';
import { writeAudit } from '../refunds/refund.records.js';

export interface TestOrder { order_id: string; item: string; total_bdt: number; payment: string; status?: string }
export interface TestCustomer { phone: string; at: Date; actor: string; orders: TestOrder[] }

/** Items from each shop's own file. No saree: Aurora's sarees follow other return rules in December. */
const ITEMS: Record<string, [string, string, string, string]> = {
  aurora: ['Cotton kurti', 'Denim jacket', 'Cotton kurti', 'Cotton kurti'],
  bytekart: ['Wireless earbuds', '27-inch monitor', 'Power bank', 'Power bank'],
  greenleaf: ['Honey 500g', 'Chinigura rice 5kg', 'Mustard oil 1L', 'Honey 500g'],
};

/** A fresh customer with four orders of today, so anyone can try a cancel, a refund or a return without touching a real order. */
@Injectable()
export class TestCustomers {
  constructor(@Inject(Db) private readonly db: Db) {}

  async create(brand: string, username: string): Promise<void> {
    for (let tries = 1; ; tries += 1) {
      try {
        return await this.tryOnce(brand, username);
      } catch (e) {
        // 23505: the random order ID is taken. Everything was rolled back, so just draw again.
        if ((e as { code?: string }).code !== '23505' || tries >= 5) throw e;
      }
    }
  }

  private tryOnce(brand: string, username: string): Promise<void> {
    return this.db.asStaff(brand, async (tx) => {
      const phone = await this.unusedPhone(async (candidate) => (await tx.query(
        `select 1 from orders where brand = $1 and phone = $2 union all select 1 from messages where brand = $1 and phone = $2`,
        [brand, candidate])).rowCount === 0);
      const first = randomInt(1_000_000, 9_000_000); // the client's own IDs have four digits
      const [small, large, cash, delivered] = ITEMS[brand]!;
      const orders: TestOrder[] = [
        { order_id: `ORD-${first}`, item: small, total_bdt: 1_600, payment: 'bKash' },
        { order_id: `ORD-${first + 1}`, item: large, total_bdt: 6_800, payment: 'bKash' },
        { order_id: `ORD-${first + 2}`, item: cash, total_bdt: 950, payment: 'COD' },
        { order_id: `ORD-${first + 3}`, item: delivered, total_bdt: 1_450, payment: 'bKash', status: 'delivered' },
      ];
      for (const o of orders) {
        await tx.query(`
          insert into orders (brand, order_id, phone, item, qty, total_bdt, order_date, status, payment, raw)
          values ($1, $2, $3, $4, 1, $5, (now() at time zone 'Asia/Dhaka')::date, $6, $7, $8)`,
        [brand, o.order_id, phone, o.item, o.total_bdt, o.status ?? 'placed', o.payment, JSON.stringify({ made_by: 'new test customer' })]);
      }
      await writeAudit(tx, { brand, phone, actorType: 'staff', actor: username, action: 'test_customer_created', inputs: { orders } });
    });
  }

  /** 010 is not in use in Bangladesh. So the number passes our check, but it can't be a real person's. */
  private async unusedPhone(isFree: (phone: string) => Promise<boolean>): Promise<string> {
    for (let i = 0; i < 5; i += 1) {
      const phone = `+88010${String(randomInt(100_000_000)).padStart(8, '0')}`;
      if (await isFree(phone)) return phone;
    }
    throw new Error('No unused phone number found');
  }

  /** The audit already says who made which customer, so the page needs no table of its own. */
  latest(brand: string): Promise<TestCustomer[]> {
    return this.db.asStaff(brand, async (tx) => (await tx.query<TestCustomer>(`
      select phone, at, actor, inputs -> 'orders' as orders from audit
       where brand = $1 and action = 'test_customer_created' order by id desc limit 10`, [brand])).rows);
  }
}
