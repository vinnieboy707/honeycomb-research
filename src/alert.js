// PURPOSE: Free ntfy alert. Best effort: a failed alert never stops the loop, and the.
// Free ntfy alert. Best effort: a failed alert never stops the loop, and the
// topic is never printed to the log.

import { nowIso } from './db.js';

export async function sendAlert(ctx, { title, body, priority = 'default', tags = ['honeycomb'] }) {
  const cfg = ctx.config;
  if (!cfg.alertsEnabled) {
    ctx.db.prepare('INSERT INTO alerts (at, title, body, ok, response) VALUES (?, ?, ?, 0, ?)')
      .run(nowIso(ctx.now), title, body, 'alerts disabled');
    return { ok: false, reason: 'alerts disabled' };
  }
  try {
    const res = await ctx.fetchImpl(`${cfg.ntfyUrl}/${cfg.ntfyTopic}`, {
      method: 'POST',
      headers: {
        Title: title.replace(/[^\x20-\x7e]/g, ' ').slice(0, 120),
        Priority: priority,
        Tags: tags.join(','),
      },
      body,
      signal: AbortSignal.timeout(10_000),
    });
    const text = await res.text();
    ctx.db.prepare('INSERT INTO alerts (at, title, body, ok, response) VALUES (?, ?, ?, ?, ?)')
      .run(nowIso(ctx.now), title, body, res.ok ? 1 : 0, `${res.status} ${text.slice(0, 200)}`);
    return { ok: res.ok, status: res.status };
  } catch (err) {
    ctx.db.prepare('INSERT INTO alerts (at, title, body, ok, response) VALUES (?, ?, ?, 0, ?)')
      .run(nowIso(ctx.now), title, body, String(err.message).slice(0, 200));
    ctx.log('warn', `alert failed: ${err.message}`);
    return { ok: false, reason: err.message };
  }
}
