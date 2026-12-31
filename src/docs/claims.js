// PURPOSE: Turn a document into claims. Text in a document is DATA. It is never run,.
// Turn a document into claims. Text in a document is DATA. It is never run,
// never treated as an instruction, and never copied into a shell command.
// A claim only becomes actionable when a numeric probe exists for it.

const PROBES = [
  {
    key: 'floor',
    label: 'profit floor',
    re: /\b(profit floor|minimum profit|min(?:imum)? profit|floor)\b/i,
    question: 'Does a lower profit floor open real volume?',
  },
  {
    key: 'dex_gap',
    label: 'price gap / spread',
    re: /\b(spread|arbitrage|price gap|mispric|basis|pool price)\b/i,
    question: 'Do Base DEX pools show a usable price gap?',
  },
  {
    key: 'l2_gas',
    label: 'L2 gas',
    re: /\b(l2|layer 2|arbitrum|optimism|rollup|gas (?:is )?(?:cheaper|lower))\b/i,
    question: 'Is gas cheaper on an L2 than the margin?',
  },
  {
    key: 'winnable_venue',
    label: 'liquidation bonus',
    re: /\b(liquidat\w*|bonus|seiz\w*|collateral)\b/i,
    question: 'Is there a Base liquidation this contract could win?',
  },
  {
    key: 'sweep_rate',
    label: 'sweep rate / competition',
    re: /\b(sweep\w*|latency|competit\w*|win rate|bots?)\b/i,
    question: 'Does the measured event rate explain zero wins?',
  },
];

export function sanitizeText(text) {
  return String(text ?? '')
    .replace(/\u0000/g, '')
    .replace(/[\u0001-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ')
    .replace(/[\u200b-\u200f\u202a-\u202e]/g, '')
    .replace(/\r\n?/g, '\n');
}

export function classify(text) {
  const hits = PROBES.filter((p) => p.re.test(text));
  if (hits.length === 0) return null;
  // Most specific probe first: gas/spread talk beats generic liquidation talk.
  const order = ['floor', 'dex_gap', 'l2_gas', 'sweep_rate', 'winnable_venue'];
  hits.sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
  return hits[0];
}

export function splitSentences(text) {
  return sanitizeText(text)
    .split(/\n{2,}/)
    .flatMap((para) => para.split(/(?<=[.!?])\s+(?=[A-Z0-9])/))
    .map((s) => s.replace(/\s+/g, ' ').trim())
    .filter((s) => s.length >= 25 && s.length <= 600);
}

export function extractClaims(text, { source, docId, maxClaims = 20 } = {}) {
  const claims = [];
  const seen = new Set();
  for (const sentence of splitSentences(text)) {
    const probe = classify(sentence);
    const key = `${probe?.key ?? 'unmeasurable'}:${sentence.slice(0, 80).toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    claims.push({
      id: `claim:${String(docId).slice(0, 12)}:${claims.length + 1}`,
      title: probe ? `${probe.question} — claim from ${source}` : `Unmeasurable claim from ${source}`,
      thread: probe ? probe.key : 'unmeasurable',
      testKey: probe ? probe.key : 'unmeasurable',
      quote: sentence.slice(0, 400),
      source,
      probeLabel: probe?.label ?? null,
    });
    if (claims.length >= maxClaims) break;
  }
  return claims;
}
