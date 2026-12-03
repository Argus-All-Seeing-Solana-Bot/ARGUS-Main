// Runs every suite and writes TEST_RESULTS.md with the real output.
//   node scripts/test-report.ts
import { spawnSync } from 'node:child_process';
import { writeFileSync, readFileSync, existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(import.meta.dirname, '..');
const run = (cmd: string, args: string[]) => {
  const t0 = Date.now();
  const r = spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8', env: { ...process.env, FORCE_COLOR: '0', NO_COLOR: '1' }, maxBuffer: 64 * 1024 * 1024 });
  return { code: r.status ?? 1, out: `${r.stdout}${r.stderr}`.replace(/\x1b\[[0-9;]*m/g, ''), secs: ((Date.now() - t0) / 1000).toFixed(1) };
};

const typecheck = run('npm', ['run', '--silent', 'typecheck']);
const suites = readdirSync(join(ROOT, 'test'))
  .filter((name) => name.endsWith('.test.ts'))
  .sort()
  .map((name) => join('test', name));
const unit = run(process.execPath, ['--test', '--test-reporter=spec', ...suites]);
const smoke = run(process.execPath, ['scripts/smoke.ts']);
const demo = run(process.execPath, ['demos/run.ts']);

const tail = (s: string, re: RegExp) => s.split('\n').filter((l) => re.test(l)).join('\n');
const unitSummary = tail(unit.out, /^ℹ (tests|pass|fail|duration)/);
const unitLines = tail(unit.out, /^\s*(✔|✖)/);
const evalReport = existsSync(join(ROOT, 'eval/results.json')) ? (JSON.parse(readFileSync(join(ROOT, 'eval/results.json'), 'utf8')) as { metrics: Record<string, unknown> }).metrics : null;

const ok = (c: number) => (c === 0 ? 'PASS' : 'FAIL');
const md = `# Test results

Run on ${new Date().toISOString().slice(0, 16).replace('T', ' ')} UTC, Node ${process.version}, ${process.platform}/${process.arch}. Regenerate with \`node scripts/test-report.ts\`.

| Suite | Command | Result | Time |
|---|---|---|---|
| Typecheck (API + extension) | \`npm run typecheck\` | ${ok(typecheck.code)} | ${typecheck.secs}s |
| Unit + integration (no network) | \`npm test\` | ${ok(unit.code)} | ${unit.secs}s |
| Chrome smoke test (built extension in Chrome for Testing, recorded providers) | \`npm run smoke\` | ${ok(smoke.code)} | ${smoke.secs}s |
| Demos on real X posts (recorded providers) | \`npm run demo\` | ${ok(demo.code)} | ${demo.secs}s |
| Held-out evaluation | \`npm run eval\` | see [eval/REPORT.md](eval/REPORT.md)${evalReport ? ` (n=${evalReport.sampleSize})` : ''} | |

## Unit and integration tests

\`\`\`
${unitSummary}
\`\`\`

\`\`\`
${unitLines}
\`\`\`

## Chrome smoke test

\`\`\`
${tail(smoke.out, /^(PASS|FAIL|All smoke|\d+ smoke|Built)/)}
\`\`\`

Screenshots: \`test-results/smoke/\`.

## Demos

\`\`\`
${demo.out.trim().split('\n').filter((l) => !/^\s*$/.test(l)).join('\n')}
\`\`\`

${typecheck.code ? `## Typecheck output\n\n\`\`\`\n${typecheck.out}\n\`\`\`\n` : ''}`;
writeFileSync(join(ROOT, 'TEST_RESULTS.md'), md);
console.log(md.split('## Unit')[0]);
process.exit([typecheck, unit, smoke, demo].some((r) => r.code) ? 1 : 0);
