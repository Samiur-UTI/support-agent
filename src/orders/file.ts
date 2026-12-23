import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';

/** The client's file, unchanged. Two folders up from both src/orders and dist/orders. */
export const ORDERS_FILE = new URL('../../data/orders.csv', import.meta.url);

export async function readOrdersFile(file: URL = ORDERS_FILE): Promise<string> {
  try {
    // "fatal" refuses broken characters instead of quietly replacing them.
    return new TextDecoder('utf-8', { fatal: true }).decode(await readFile(file));
  } catch (e) {
    throw new Error(`Cannot read the orders file: ${(e as Error).message}`);
  }
}

/** Changes when the file changes. The import saves it, and the app waits for it before it answers anyone. */
export const importName = (text: string) => `orders.csv ${createHash('sha256').update(text).digest('hex').slice(0, 16)}`;
