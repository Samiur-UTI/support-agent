/** Text that may go into a page as it is. Only the html`` tag below makes it. */
export class SafeHtml {
  constructor(readonly text: string) {}
}

const ESCAPES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escape = (text: string) => text.replace(/[&<>"']/g, (c) => ESCAPES[c]!);

type Value = string | number | null | undefined | false | SafeHtml | SafeHtml[];

function show(value: Value): string {
  if (value instanceof SafeHtml) return value.text;
  if (Array.isArray(value)) return value.map(show).join('');
  if (value === null || value === undefined || value === false) return '';
  return escape(String(value));
}

/**
 * Every ${value} is escaped, so a customer's "<script>" is shown as text. A piece made with html`` itself stays as it is.
 * Always put quotes around an attribute: href="${value}".
 */
export function html(parts: TemplateStringsArray, ...values: Value[]): SafeHtml {
  return new SafeHtml(parts.reduce((page, part, i) => page + show(values[i - 1]) + part));
}
