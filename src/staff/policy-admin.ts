import { Inject, Injectable } from '@nestjs/common';
import { Db } from '../db/db.js';
import { policyAt } from '../policy/policies.js';
import { type PolicySettings, type PolicyVersion, readChanges, SILENT } from '../policy/settings.js';
import { writeAudit } from '../refunds/refund.records.js';

export interface PolicyRow extends PolicyVersion { created_by: string; created_at: Date; in_force: boolean }
export type LaterVersion = Pick<PolicyVersion, 'version' | 'starts_at'>;
export type AddResult =
  | { ok: true; version: number; startsAt: Date; inPast: boolean; later: LaterVersion[] }
  | { ok: false; why: 'bad_date' | 'too_long' | 'not_json' }
  | { ok: false; why: 'bad_settings'; problems: string[] }
  | { ok: false; why: 'same_start'; version: number };

export const MAX_CHANGES = 4_000;

/** Staff change a rule by adding a version. Old versions stay, because old messages were answered with them. */
@Injectable()
export class PolicyAdmin {
  constructor(@Inject(Db) private readonly db: Db) {}

  /** Newest start first. */
  list(brand: string): Promise<PolicyRow[]> {
    return this.db.asStaff(brand, async (tx) => {
      const { rows } = await tx.query<PolicyRow>(`
        select brand, version, starts_at, settings, created_by, created_at,
               starts_at = max(starts_at) filter (where starts_at <= now()) over () is true as in_force
          from policies where brand = $1 order by starts_at desc`, [brand]);
      return rows.map((row) => ({ ...row, settings: { ...SILENT, ...row.settings } }));
    });
  }

  async add(brand: string, username: string, startsOn: string, changesText: string): Promise<AddResult> {
    const startsAt = dhakaMidnight(startsOn);
    if (!startsAt) return { ok: false, why: 'bad_date' };
    // A browser counts a line end as one character but sends two.
    const text = changesText.replaceAll('\r\n', '\n');
    if (text.length > MAX_CHANGES) return { ok: false, why: 'too_long' };
    let json: unknown;
    try {
      json = JSON.parse(text);
    } catch {
      return { ok: false, why: 'not_json' };
    }
    const read = readChanges(json);
    if ('problems' in read) return { ok: false, why: 'bad_settings', problems: read.problems };
    const { changes } = read;

    return this.db.asStaff(brand, async (tx): Promise<AddResult> => {
      // One new version at a time per brand. Without it, two people could get the same number or miss each other's change.
      await tx.query('select pg_advisory_xact_lock(hashtextextended($1, 0))', [`policy ${brand}`]);
      const all = (await tx.query<LaterVersion>(
        'select version, starts_at from policies where brand = $1 order by starts_at', [brand])).rows;
      const same = all.find((p) => p.starts_at.getTime() === startsAt.getTime());
      if (same) return { ok: false, why: 'same_start', version: same.version };

      const version = Math.max(0, ...all.map((p) => p.version)) + 1;
      const before = await policyAt(tx, brand, startsAt);
      // Everything is stored, not only the change, so each row can be read alone.
      const settings: PolicySettings = { ...SILENT, ...before?.settings, ...changes };
      const { in_past: inPast } = (await tx.query<{ in_past: boolean }>(`
        insert into policies (brand, version, starts_at, settings, created_by) values ($1, $2, $3, $4, $5)
        returning starts_at <= now() as in_past`, [brand, version, startsAt, JSON.stringify(settings), username])).rows[0]!;
      await writeAudit(tx, {
        brand, actorType: 'staff', actor: username, action: 'policy_added', policyVersion: version,
        inputs: { starts_on: startsOn, changes },
      });
      return { ok: true, version, startsAt, inPast, later: all.filter((p) => p.starts_at > startsAt) };
    });
  }
}

/** The start of that day in Bangladesh, or null if there is no such day. */
function dhakaMidnight(day: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  // JavaScript turns 31 February into 3 March. Reading the day back shows that.
  const utc = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(utc.getTime()) || utc.toISOString().slice(0, 10) !== day) return null;
  return new Date(`${day}T00:00:00+06:00`); // no daylight saving there
}
