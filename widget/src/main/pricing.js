'use strict';

// USD per million tokens. cw5m / cw1h = cache writes with the 5-minute / 1-hour TTL.
// These are Anthropic API list prices; for Pro/Max subscribers the widget labels
// the result as "API value" — what the same usage would cost on the API.
const PRICES = {
  'claude-fable-5-2': { in: 8, out: 40, cr: 0.2, cw5m: 10, cw1h: 16 },
  'claude-mythos-5-2': { in: 8, out: 40, cr: 0.2, cw5m: 10, cw1h: 16 },
  'claude-fable-5-1': { in: 10, out: 50, cr: 1, cw5m: 12.5, cw1h: 20 },
  'claude-fable-5': { in: 10, out: 50, cr: 1, cw5m: 12.5, cw1h: 20 },
  'claude-opus-5-5': { in: 4, out: 20, cr: 0.2, cw5m: 5, cw1h: 8 },
  'claude-opus-5': { in: 5, out: 25, cr: 0.5, cw5m: 6.25, cw1h: 10 },
  'claude-opus-4-8': { in: 5, out: 25, cr: 0.5, cw5m: 6.25, cw1h: 10 },
  'claude-opus-4-7': { in: 5, out: 25, cr: 0.5, cw5m: 6.25, cw1h: 10 },
  'claude-opus-4-6': { in: 5, out: 25, cr: 0.5, cw5m: 6.25, cw1h: 10 },
  'claude-sonnet-5-5': { in: 2, out: 10, cr: 0.1, cw5m: 2.5, cw1h: 4 },
  'claude-sonnet-5': { in: 2, out: 10, cr: 0.2, cw5m: 2.5, cw1h: 4 },
  'claude-sonnet-4-6': { in: 3, out: 15, cr: 0.3, cw5m: 3.75, cw1h: 6 },
  'claude-haiku-5-5': { in: 0.1, out: 0.5, cr: 0.01, cw5m: 0.125, cw1h: 0.2 },
  'claude-haiku-4-5': { in: 1, out: 5, cr: 0.1, cw5m: 1.25, cw1h: 2 },
};

// Fallbacks by family when an exact model id is unknown (older or newer models).
const FAMILY = [
  [/fable|mythos/, 'claude-fable-5-2'],
  [/opus/, 'claude-opus-5-5'],
  [/sonnet/, 'claude-sonnet-5-5'],
  [/haiku/, 'claude-haiku-5-5'],
];

const WEB_SEARCH_PER_REQUEST = 0.01;

function priceFor(model) {
  if (!model) return null;
  const id = model.replace(/\[.*\]$/, '').replace(/-\d{8}$/, '');
  if (PRICES[id]) return PRICES[id];
  for (const [re, key] of FAMILY) if (re.test(id)) return PRICES[key];
  return null;
}

/** Cost in USD for one usage record (see claudeData.js for the record shape). */
function costOf(rec) {
  const p = priceFor(rec.model);
  if (!p) return 0;
  const m = 1e-6;
  let usd =
    rec.input * p.in * m +
    rec.output * p.out * m +
    rec.cacheRead * p.cr * m +
    rec.cacheWrite5m * p.cw5m * m +
    rec.cacheWrite1h * p.cw1h * m;
  if (rec.fast) usd *= 2;
  usd += (rec.webSearches || 0) * WEB_SEARCH_PER_REQUEST;
  return usd;
}

/** Short display name, e.g. "claude-opus-5-5" -> "Opus 5.5". */
function prettyModel(model) {
  if (!model) return 'Unknown';
  const m = model.replace(/\[.*\]$/, '').match(/claude-([a-z]+)-(\d+)(?:-(\d+))?/);
  if (!m) return model;
  const fam = m[1][0].toUpperCase() + m[1].slice(1);
  return m[3] && m[3].length <= 2 ? `${fam} ${m[2]}.${m[3]}` : `${fam} ${m[2]}`;
}

module.exports = { costOf, priceFor, prettyModel };
