// Who should take over, and which steps. Used by the web app and the widget. No AI.

/** Can this teammate take work, how much compared to the others, and why. */
export function capacity(m) {
  if (m.outOfUsage) return { ready: false, weight: 0, why: 'out of usage' };
  if (m.usage) {
    const left = Math.max(0, 100 - m.usage.pct);
    return { ready: true, weight: Math.max(5, left), why: `${left}% of their 5-hour limit left` };
  }
  return { ready: true, weight: 50, why: m.working ? 'agent open' : m.online ? 'online' : 'away' };
}
/** Everyone who still has usage; everyone if nobody has. */
export function whoCanHelp(members) {
  const ready = members.filter((m) => capacity(m).ready);
  return ready.length ? ready : members;
}
export const openSteps = (todos) => (todos ?? []).filter((t) => t.status !== 'completed').map((t) => String(t.content));

/** Give each person a run of neighbouring steps, so related steps stay together. More usage left means more steps. */
export function splitPlan(steps, members) {
  const weights = members.map((m) => capacity(m).weight || 1);
  const total = weights.reduce((a, b) => a + b, 0);
  let sum = 0;
  let from = 0;
  return members.map((m, i) => {
    sum += weights[i];
    const to = Math.ceil((steps.length * sum) / total);
    const part = steps.slice(from, to).join('; ').slice(0, 1000);
    from = to;
    return { member: m.id, part };
  });
}
