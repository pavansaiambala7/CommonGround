// Reads .matrix/ and writes the measured part of docs/RESULTS.md, plus the evidence it links to.
// Text outside the two markers is written by a person and kept.
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const OUT = '.matrix';
const START = '<!-- measured: start -->';
const END = '<!-- measured: end -->';

const runs = readFileSync(join(OUT, 'key.tsv'), 'utf8').trim().split('\n').map((line) => {
  const [n, what, suite, at] = line.split('\t');
  const file = join(OUT, `run-${n}`, 'report.json');
  return { n, what, suite, at, report: existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : undefined };
});
const bugs = readFileSync('docs/BUGS.md', 'utf8').split('\n').filter((l) => /^\| B\d\d \| \d/.test(l)).map((l) => {
  const c = l.split('|').map((x) => x.trim());
  return { id: c[1], level: c[2], category: c[3] };
});

const min = (ms) => (ms < 90_000 ? `${Math.round(ms / 1000)} s` : `${(ms / 60_000).toFixed(1)} min`);
/** The newest run of this kind that was finished. */
const last = (what, suite) => runs.filter((r) => r.what === what && r.suite === suite && r.report).at(-1);

/** First violation, and how long after the start of the run it was seen. */
function first(report) {
  let before = 0;
  for (const s of report.results) {
    const v = [...s.violations].sort((a, b) => a.atMs - b.atMs)[0];
    if (v) return { v, at: before + v.atMs, scenario: s.title };
    before += s.durationMs;
  }
}

rmSync('docs/evidence', { recursive: true, force: true });
function keep(id, run) {
  const dir = `docs/evidence/${id}-${run.suite}`;
  mkdirSync(dir, { recursive: true });
  // Traces are large and stay in .matrix/; the page and the screenshots are enough to follow what happened.
  cpSync(join(OUT, `run-${run.n}`), dir, { recursive: true, filter: (p) => !p.endsWith('.zip') });
  return `evidence/${id}-${run.suite}/index.html`;
}

const rows = [];
let caught = 0;
for (const b of bugs) {
  const full = last(b.id, 'full');
  const soak = last(b.id, 'soak');
  const hits = [full, soak].filter((r) => r?.report.violationCount);
  const ran = [full, soak].filter(Boolean);
  if (!ran.length) {
    rows.push(`| ${b.id} | ${b.level} | ${b.category} | not run | | | |`);
    continue;
  }
  if (!hits.length) {
    const broken = ran.reduce((s, r) => s + r.report.problemCount, 0);
    rows.push(`| ${b.id} | ${b.level} | ${b.category} | **NO** | ${broken ? `${broken} test system problems, which do not count` : ''} | | ${keep(b.id, ran[0]) && `[report](evidence/${b.id}-${ran[0].suite}/index.html)`} |`);
    continue;
  }
  caught++;
  const f = first(hits[0].report);
  const others = new Set(hits.flatMap((r) => r.report.violations.map((v) => `${r.suite}: ${v.rule}`)));
  others.delete(`${hits[0].suite}: ${f.v.rule}`);
  const by = `**${f.v.rule}** (${f.v.requirement}) in “${f.scenario}”. ${f.v.sentence}${others.size ? `<br>Also noticed by: ${[...others].join(', ')}` : ''}`;
  rows.push(`| ${b.id} | ${b.level} | ${b.category} | ${hits.map((r) => r.suite).join(' + ')} | ${by.replace(/\|/g, '/')} | ${min(f.at)}${hits[0].suite === 'soak' ? ' into the soak' : ''} | ${hits.map((r) => `[${r.suite}](${keep(b.id, r)})`).join(', ')} |`);
}

const clean = runs.filter((r) => r.what === 'clean' && r.report);
const all = runs.filter((r) => r.report);
const avg = (suite) => {
  const l = all.filter((r) => r.suite === suite);
  return l.length ? min(l.reduce((s, r) => s + r.report.durationMs, 0) / l.length) : 'not run';
};
const measured = `${START}
_Written by \`scripts/bug-matrix-table.mjs\` from the runs of ${runs[0]?.at.slice(0, 10)} to ${runs.at(-1)?.at.slice(0, 10)}. Do not edit by hand._

**Caught: ${caught} of ${bugs.length}. False alarms in clean runs: ${clean.reduce((s, r) => s + r.report.violationCount, 0)}.**

## Clean runs (no bug on)

| Run | Suite | Result | Violations | Test system problems | Scenarios | Looks at screens | Time |
|---|---|---|---|---|---|---|---|
${clean.map((r) => `| ${r.n} | ${r.suite} | ${r.report.verdict} | ${r.report.violationCount} | ${r.report.problemCount} | ${r.report.scenarios} | ${r.report.looks} | ${min(r.report.durationMs)} |`).join('\n')}

## One run per bug

"Caught" needs a violation of a requirement. A crash or a timeout of the testing system does not count.
"Time" is from the start of the run to the moment the violation was seen.

| Bug | Level | Category | Caught by | First noticed by | Time | Evidence |
|---|---|---|---|---|---|---|
${rows.join('\n')}

## Run time and cost

| | |
|---|---|
| Full suite, average | ${avg('full')} |
| Soak, average | ${avg('soak')} |
| Runs | ${all.length} |
| Model calls | 0. Nothing in these two suites calls a model |
${END}`;

const FILE = 'docs/RESULTS.md';
const old = existsSync(FILE) ? readFileSync(FILE, 'utf8') : `# Results: what the testing system catches\n\n${START}\n${END}\n`;
const a = old.indexOf(START);
const z = old.indexOf(END);
if (a < 0 || z < 0) throw new Error(`${FILE} has lost its markers`);
writeFileSync(FILE, old.slice(0, a) + measured + old.slice(z + END.length));
console.log(`${FILE}: ${caught} of ${bugs.length} caught`);
