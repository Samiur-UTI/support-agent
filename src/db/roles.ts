import { createHmac } from 'node:crypto';

export const ROLES = ['app_customer', 'app_staff', 'app_worker', 'app_pickup', 'app_login'] as const;
export type Role = (typeof ROLES)[number];

/** One secret gives each role its own password, so there is one value to set and rotate instead of five. */
export const rolePassword = (secret: string, role: Role) => createHmac('sha256', secret).update(role).digest('hex');
