/**
 * scripts/lib/security-ops-docs.mjs
 *
 * Executable checks for docs/security.md (#1522) and docs/incident-response.md
 * (#1524), in the same style as scripts/lib/security-docs.mjs.
 *
 * Both documents described controls that did not exist: an oracle purge route
 * with an admin secret, a notifications circuit-breaker endpoint, an indexer
 * alert file, a `lastLedger` health field. This module checks:
 *
 *   - docs/security.md: a controls table (enforced / external / gap) that
 *     covers disclosure channels, emergency pause and upgrades;
 *   - docs/incident-response.md: a prerequisites table with the same rules,
 *     the four required scenarios (chain halt, oracle outage, indexer gap,
 *     contract pause), each citing prerequisites that exist, and that every
 *     environment variable and HTTP route used in a code block exists in the
 *     services (NEXT_PUBLIC_* flags belong to the frontend repository);
 *   - every repository path either document mentions exists.
 *
 * Dependency-free. Findings are { rule, file, line, message }.
 */

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { extractTable, mentionedPaths, parseEvidence } from './security-docs.mjs';

export const RULES = {
  TABLE: 'table-format',
  EVIDENCE_MISSING: 'evidence-missing',
  ANCHOR_MISSING: 'anchor-missing',
  NO_PROOF: 'no-test-or-workflow',
  EXTERNAL: 'external-without-link',
  GAP: 'gap-without-owner',
  TOPIC: 'topic-uncovered',
  SCENARIO: 'scenario-missing',
  PREREQ: 'unknown-prerequisite',
  ENV: 'unknown-env-var',
  ROUTE: 'unknown-route',
  DEAD_PATH: 'dead-path',
};

export const SECURITY_PAGE = 'docs/security.md';
export const INCIDENT_RUNBOOK = 'docs/incident-response.md';

/** security.md must cover each topic with at least one row id of this prefix. */
export const SECURITY_TOPICS = [
  { prefix: 'SEC-D', name: 'disclosure channels' },
  { prefix: 'SEC-P', name: 'emergency pause' },
  { prefix: 'SEC-U', name: 'upgrades' },
];

/** incident-response.md must carry a scenario heading for each. */
export const INCIDENT_SCENARIOS = [
  { pattern: /^###\s+Scenario\s+\w+:\s+Chain Halt/m, name: 'chain halt' },
  { pattern: /^###\s+Scenario\s+\w+:\s+Oracle Outage/m, name: 'oracle outage' },
  { pattern: /^###\s+Scenario\s+\w+:\s+Indexer Gap/m, name: 'indexer gap' },
  { pattern: /^###\s+Scenario\s+\w+:\s+Contract Pause/m, name: 'contract pause' },
];

const SERVICE_DIRS = ['indexer/src', 'oracle-service/src', 'notifications/src', 'packages/sdk/src', 'scripts'];
const EXTERNAL_ENV_PREFIXES = ['NEXT_PUBLIC_'];
const OWNER = /@[A-Za-z0-9-]+\/[A-Za-z0-9-]+/;
const STATUSES = new Set(['enforced', 'external', 'gap']);

const isProof = (path) =>
  /\.test\.(m?[jt]sx?|cjs)$/.test(path) ||
  /(^|\/)(__tests__|tests)\//.test(path) ||
  /^\.github\/workflows\//.test(path);

function fileText(root, path) {
  const full = join(root, path);
  return existsSync(full) && statSync(full).isFile() ? readFileSync(full, 'utf8') : null;
}

function walk(dir, out = []) {
  if (!existsSync(dir)) return out;
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist' || name === '__tests__') continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, out);
    else if (/\.(ts|mjs|js|json|ya?ml|sh)$/.test(name) && !/\.test\./.test(name)) out.push(full);
  }
  return out;
}

/** Concatenated non-test service source, for env var and route existence. */
export function serviceSource(root) {
  const parts = [];
  for (const dir of SERVICE_DIRS) for (const f of walk(join(root, dir))) parts.push(readFileSync(f, 'utf8'));
  for (const f of ['docker-compose.yml']) {
    const text = fileText(root, f);
    if (text) parts.push(text);
  }
  return parts.join('\n');
}

/** Content of fenced code blocks, with 1-based line numbers. */
export function codeBlocks(markdown) {
  const lines = [];
  let inCode = false;
  markdown.split('\n').forEach((line, i) => {
    if (/^\s*```/.test(line)) {
      inCode = !inCode;
      return;
    }
    if (inCode) lines.push({ text: line, line: i + 1 });
  });
  return lines;
}

function checkEvidence(root, doc, row, refs, report) {
  for (const { path, anchor } of refs) {
    const text = fileText(root, path);
    if (text === null) {
      report(RULES.EVIDENCE_MISSING, doc, row.line, `${path} does not exist`);
    } else if (anchor && !text.includes(anchor)) {
      report(RULES.ANCHOR_MISSING, doc, row.line, `${path} does not contain "${anchor}"`);
    }
  }
}

/**
 * Shared control-table check. Row shape: ID | description | status | evidence | owner,
 * where `status` is enforced, external or gap (the semantics of threat-model §7).
 */
export function checkControlTable(root, doc, markdown, name, idPattern, report) {
  const table = extractTable(markdown, name);
  if (!table) {
    report(RULES.TABLE, doc, 0, `${name} table markers not found`);
    return { ids: new Set(), rows: 0, gaps: 0 };
  }
  const ids = new Set();
  let gaps = 0;
  for (const row of table.rows) {
    const cells = row.cells;
    const offset = cells.length === 6 ? 1 : 0; // incident table has a Scenario column
    const [id, , status, evidence, owner] = [cells[0], cells[1 + offset], cells[2 + offset], cells[3 + offset], cells[4 + offset]];
    if (![5, 6].includes(cells.length) || !idPattern.test(id ?? '')) {
      report(RULES.TABLE, doc, row.line, `malformed row: ${row.raw.slice(0, 80)}`);
      continue;
    }
    if (ids.has(id)) report(RULES.TABLE, doc, row.line, `${id} is listed twice`);
    ids.add(id);
    if (!STATUSES.has(status)) {
      report(RULES.TABLE, doc, row.line, `${id}: status must be enforced, external or gap — got "${status}"`);
      continue;
    }
    if (!OWNER.test(owner ?? '')) report(RULES.GAP, doc, row.line, `${id}: an owner (@org/team) is required`);
    const refs = parseEvidence(evidence);
    if (status === 'enforced') {
      if (refs.length === 0) report(RULES.EVIDENCE_MISSING, doc, row.line, `${id}: enforced but cites no evidence`);
      else if (!refs.some((r) => isProof(r.path))) {
        report(RULES.NO_PROOF, doc, row.line, `${id}: enforced but no test or CI workflow is cited`);
      }
      checkEvidence(root, doc, row, refs, report);
    } else if (status === 'external') {
      if (!/\]\(https:\/\/[^)]+\)/.test(evidence)) {
        report(RULES.EXTERNAL, doc, row.line, `${id}: external controls must link to where they live`);
      }
      checkEvidence(root, doc, row, refs, report);
    } else {
      gaps += 1;
      if (refs.length > 0) report(RULES.GAP, doc, row.line, `${id}: a gap cannot claim evidence`);
    }
  }
  return { ids, rows: table.rows.length, gaps };
}

function checkPaths(root, doc, markdown, report) {
  let n = 0;
  for (const ref of mentionedPaths(markdown, doc)) {
    n += 1;
    if (!existsSync(join(root, ref.path))) {
      report(RULES.DEAD_PATH, doc, ref.line, `${ref.raw} → ${ref.path} does not exist`);
    }
  }
  return n;
}

export function checkSecurityPage(root, report) {
  const markdown = fileText(root, SECURITY_PAGE);
  if (markdown === null) {
    report(RULES.TABLE, SECURITY_PAGE, 0, 'docs/security.md not found');
    return { rows: 0, gaps: 0, paths: 0 };
  }
  const result = checkControlTable(root, SECURITY_PAGE, markdown, 'controls', /^SEC-[DPU]\d+$/, report);
  for (const topic of SECURITY_TOPICS) {
    if (![...result.ids].some((id) => id.startsWith(topic.prefix))) {
      report(RULES.TOPIC, SECURITY_PAGE, 0, `no control row covers ${topic.name} (${topic.prefix}*)`);
    }
  }
  return { ...result, paths: checkPaths(root, SECURITY_PAGE, markdown, report) };
}

export function checkIncidentRunbook(root, report) {
  const doc = INCIDENT_RUNBOOK;
  const markdown = fileText(root, doc);
  if (markdown === null) {
    report(RULES.TABLE, doc, 0, 'docs/incident-response.md not found');
    return { rows: 0, gaps: 0, paths: 0, scenarios: 0 };
  }
  const result = checkControlTable(root, doc, markdown, 'prerequisites', /^IR-\d+$/, report);

  let scenarios = 0;
  for (const s of INCIDENT_SCENARIOS) {
    if (s.pattern.test(markdown)) scenarios += 1;
    else report(RULES.SCENARIO, doc, 0, `no scenario heading for ${s.name}`);
  }
  // Every "Prerequisites: IR-1, IR-2" citation must point at a real row.
  markdown.split('\n').forEach((line, i) => {
    const m = /^\*\*Prerequisites\*\*:\s*(.+)$/.exec(line);
    if (!m) return;
    const cited = [...m[1].matchAll(/IR-\d+/g)].map((x) => x[0]);
    if (cited.length === 0) report(RULES.PREREQ, doc, i + 1, 'scenario cites no prerequisite');
    for (const id of cited) {
      if (!result.ids.has(id)) report(RULES.PREREQ, doc, i + 1, `${id} is not in the prerequisites table`);
    }
  });

  // Commands must use settings and routes the services actually have.
  const source = serviceSource(root);
  const seen = new Set();
  for (const { text, line } of codeBlocks(markdown)) {
    for (const m of text.matchAll(/(<)?\b([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)\b/g)) {
      if (m[1]) continue; // <PLACEHOLDER> is an operator-supplied value, not a setting
      const name = m[2];
      if (seen.has(`e:${name}`) || EXTERNAL_ENV_PREFIXES.some((p) => name.startsWith(p))) continue;
      seen.add(`e:${name}`);
      if (!source.includes(name)) report(RULES.ENV, doc, line, `${name} is not used by any service`);
    }
    for (const m of text.matchAll(/https?:\/\/[^\s"'/]+(\/[A-Za-z0-9_./-]*)/g)) {
      const route = m[1].replace(/\/$/, '');
      if (!route || seen.has(`r:${route}`)) continue;
      seen.add(`r:${route}`);
      if (!source.includes(`'${route}'`) && !source.includes(`"${route}"`) && !source.includes(`\`${route}\``)) {
        report(RULES.ROUTE, doc, line, `${route} is not a route in any service`);
      }
    }
  }
  return { ...result, scenarios, paths: checkPaths(root, doc, markdown, report) };
}

export function checkSecurityOpsDocs(root) {
  const findings = [];
  const report = (rule, file, line, message) => findings.push({ rule, file, line, message });
  const sec = checkSecurityPage(root, report);
  const inc = checkIncidentRunbook(root, report);
  const byRule = {};
  for (const f of findings) byRule[f.rule] = (byRule[f.rule] ?? 0) + 1;
  return {
    findings,
    summary: {
      ok: findings.length === 0,
      total: findings.length,
      byRule,
      securityControls: sec.rows,
      securityGaps: sec.gaps,
      prerequisites: inc.rows,
      prerequisiteGaps: inc.gaps,
      scenarios: inc.scenarios,
      pathsChecked: sec.paths + inc.paths,
    },
  };
}
