export interface ModelAnswer { text: string; costUsd: number | null }
export interface Model {
  readonly name: string;
  /** Throws when there is no answer. `signal` ends the call. */
  ask(system: string, user: string, signal: AbortSignal): Promise<ModelAnswer>;
}

const NAME = '@cf/google/gemma-4-26b-a4b-it';
/** Cloudflare's list price in USD per million tokens. Inside the free quota the real cost is zero. */
const PRICE = { in: 0.1, out: 0.3 };

interface CloudflareAnswer {
  result?: { choices?: { message?: { content?: unknown } }[]; response?: unknown; usage?: { prompt_tokens?: number; completion_tokens?: number } };
  errors?: { code?: number }[];
}

export class CloudflareModel implements Model {
  readonly name = NAME;
  constructor(private readonly account: string, private readonly token: string, private readonly maxTokens = 300) {}

  async ask(system: string, user: string, signal: AbortSignal): Promise<ModelAnswer> {
    const res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${this.account}/ai/run/${NAME}`, {
      method: 'POST', signal,
      headers: { authorization: `Bearer ${this.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
        temperature: 0, max_tokens: this.maxTokens, chat_template_kwargs: { enable_thinking: false },
      }),
    });
    const body = (await res.json().catch(() => ({}))) as CloudflareAnswer;
    // Only numbers go into the error: its text ends up in our logs.
    if (!res.ok) throw new Error(`the model answered ${res.status} ${body.errors?.map((e) => e.code).join(' ') ?? ''}`.trim());
    const answer = body.result?.choices?.[0]?.message?.content ?? body.result?.response;
    if (answer === undefined || answer === null || answer === '') throw new Error('the model gave an empty answer');
    const { prompt_tokens: tokensIn, completion_tokens: tokensOut } = body.result?.usage ?? {};
    return {
      text: typeof answer === 'string' ? answer : JSON.stringify(answer),
      costUsd: tokensIn === undefined || tokensOut === undefined ? null : (tokensIn * PRICE.in + tokensOut * PRICE.out) / 1_000_000,
    };
  }
}
