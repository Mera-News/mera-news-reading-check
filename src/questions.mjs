export const CONFIDENCE_FLOOR = 0.4;
export const MARGIN_FLOOR = 0.15;

// Option keys start with a letter: whole-number keys would change order.
const KINDS = {
  consent: 'Asks the reader to accept or manage cookies, tracking or privacy choices.',
  newsletter: 'Asks the reader to sign up for emails or a newsletter.',
  paywall: 'Asks the reader to subscribe, pay or log in to keep reading.',
  app_prompt: 'Asks the reader to install or open the publisher\'s app.',
  notification: 'Asks permission to send push notifications.',
  ad: 'An advertisement or promotion that covers the page.',
  age_gate: 'Asks the reader to confirm their age or location before entering.',
  other: 'Anything else, or not clear.',
};

const LEVELS = {
  none: 'The whole article is readable and nothing limits access.',
  metered: 'The whole article is readable, with a notice that the number of free articles is limited.',
  signup: 'The article is readable only after a free sign-up or login.',
  lead_in: 'The opening lines are readable, then a wall asks for payment or a subscription.',
  hard: 'A wall and nothing readable of the article.',
};

const END_LEVELS = [
  'The article clearly ends before anything else begins.',
  'The end is fairly clear.',
  'The end is somewhat unclear.',
  'The end is hard to find.',
  'It is impossible to tell where the article ends.',
];

export function blockerRequest(blocker, { lang }) {
  const buttons = {};
  const criteria = {};
  for (const b of blocker.buttons) {
    buttons[`b${b.index}`] = b.label;
    criteria[`b${b.index}`] = b.label;
  }
  return {
    state: { page_language: lang, covers_percent: Math.round(blocker.coverage * 100), text: blocker.text.slice(0, 500), buttons },
    questions: {
      kind: { type: 'choice', instructions: 'What kind of box is covering the page?', criteria: KINDS },
      has_reject: { type: 'noul', instructions: 'Does this box offer, on this screen, a way to refuse or to continue without accepting?' },
      button: {
        type: 'choice',
        instructions: 'Which control would a reader tap to get back to the article without accepting, subscribing, signing up or paying? Pick none if there is no such control.',
        criteria: { ...criteria, none: 'No control does that.' },
      },
    },
  };
}

function isLow(a) {
  if (!a || a.confidence < CONFIDENCE_FLOOR) return true;
  if (a.type !== 'choice') return false;
  const [top, second = 0] = Object.values(a.probabilities).sort((x, y) => y - x);
  return top - second < MARGIN_FLOOR;
}

const lowKeys = (answers, keys) => keys.filter((k) => isLow(answers?.[k]));

export function readBlocker(answers, blocker) {
  const low = lowKeys(answers, ['kind', 'has_reject', 'button']);
  const kind = answers?.kind;
  const yes = answers?.has_reject?.yes;
  const pick = answers?.button?.choice;
  const index = /^b\d+$/.test(pick ?? '') ? Number(pick.slice(1)) : null;
  return {
    kind: kind?.choice ?? 'other',
    kind_confidence: kind?.confidence ?? 0,
    has_reject: yes > 0.6 ? true : yes < 0.4 ? false : null,
    button: blocker.buttons.some((b) => b.index === index) ? index : null,
    low,
  };
}

export function endRequest({ wall_text, after_article, lang }) {
  return {
    state: { page_language: lang, wall_text, after_article },
    questions: {
      level: { type: 'choice', instructions: 'What did a first-time reader get of this article?', criteria: LEVELS },
      end_unclear: { type: 'score', instructions: 'How clear is it where the article ends and other content begins?', criteria: END_LEVELS },
    },
  };
}

export function readEnd(answers) {
  const score = answers?.end_unclear?.score;
  return {
    level: answers?.level?.choice ?? null,
    end_unclear: typeof score === 'number' ? Math.min(4, Math.max(0, Math.round(score))) : null,
    low: lowKeys(answers, ['level', 'end_unclear']),
  };
}
