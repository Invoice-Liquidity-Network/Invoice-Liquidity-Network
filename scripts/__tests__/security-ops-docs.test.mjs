import { test, describe, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { RULES, checkSecurityOpsDocs, codeBlocks } from '../lib/security-ops-docs.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..');
const OWNER = '@org/team';

const securityPage = (rows) => `# Security

<!-- controls:begin -->
| ID | Control | Status | Evidence | Owner |
|---|---|---|---|---|
${rows.join('\n')}
<!-- controls:end -->
`;
const SEC_ROWS = [
  `| SEC-D1 | Channel | external | [GH](https://example.com/x) | ${OWNER} |`,
  `| SEC-P1 | Pause | enforced | \`packages/upgrade-tests/pause.test.ts#paused\` | ${OWNER} |`,
  `| SEC-U1 | Upgrade | gap | — | ${OWNER} |`,
];

const SCENARIOS = `### Scenario G: Chain Halt
**Prerequisites**: IR-1
### Scenario H: Indexer Gap
**Prerequisites**: IR-1
### Scenario I: Oracle Outage
**Prerequisites**: IR-1
### Scenario J: Contract Pause
**Prerequisites**: IR-1, IR-2
`;
const incident = ({ scenarios = SCENARIOS, rows = IR_ROWS, code = '' } = {}) => `# Incident
${scenarios}
${code}
<!-- prerequisites:begin -->
| ID | Scenario | Prerequisite | Status | Evidence | Owner |
|---|---|---|---|---|---|
${rows.join('\n')}
<!-- prerequisites:end -->
`;
const IR_ROWS = [
  `| IR-1 | G | RPC fallbacks | enforced | \`indexer/src/rpc.ts#RPC_FALLBACK_URLS\`, \`indexer/tests/rpc.test.ts\` | ${OWNER} |`,
  `| IR-2 | J | Pause alert | gap | — | ${OWNER} |`,
];

let root;
function write(rel, content) {
  const full = join(root, rel);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
}
const rules = () => checkSecurityOpsDocs(root).findings.map((f) => f.rule);

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'iln-secops-'));
  write('packages/upgrade-tests/pause.test.ts', "it('paused')");
  write('indexer/src/rpc.ts', "// RPC_FALLBACK_URLS\napp.get('/health')");
  write('indexer/tests/rpc.test.ts', 'test');
  write('docs/security.md', securityPage(SEC_ROWS));
  write('docs/incident-response.md', incident());
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe('success', () => {
  test('consistent docs pass and are counted', () => {
    const { findings, summary } = checkSecurityOpsDocs(root);
    assert.deepEqual(findings, []);
    assert.equal(summary.securityControls, 3);
    assert.equal(summary.prerequisiteGaps, 1);
    assert.equal(summary.scenarios, 4);
  });

  test('the real repository passes (regression guard)', () => {
    const { findings, summary } = checkSecurityOpsDocs(repoRoot);
    assert.deepEqual(
      findings.map((f) => `[${f.rule}] ${f.file}:${f.line} ${f.message}`),
      []
    );
    assert.ok(summary.prerequisites >= 12);
    assert.equal(summary.scenarios, 4);
  });

  test('a documented env var and route that the services have are accepted', () => {
    write('docs/incident-response.md', incident({ code: '```bash\ncurl http://x:1/health\nexport RPC_FALLBACK_URLS=a\n```' }));
    assert.deepEqual(rules(), []);
  });
});

describe('security.md failures', () => {
  test('a topic with no row (no emergency pause coverage)', () => {
    write('docs/security.md', securityPage([SEC_ROWS[0], SEC_ROWS[2]]));
    assert.deepEqual(rules(), [RULES.TOPIC]);
  });

  test('enforced control whose evidence file or anchor is gone, or has no test', () => {
    write('packages/upgrade-tests/pause.test.ts', 'nothing');
    assert.deepEqual(rules(), [RULES.ANCHOR_MISSING]);
    write('docs/security.md', securityPage([
      SEC_ROWS[0],
      `| SEC-P1 | Pause | enforced | \`indexer/src/rpc.ts\` | ${OWNER} |`,
      SEC_ROWS[2],
    ]));
    assert.deepEqual(rules(), [RULES.NO_PROOF]);
  });

  test('external without link, gap claiming evidence, gap without owner, duplicate id', () => {
    write('docs/security.md', securityPage([
      '| SEC-D1 | Channel | external | the GitHub setting | ' + OWNER + ' |',
      '| SEC-P1 | Pause | gap | `indexer/src/rpc.ts` | ' + OWNER + ' |',
      '| SEC-U1 | Upgrade | gap | — | nobody |',
      '| SEC-U1 | Upgrade again | gap | — | ' + OWNER + ' |',
    ]));
    assert.deepEqual(rules(), [RULES.EXTERNAL, RULES.GAP, RULES.GAP, RULES.TABLE]);
  });

  test('missing table and a dead link in prose', () => {
    write('docs/security.md', '# Security\nSee [x](./gone.md).\n');
    assert.deepEqual(rules(), [RULES.TABLE, RULES.TOPIC, RULES.TOPIC, RULES.TOPIC, RULES.DEAD_PATH]);
  });
});

describe('incident-response.md failures', () => {
  test('a required scenario removed', () => {
    write('docs/incident-response.md', incident({ scenarios: SCENARIOS.replace('Contract Pause', 'Something Else') }));
    assert.deepEqual(rules(), [RULES.SCENARIO]);
  });

  test('a scenario citing a prerequisite that is not in the table', () => {
    write('docs/incident-response.md', incident({ scenarios: SCENARIOS.replace('IR-1, IR-2', 'IR-1, IR-9') }));
    assert.deepEqual(rules(), [RULES.PREREQ]);
  });

  test('the original defect: invented admin secret and purge route', () => {
    write(
      'docs/incident-response.md',
      incident({
        code: '```bash\ncurl -X POST http://localhost:3010/v1/admin/purge-cache -H "Authorization: Bearer ${ORACLE_ADMIN_SECRET}"\n```',
      })
    );
    assert.deepEqual(rules(), [RULES.ENV, RULES.ROUTE]);
  });

  test('frontend flags and <PLACEHOLDER> values are not treated as service settings', () => {
    write('docs/incident-response.md', incident({ code: '```env\nNEXT_PUBLIC_ORACLE_ENABLED=false\nnpm deprecate x@<BAD_VERSION>\n```' }));
    assert.deepEqual(rules(), []);
  });

  test('prerequisite evidence that disappeared', () => {
    rmSync(join(root, 'indexer/tests/rpc.test.ts'));
    // reported by the table check and, independently, as a dead path in prose
    assert.deepEqual(rules(), [RULES.EVIDENCE_MISSING, RULES.DEAD_PATH]);
  });
});

describe('parsers', () => {
  test('codeBlocks returns only fenced content with line numbers', () => {
    assert.deepEqual(codeBlocks('a\n```\nb\n```\nc'), [{ text: 'b', line: 3 }]);
  });
});
