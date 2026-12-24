import { readFileSync } from 'node:fs';
import { messages } from '../../eval/score.js';
import type { Model } from '../../src/reader/model.js';
import { PROMPT_VERSION, userText } from '../../src/reader/prompt.js';

const recorded = JSON.parse(readFileSync(new URL('../fixtures/model-answers.json', import.meta.url), 'utf8')) as {
  model: string; prompt_version: string; answers: Record<string, string>;
};
if (recorded.prompt_version !== PROMPT_VERSION) throw new Error('The prompt changed. Record the answers again: npm run model:record');

export const answerTo = (id: string): string => {
  const text = recorded.answers[id];
  if (text === undefined) throw new Error(`No recorded answer for ${id}. Run: npm run model:record`);
  return text;
};

/** Gives the real model's saved answers, so tests need no key, no network and no quota. */
export const recordedModel: Model = {
  name: recorded.model,
  ask: async (_system, user) => {
    const m = messages.find((x) => userText(x.brand, x.text, x.asked) === user);
    if (!m) throw new Error('no recorded answer for this message');
    return { text: answerTo(m.id), costUsd: 0.0001 };
  },
};
