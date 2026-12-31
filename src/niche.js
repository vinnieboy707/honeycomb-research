// PURPOSE: The stopping rule. An opportunity type clears the floor only when a measured.
// The stopping rule. An opportunity type clears the floor only when a measured
// net profit after gas stays positive, with at least 30 samples, at a size his
// caps can reach. The live pipeline uses this rule through plans.js: a plan
// survives on the same three tests, and a plan that loses is closed with the
// number that closed it.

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
