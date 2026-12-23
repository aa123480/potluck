'use strict';
// Prints what the widget would show, without opening a window: `npm run check`
const { ClaudeData } = require('../src/main/claudeData');

const data = new ClaudeData();
const t0 = Date.now();
const snap = data.refresh();
const ms = Date.now() - t0;

const fmt = (n) => (n >= 1e6 ? (n / 1e6).toFixed(1) + 'M' : n >= 1e3 ? (n / 1e3).toFixed(1) + 'k' : String(Math.round(n)));
const u = snap.usage;
console.log(`Claude dir: ${snap.claudeDir} (found: ${snap.found}), scanned in ${ms} ms`);
if (u.block) {
  const left = Math.max(0, u.block.end - Date.now());
  console.log(
    `5h window: ${fmt(u.block.tokens)} tokens, $${u.block.cost.toFixed(2)} API value, ` +
      `resets in ${Math.floor(left / 3600e3)}h ${Math.floor((left % 3600e3) / 60e3)}m, ` +
      `${Math.round(u.percent * 100)}% of ${u.budgetMode} budget (${fmt(u.budgetTokens)})`,
  );
} else console.log('5h window: no activity');
console.log(`Today: ${fmt(u.today.tokens)} tokens, $${u.today.cost.toFixed(2)}`);
console.log(`7 days: ${fmt(u.week.tokens)} tokens, $${u.week.cost.toFixed(2)}`);
console.log('\nSessions:');
for (const s of snap.sessions) {
  console.log(`  [${s.status}] ${s.name}  (${s.project}, ${s.model})  ${s.progress.done}/${s.progress.total}`);
  if (s.progress.current) console.log(`      now: ${s.progress.current}`);
  if (s.activity) console.log(`      last: ${s.activity}`);
}
