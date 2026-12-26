import { createHash, timingSafeEqual } from 'node:crypto';
import {
  Body, ConflictException, Controller, ForbiddenException, Headers, HttpException, HttpStatus, Inject, Post, Res,
  ServiceUnavailableException, UnauthorizedException, UnprocessableEntityException,
} from '@nestjs/common';
import { CONFIG, type Config } from '../config.js';
import { type CustomerMessage, readEvent } from './event.js';
import { Gate } from './gate.js';
import { holdingReply } from './holding.js';
import { MessagesStore, type SavedMessage } from './messages.store.js';
import { MessageProcessor } from './process.js';

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Waits for the work, but not longer than this. The work itself goes on. */
async function atMost(ms: number, work: Promise<void>): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([work, new Promise<void>((r) => { timer = setTimeout(r, ms); })]);
  clearTimeout(timer);
}

const digest = (value: string) => createHash('sha256').update(value).digest();

@Controller('webhook')
export class WebhookController {
  /** How long a customer waits before the holding text. Tests make these shorter. */
  readonly timings = { answerMs: 8_000, lookMs: 250 };

  constructor(
    @Inject(MessagesStore) private readonly messages: MessagesStore,
    @Inject(MessageProcessor) private readonly processor: MessageProcessor,
    @Inject(Gate) private readonly gate: Gate,
    @Inject(CONFIG) private readonly config: Config,
  ) {}

  @Post()
  async receive(
    @Headers('x-brand-key') key: string | undefined,
    @Body() body: unknown,
    @Res({ passthrough: true }) res: { status(code: number): unknown },
  ) {
    const brand = this.brandOf(key);
    if (typeof body !== 'object' || body === null || Array.isArray(body)) {
      throw new UnprocessableEntityException({ message: 'Send one JSON object', problems: [] });
    }
    const event = body as Record<string, unknown>;
    if (typeof event.tenant !== 'string') {
      throw new UnprocessableEntityException({ message: 'The message has mistakes', problems: ['tenant: the name of the brand'] });
    }
    if (event.tenant !== brand) throw new ForbiddenException('This X-Brand-Key belongs to another brand');

    const read = readEvent(event, brand);
    if ('problems' in read) throw new UnprocessableEntityException({ message: 'The message has mistakes', problems: read.problems });

    // A repeat of a saved message is always welcome: its answer is there already.
    if (this.gate.tooManyFrom(brand, read.message.phone, read.message.eventId) && !(await this.messages.has(read.message).catch(() => false))) {
      throw new HttpException('Too many messages from this customer in one minute. This one was not saved. Please send it again later', HttpStatus.TOO_MANY_REQUESTS);
    }

    const place = this.processor.ready ? this.gate.enter(brand) : null;
    const queued = this.processor.ready && !place;
    if (queued) this.gate.queueWaits = true;
    let saved: Awaited<ReturnType<MessagesStore['save']>> | undefined;
    try {
      saved = await this.messages.save(read.message, queued);
    } catch (e) {
      // Only the message: the error's other fields can hold the customer's text.
      console.error(`Could not save a message: ${(e as Error).message}`);
      throw new ServiceUnavailableException('The message was not saved. Please send the same event again');
    } finally {
      // An error, a clash or a copy: there is nothing to answer here.
      if (place && !(typeof saved === 'object' && saved.isNew)) this.gate.giveBack(place);
    }
    if (saved === 'clash') throw new ConflictException('This event_id was already used for a different message');

    let answer: SavedMessage;
    try {
      answer = queued && saved.isNew ? saved : await this.waitForAnswer(read.message, saved, queued);
    } catch (e) {
      // No holding text here: we could not write down that the real answer must follow it.
      console.error(`Could not look for the answer: ${(e as Error).message}`);
      throw new ServiceUnavailableException('The message is saved, but the answer is not ready. Please send the same event again');
    }
    const done = answer.state === 'done';
    res.status(done ? HttpStatus.OK : HttpStatus.ACCEPTED);
    return {
      event_id: read.message.eventId,
      status: answer.state,
      reply: done ? answer.reply : holdingReply(read.message.text),
      actions: answer.actions ?? [],
      policy_version: answer.policy_version,
      policy_start_date: answer.policy_start_date,
    };
  }

  /** The request that saved the message also answers it. Every other copy only looks whether the answer is there. */
  private async waitForAnswer(message: CustomerMessage, saved: SavedMessage & { isNew: boolean }, rush: boolean): Promise<SavedMessage> {
    if (saved.state === 'done') return saved;
    const { answerMs, lookMs } = this.timings;
    if (this.processor.ready && saved.isNew) {
      await atMost(answerMs, this.answer(message).finally(() => this.gate.leave()));
    } else if (this.processor.ready && !rush) { // in a rush, looking again and again would take the connections that the answers need
      for (const until = Date.now() + answerMs; Date.now() < until; ) {
        await sleep(lookMs);
        const now = await this.messages.find(message);
        if (now.state === 'done') return now;
      }
    }
    return this.messages.findOrHold(message);
  }

  /** Goes on after the holding text was sent; the answer then goes to the outbox. If it fails, pickup tries again. */
  private async answer(m: CustomerMessage): Promise<void> {
    try {
      await this.processor.handle({ brand: m.brand, eventId: m.eventId, phone: m.phone, leaseToken: '0', attempts: 0 });
    } catch (e) {
      console.error(`Could not answer a message: ${(e as Error).message}`);
    }
  }

  private brandOf(key: string | undefined): string {
    const given = digest(key ?? '');
    const match = Object.entries(this.config.brandKeys).find(([, real]) => timingSafeEqual(given, digest(real)));
    if (!match) throw new UnauthorizedException('The X-Brand-Key header is missing or wrong');
    return match[0];
  }
}
