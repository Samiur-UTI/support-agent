/** A very small browser: it keeps cookies, sends forms the way a page does, and follows redirects only when asked. */
export class Browser {
  readonly cookies = new Map<string, string>();
  /** The full Set-Cookie lines of the last answer. */
  setCookies: string[] = [];

  readonly url: string; // written out, so that node can run this file without a build

  constructor(url: string) { this.url = url; }

  async get(path: string): Promise<{ status: number; body: string; headers: Headers }> {
    return this.send(path, { method: 'GET' });
  }

  async post(path: string, form: Record<string, string> = {}, headers: Record<string, string> = {}) {
    return this.send(path, {
      method: 'POST', body: new URLSearchParams(form).toString(),
      headers: { 'content-type': 'application/x-www-form-urlencoded', origin: this.url, ...headers },
    });
  }

  private async send(path: string, init: RequestInit) {
    const cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    const res = await fetch(this.url + path, { ...init, redirect: 'manual', headers: { ...init.headers, ...(cookie ? { cookie } : {}) } });
    this.setCookies = res.headers.getSetCookie();
    for (const line of this.setCookies) {
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(line)!;
      if (value && !/expires=thu, 01 jan 1970/i.test(line)) this.cookies.set(name!, value);
      else this.cookies.delete(name!);
    }
    return { status: res.status, body: await res.text(), headers: res.headers };
  }

  async logIn(username: string, password: string) {
    return this.post('/staff/login', { username, password });
  }

  async csrf(): Promise<string> {
    return /name="csrf" value="([^"]+)"/.exec((await this.get('/staff')).body)![1]!;
  }

  /** Clicks a button: sends its form with the right token, then opens the list and returns the sentence at the top. */
  async click(path: string, form: Record<string, string> = {}): Promise<string> {
    const res = await this.post(path, { csrf: await this.csrf(), ...form });
    if (res.status !== 303 || res.headers.get('location') !== '/staff') throw new Error(`Got ${res.status} ${res.headers.get('location')}`);
    return this.notice();
  }

  async notice(): Promise<string> {
    return /role="status">([^<]*)</.exec((await this.get('/staff')).body)?.[1] ?? '';
  }
}
