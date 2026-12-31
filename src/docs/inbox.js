// PURPOSE: Inbox watcher. Any new Markdown, text or PDF placed in the inbox folder is.
// Inbox watcher. Any new Markdown, text or PDF placed in the inbox folder is
// read once (content hash), turned into testable claims, and added to the
// ranked backlog with its source named. Files are never executed.

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { extractText, SUPPORTED_EXTENSIONS } from './extract.js';
import { extractClaims, sanitizeText } from './claims.js';
import { nowIso } from '../db.js';

export function listInboxFiles(dir) {
  let entries = [];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out = [];
  for (const e of entries) {
    if (e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      out.push(...listInboxFiles(p));
      continue;
    }
    if (!e.isFile()) continue;
    if (!SUPPORTED_EXTENSIONS.includes(path.extname(e.name).toLowerCase())) continue;
    out.push(p);
  }
  return out.sort();
}

export function ingestInbox(ctx) {
  const cfg = ctx.config;
  let ingested = 0;
  let claimsAdded = 0;
  const files = listInboxFiles(cfg.inboxDir);
  for (const file of files) {
    let buf;
    try {
      const stat = fs.statSync(file);
      if (stat.size > cfg.docMaxBytes) {
        ctx.log('warn', `skip ${path.basename(file)}: ${stat.size} bytes > limit`);
        continue;
      }
      buf = fs.readFileSync(file);
    } catch (err) {
      ctx.log('warn', `read ${file}: ${err.message}`);
      continue;
    }
    const id = crypto.createHash('sha256').update(buf).digest('hex');
    const known = ctx.db.prepare('SELECT id FROM docs WHERE id = ?').get(id);
    if (known) continue;

    const name = path.basename(file);
    let text = '';
    let note = null;
    try {
      text = sanitizeText(extractText(buf, name)).slice(0, cfg.docMaxTextChars);
    } catch (err) {
      note = `extract failed: ${err.message}`;
    }
    if (!text.trim()) note = note ?? 'no text found (scanned PDF or binary content)';

    const claims = text.trim()
      ? extractClaims(text, { source: name, docId: id, maxClaims: cfg.docMaxClaims })
      : [];

    ctx.db.prepare('INSERT INTO docs (id, path, name, bytes, chars, claims_found, ingested_at, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, file, name, buf.length, text.length, claims.length, nowIso(ctx.now), note);

    for (const claim of claims) {
      const exists = ctx.db.prepare('SELECT id FROM hypotheses WHERE id = ?').get(claim.id);
      if (exists) continue;
      ctx.db.prepare(`INSERT INTO hypotheses (id, title, thread, kind, test_key, priority, status, source, quote, claim_json, created_at, updated_at)
        VALUES (?, ?, ?, 'claim', ?, ?, 'open', ?, ?, ?, ?, ?)`).run(
        claim.id, claim.title, claim.thread, claim.testKey, 45, name, claim.quote,
        JSON.stringify({ probe: claim.probeLabel }), nowIso(ctx.now), nowIso(ctx.now),
      );
      claimsAdded += 1;
    }
    ingested += 1;
    ctx.log('info', `doc ${name}: ${claims.length} claims (${text.length} chars)${note ? ` — ${note}` : ''}`);
  }
  return { ingested, claimsAdded, files: files.length };
}
