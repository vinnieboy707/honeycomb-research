// PURPOSE: Text extraction for the inbox: Markdown, plain text and PDF.
// Text extraction for the inbox: Markdown, plain text and PDF.
// PDFs are read with a small, local extractor: inflate text streams and pull
// the strings out of Tj/TJ operators. A scanned PDF yields no text, and the
// caller records that fact instead of inventing claims.

import zlib from 'node:zlib';

function unescapePdfString(s) {
  let out = '';
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (ch !== '\\') {
      out += ch;
      continue;
    }
    const next = s[i + 1];
    if (next === undefined) break;
    if (next === 'n') { out += '\n'; i += 1; } else if (next === 'r') { out += '\r'; i += 1; } else if (next === 't') { out += '\t'; i += 1; } else if (next === 'b') { out += '\b'; i += 1; } else if (next === 'f') { out += '\f'; i += 1; } else if (next === '(' || next === ')' || next === '\\') { out += next; i += 1; } else if (/[0-7]/.test(next)) {
      const oct = s.slice(i + 1, i + 4).match(/^[0-7]{1,3}/)[0];
      out += String.fromCharCode(Number.parseInt(oct, 8));
      i += oct.length;
    } else {
      out += next;
      i += 1;
    }
  }
  return out;
}

function textFromContentStream(content) {
  const parts = [];
  const re = /\((?:\\.|[^\\()])*\)|<[0-9A-Fa-f\s]+>/g;
  let m;
  while ((m = re.exec(content)) !== null) {
    const token = m[0];
    if (token.startsWith('(')) {
      parts.push(unescapePdfString(token.slice(1, -1)));
    } else {
      const hex = token.slice(1, -1).replace(/\s+/g, '');
      if (hex.length % 2 !== 0) continue;
      const bytes = Buffer.from(hex, 'hex');
      if (bytes.length >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
        let s = '';
        for (let i = 2; i + 1 < bytes.length; i += 2) s += String.fromCharCode(bytes.readUInt16BE(i));
        parts.push(s);
      } else {
        parts.push(bytes.toString('latin1'));
      }
    }
    if (/(T\*|Td|TD|TL)\s*$/.test(content.slice(Math.max(0, m.index - 12), m.index))) parts.push('\n');
  }
  return parts.join(' ');
}

export function pdfToText(buf) {
  const raw = Buffer.from(buf);
  const latin = raw.toString('latin1');
  const streams = [];
  const re = /stream\r?\n?/g;
  let m;
  while ((m = re.exec(latin)) !== null) {
    const start = m.index + m[0].length;
    const end = latin.indexOf('endstream', start);
    if (end < 0) break;
    streams.push(latin.slice(start, end));
    re.lastIndex = end + 9;
  }
  const texts = [];
  for (const chunk of streams) {
    const bytes = Buffer.from(chunk, 'latin1');
    let content = null;
    try {
      content = zlib.inflateSync(bytes).toString('latin1');
    } catch {
      content = null;
    }
    if (content === null) {
      // uncompressed content stream
      if (/(\(|<)[^]*?(Tj|TJ)/.test(chunk)) content = chunk;
      else continue;
    }
    if (!/(Tj|TJ)/.test(content)) continue;
    texts.push(textFromContentStream(content));
  }
  return texts.join('\n').replace(/[ \t]{2,}/g, ' ').trim();
}

export function extractText(buffer, name) {
  const lower = String(name).toLowerCase();
  if (lower.endsWith('.pdf')) return pdfToText(buffer);
  return Buffer.from(buffer).toString('utf8');
}

export const SUPPORTED_EXTENSIONS = ['.md', '.markdown', '.txt', '.pdf', '.text', '.rst'];
