/** Every way the client's file writes a number becomes +8801XXXXXXXXX. Anything else is null. */
export function normalisePhone(raw: string): string | null {
  const found = /^(?:\+?88)?(01[0-9]{9})$/.exec(raw.replace(/[\s-]/g, ''));
  return found ? `+88${found[1]}` : null;
}
