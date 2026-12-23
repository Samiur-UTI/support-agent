import { createHash, timingSafeEqual } from 'node:crypto';
import {
  Body, ConflictException, Controller, ForbiddenException, Headers, HttpStatus, Inject, Post, Res,
  ServiceUnavailableException, UnauthorizedException, UnprocessableEntityException,
} from '@nestjs/common';
import { CONFIG, type Config } from '../config.js';
import { readEvent } from './event.js';
import { holdingReply } from './holding.js';
import { MessagesStore, type SavedMessage } from './messages.store.js';

const digest = (value: string) => createHash('sha256').update(value).digest();

@Controller('webhook')
export class WebhookController {
  constructor(
    @Inject(MessagesStore) private readonly messages: MessagesStore,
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

    let saved: SavedMessage | 'clash';
    try {
      saved = await this.messages.save(read.message);
    } catch (e) {
      // Only the message: the error's other fields can hold the customer's text.
      console.error(`Could not save a message: ${(e as Error).message}`);
      throw new ServiceUnavailableException('The message was not saved. Please send the same event again');
    }
    if (saved === 'clash') throw new ConflictException({ message: 'This event_id was already used for a different message', error: 'Conflict', statusCode: 409, used_by: brand });

    const done = saved.state === 'done';
    res.status(done ? HttpStatus.OK : HttpStatus.ACCEPTED);
    return {
      event_id: read.message.eventId,
      status: saved.state,
      reply: done ? saved.reply : holdingReply(read.message.text),
      actions: saved.actions ?? [],
      policy_version: saved.policy_version,
    };
  }

  private brandOf(key: string | undefined): string {
    const given = digest(key ?? '');
    const match = Object.entries(this.config.brandKeys).find(([, real]) => timingSafeEqual(given, digest(real)));
    if (!match) throw new UnauthorizedException('The X-Brand-Key header is missing or wrong');
    return match[0];
  }
}
