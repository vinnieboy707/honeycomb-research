// The measurement rule, enforced in code.
// Every number the report prints must carry four things:
//   n       how many samples back it
//   window  the block or time window the samples cover
//   source  where the samples came from
//   bound   the spread around the number (p10..p90, min..max, or a stated bound)
// A number without all four is refused here, and the report prints the refusal
// instead of the number.

export const REQUIRED = ['n', 'window', 'source', 'bound'];

function empty(v) {
  if (v === undefined || v === null) return true;
  if (typeof v === 'string') return v.trim() === '';
  if (typeof v === 'number') return !Number.isFinite(v);
  if (Array.isArray(v)) return v.length === 0;
  return false;
}

export function measured(input) {
  const missing = REQUIRED.filter((k) => empty(input?.[k]));
  if (missing.length > 0) {
    return {
      ok: false,
      refused: `refused: ${input?.name ?? 'number'} has no ${missing.join(', ')}`,
      missing,
      value: input?.value ?? null,
      unit: input?.unit ?? null,
    };
  }
  return { ok: true, ...input };
}

export function show(m, format = (x) => String(x)) {
  if (!m || m.ok !== true) return m?.refused ?? 'refused: no number';
  const v = format(m.value);
  return `${v} (n=${m.n}, ${m.window}, ${m.source}, ${m.bound})`;
}

export function short(m, format = (x) => String(x)) {
  return m && m.ok ? format(m.value) : 'refused';
}
