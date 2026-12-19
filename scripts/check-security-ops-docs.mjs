#!/usr/bin/env node
/**
 * scripts/check-security-ops-docs.mjs
 *
 * Verifies docs/security.md and docs/incident-response.md against the
 * repository (#1522, #1524). See scripts/lib/security-ops-docs.mjs.
 *
 * Usage: node scripts/check-security-ops-docs.mjs [--repo-root <path>] [--json[=<file>]]
 * Exit codes: 0 every documented control/prerequisite is backed, linked or an owned gap; 1 otherwise.
 */
import { appendFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkSecurityOpsDocs } from './lib/security-ops-docs.mjs';

const args = process.argv.slice(2);
const rootIndex = args.indexOf('--repo-root');
const repoRoot =
  rootIndex >= 0 && args[rootIndex + 1]
    ? resolve(process.cwd(), args[rootIndex + 1])
    : resolve(dirname(fileURLToPath(import.meta.url)), '..');
const jsonArg = args.find((a) => a === '--json' || a.startsWith('--json='));

const result = checkSecurityOpsDocs(repoRoot);
const { findings, summary: s } = result;
const where = (f) => (f.line ? `${f.file}:${f.line}` : f.file);

if (jsonArg === '--json') {
  console.log(JSON.stringify(result, null, 2));
} else {
  if (jsonArg) writeFileSync(jsonArg.slice('--json='.length), JSON.stringify(result, null, 2));
  for (const f of findings) console.error(`  ✗ [${f.rule}] ${where(f)} ${f.message}`);
  console.log(
    `Security ops docs: ${s.securityControls} security controls (${s.securityGaps} owned gaps), ` +
      `${s.prerequisites} incident prerequisites (${s.prerequisiteGaps} owned gaps), ` +
      `${s.scenarios} required scenarios, ${s.pathsChecked} paths.`
  );
  console.log(
    s.ok
      ? '✓ Security page and incident runbook match the repository.'
      : `\n✗ ${s.total} finding(s). See docs/runbooks/security-docs.md.`
  );
}

if (process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(
    process.env.GITHUB_STEP_SUMMARY,
    [
      '### Security page & incident runbook (`docs/security.md`, `docs/incident-response.md`)',
      '',
      `Result: ${s.ok ? '✅ pass' : '❌ fail'} · findings ${s.total} · owned gaps ${s.securityGaps + s.prerequisiteGaps}`,
      '',
      ...findings.map((f) => `- \`${where(f)}\` **${f.rule}** ${f.message}`),
      '',
    ].join('\n')
  );
}
process.exit(s.ok ? 0 : 1);
