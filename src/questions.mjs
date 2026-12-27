export const CONFIDENCE_FLOOR = 0.4;
export const MARGIN_FLOOR = 0.15;
const NONE_CEILING = 0.15;
const REFUSAL_SURE = 0.8;
const GUESS_FLOOR = 0.25;

// Option keys start with a letter: whole-number keys would change order.
const KINDS = {
  consent: 'Asks the reader to accept or manage cookies, tracking or privacy choices.',
  newsletter: 'Asks the reader to sign up for emails or a newsletter.',
  paywall: 'Asks the reader to subscribe, pay or log in to keep reading.',
  app_prompt: 'Asks the reader to install or open the publisher\'s app.',
  notification: 'Asks permission to send push notifications.',
  ad: 'An advertisement or promotion that covers the page.',
  ad_gate: 'Tells the reader to watch an ad before they can go on reading.',
  age_gate: 'Asks the reader to confirm their age or location before entering.',
  other: 'Anything else, or not clear.',
};

const LEVELS = {
  none: 'The block is empty or ordinary page content, such as an ad, a source note, share buttons or links to other stories. Nothing limits access.',
  metered: 'The block says the number of free articles is limited, and does not stop the reader.',
  signup: 'The block says the rest can be read only after a free sign-up or login.',
  lead_in: 'The block says the rest can be read only with payment or a subscription, and some of the article was read.',
  hard: 'The block asks for payment or a subscription, or for a login that only subscribers have (it offers to subscribe and names no free account), and almost none of the article was read.',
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
      has_reject: { type: 'noul', instructions: 'Does this box offer, on this screen, a way to refuse or to continue without accepting? A refusal that costs money or needs a subscription does not count.' },
      button: {
        type: 'choice',
        instructions: 'Which control would a reader tap to get back to the article without accepting, subscribing, signing up, paying or watching an ad? A control that refuses and pays, that plays an ad, or that opens settings, more options or an offer, is not one. Pick none if there is no such control.',
        criteria: { ...criteria, none: 'No control does that.' },
      },
      proceed: {
        type: 'choice',
        instructions: 'Suppose the box offers no way to refuse. Which control would a reader tap to make it go away and get on to the article, such as accept, agree, continue, close or, on a box that asks for it, watch an ad? Pick none if no control leads on, or if the only ones subscribe, sign up, log in, pay or open settings.',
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
  // Doubt between two controls that both lead on is not doubt that there is a way on.
  const on = answers?.proceed;
  const way = on?.type === 'choice' && on.choice !== 'none' && (on.probabilities.none ?? 0) <= NONE_CEILING;
  const low = lowKeys(answers, ['kind', 'has_reject', 'button', 'proceed']).filter((k) => !(k === 'proceed' && way));
  const kind = answers?.kind;
  const yes = answers?.has_reject?.yes;
  const picked = (key) => {
    const pick = answers?.[key]?.choice;
    const index = /^b\d+$/.test(pick ?? '') ? Number(pick.slice(1)) : null;
    return blocker.buttons.some((b) => b.index === index) ? index : null;
  };
  // A model sure that a refusal is offered, and torn between naming a control and naming none,
  // gives its best guess at the control: a wrong guess costs one tap, a missed refusal is charged to the page.
  const [guess, p] = Object.entries(answers?.button?.probabilities ?? {}).filter(([k]) => k !== 'none').sort((a, b) => b[1] - a[1])[0] ?? [];
  const guessed = yes >= REFUSAL_SURE && p >= GUESS_FLOOR && blocker.buttons.some((b) => `b${b.index}` === guess) ? Number(guess.slice(1)) : null;
  return {
    kind: kind?.choice ?? 'other',
    kind_confidence: kind?.confidence ?? 0,
    has_reject: yes > 0.6 ? true : yes < 0.4 ? false : null,
    button: picked('button') ?? guessed,
    proceed: picked('proceed'),
    low,
  };
}

// The model is never shown the article, so the state says how much of it the reader could read.
export function endRequest({ wall_text, after_article, lang, visible_chars = null }) {
  return {
    state: { page_language: lang, article_characters_read: visible_chars, block_after_text: wall_text, after_article },
    questions: {
      level: {
        type: 'choice',
        instructions: 'A first-time reader read article_characters_read characters of an article. block_after_text is the first block that follows the text they could read. Does that block stop them from reading the rest? Answer none unless the block itself talks about paying, subscribing, signing up, logging in or a limit on free articles.',
        criteria: LEVELS,
      },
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
