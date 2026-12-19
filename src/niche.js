// A library stopping rule, tested in test/niche.test.js.
// It is not called by the live loop: nothing in src/ imports evaluateNiche
// (checked 2026-12-19). It returns ok only when a measured net profit after
// gas is positive, with at least caps.minSamples samples, a measured
// opportunity rate above zero, and a position no larger than caps.positionUsd. The loop's own rule is in
// src/plans.js (evaluatePlans: samples >= minSamples and median net > 0); it
// has no position-size test, so CAP_POSITION_USD is not enforced anywhere today.

export function evaluateNiche({ key, name, netPerOpUsd, samples, opsPerMonth, positionUsd, caps }) {
  const problems = [];
  if (!(samples >= caps.minSamples)) problems.push(`samples ${samples} < ${caps.minSamples}`);
  if (!Number.isFinite(netPerOpUsd) || netPerOpUsd <= 0) problems.push(`net per op ${netPerOpUsd} is not positive`);
  if (!(positionUsd <= caps.positionUsd)) problems.push(`size $${positionUsd} above cap $${caps.positionUsd}`);
  if (!Number.isFinite(opsPerMonth) || opsPerMonth <= 0) problems.push('no measured opportunity rate');
  const ok = problems.length === 0;
  const usdPerMonth = ok ? netPerOpUsd * opsPerMonth : 0;
  return { ok, problems, key, name, netPerOpUsd, samples, opsPerMonth, positionUsd, usdPerMonth: Math.round(usdPerMonth * 100) / 100 };
}
