/**
 * Writes report.json and index.html. Keeps two things apart:
 * - findings: the product did something that a requirement forbids;
 * - problems of the test system: a crash, a timeout of ours, the stack not reachable.
 * HEALTHY means: scenarios ran, no findings and no problems.
 */
import type { FullConfig, FullResult, Reporter, TestCase, TestResult } from '@playwright/test/reporter';
import { copyFileSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import type { Violation } from '../lib/ledger.ts';

interface ScenarioReport {
  title: string;
  file: string;
  durationMs: number;
  seed: string;
  looks: number;
  violations: (Violation & { steps: string[] })[];
  problems: string[];
  trace?: string;
  shots: string[];
  steps: string[];
  conditions: string[];
}

interface Report {
  verdict: 'HEALTHY' | 'VIOLATIONS' | 'TEST SYSTEM PROBLEM';
  suite: string;
  startedAt: string;
  durationMs: number;
  seed: string;
  scenarios: number;
  looks: number;
  violationCount: number;
  problemCount: number;
  violations: (Violation & { scenario: string; seed: string; steps: string[]; trace?: string })[];
  problems: { scenario: string; text: string }[];
  results: ScenarioReport[];
}

const clean = (s: string): string =>
  // eslint-disable-next-line no-control-regex
  s.replace(/\u001b\[[0-9;]*m/g, '');
const esc = (s: unknown): string => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// A reader that goes away early (`| head`) must not break the report.
process.stdout.on('error', () => undefined);

export default class QaReporter implements Reporter {
  private dir = resolve(process.env.QA_OUT ?? 'report');
  private results: ScenarioReport[] = [];
  private started = Date.now();
  private outside: string[] = [];

  onBegin(_c: FullConfig): void {
    rmSync(this.dir, { recursive: true, force: true });
    mkdirSync(join(this.dir, 'assets'), { recursive: true });
    this.started = Date.now();
  }

  onError(e: { message?: string }): void {
    this.outside.push(clean(e.message ?? 'Unknown error'));
  }

  onStdOut(chunk: string | Buffer): void {
    if (process.env.QA_DEBUG) process.stdout.write(chunk);
  }

  private keep(path: string | undefined, name: string): string | undefined {
    if (!path || !existsSync(path)) return undefined;
    copyFileSync(path, join(this.dir, 'assets', name));
    return `assets/${name}`;
  }

  onTestEnd(test: TestCase, r: TestResult): void {
    const n = this.results.length + 1;
    const att = r.attachments.find((a) => a.name === 'evidence');
    const ev = att?.body ? (JSON.parse(att.body.toString('utf8')) as { seed: string; steps: string[]; violations: Violation[]; looks: number; finished: boolean; conditions: string[] }) : undefined;
    const problems = r.errors.map((e) => clean(e.message ?? e.value ?? 'Unknown error')).filter((m) => !m.startsWith('ProductViolations:'));
    if (r.status === 'timedOut' && !problems.some((p) => /timeout/i.test(p))) problems.push('The scenario ran out of time');
    if (r.status === 'interrupted') problems.push('The scenario was interrupted');
    if (!ev && r.status !== 'skipped' && problems.length === 0 && r.status !== 'passed') problems.push('No evidence was written');
    const trace = this.keep(r.attachments.find((a) => a.name === 'trace')?.path, `${n}-trace.zip`);
    const violations = (ev?.violations ?? []).map((v) => ({
      ...v,
      ...(v.screenshot ? { screenshot: this.keep(v.screenshot, `${n}-${basename(v.screenshot)}`) } : {}),
      steps: (ev?.steps ?? []).filter((s) => parseFloat(s) * 1000 <= v.atMs + 100),
    }));
    const res: ScenarioReport = {
      title: test.title,
      file: basename(test.location.file),
      durationMs: r.duration,
      seed: ev?.seed ?? '',
      looks: ev?.looks ?? 0,
      violations,
      problems,
      shots: violations.map((v) => v.screenshot).filter((x): x is string => Boolean(x)),
      steps: ev?.steps ?? [],
      conditions: ev?.conditions ?? [],
      ...(trace ? { trace } : {}),
    };
    this.results.push(res);
    const mark = problems.length ? 'PROBLEM' : violations.length ? 'VIOLATION' : 'ok';
    console.log(`  ${mark.padEnd(9)} ${(r.duration / 1000).toFixed(0).padStart(4)} s  ${test.title}`);
    const shown = new Map<string, number>();
    for (const v of violations) {
      const n = (shown.get(v.rule) ?? 0) + 1;
      shown.set(v.rule, n);
      if (n > 3) continue;
      console.log(`              [${v.requirement}] ${v.sentence}  (${v.who}, ${(v.atMs / 1000).toFixed(1)} s)\n                 expected: ${v.expected.slice(0, 200)}\n                 observed: ${v.observed.slice(0, 200)}`);
    }
    for (const [rule, n] of shown) if (n > 3) console.log(`              … and ${n - 3} more of rule “${rule}”`);
    if (process.env.QA_DEBUG) for (const c of res.conditions) console.log(`              . ${c}`);
    for (const p of problems) console.log(`              test system: ${p.split('\n').slice(0, 3).join(' / ').slice(0, 400)}`);
  }

  onEnd(result: FullResult): void {
    if (result.status === 'timedout') this.outside.push('The whole run ran out of time');
    if (result.status === 'interrupted') this.outside.push('The run was interrupted');
    if (this.results.length === 0) this.outside.push('No scenario ran');
    const violations = this.results.flatMap((r) => r.violations.map((v) => ({ ...v, scenario: r.title, seed: r.seed, ...(r.trace ? { trace: r.trace } : {}) })));
    const problems = [...this.outside.map((text) => ({ scenario: 'The run', text })), ...this.results.flatMap((r) => r.problems.map((text) => ({ scenario: r.title, text })))];
    const report: Report = {
      verdict: violations.length ? 'VIOLATIONS' : problems.length ? 'TEST SYSTEM PROBLEM' : 'HEALTHY',
      suite: process.env.QA_SUITE ?? 'custom',
      startedAt: new Date(this.started).toISOString(),
      durationMs: Date.now() - this.started,
      seed: process.env.QA_SEED ?? '1',
      scenarios: this.results.length,
      looks: this.results.reduce((s, r) => s + r.looks, 0),
      violationCount: violations.length,
      problemCount: problems.length,
      violations,
      problems,
      results: this.results,
    };
    writeFileSync(join(this.dir, 'report.json'), JSON.stringify(report, null, 2));
    writeFileSync(join(this.dir, 'index.html'), html(report));
    console.log(`\n  ${report.verdict}: ${report.scenarios} scenarios, ${report.looks} looks at screens, ${violations.length} violations, ${problems.length} test system problems, ${(report.durationMs / 60_000).toFixed(1)} min`);
    console.log(`  ${join(this.dir, 'index.html')}`);
  }

  printsToStdio(): boolean {
    return true;
  }
}

function card(list: Report['violations'], i: number): string {
  const v = list[0]!;
  const rest = list.slice(1);
  return `<article>
  <h3><span class="id">${esc(v.requirement)}</span> ${i}. ${esc(v.sentence)}</h3>
  <table>
    <tr><th>Expected</th><td>${esc(v.expected)}</td></tr>
    <tr><th>Observed</th><td>${esc(v.observed)}</td></tr>
    <tr><th>On screen of</th><td>${esc(v.who)}, ${(v.atMs / 1000).toFixed(1)} s after the start${v.times > 1 ? `, seen ${v.times} times` : ''}</td></tr>
    <tr><th>Scenario</th><td>${esc(v.scenario)} <small>(seed ${esc(v.seed)}, rule ${esc(v.rule)})</small></td></tr>
    ${v.trace ? `<tr><th>Trace</th><td><a href="${esc(v.trace)}">download</a>, open with <code>npx playwright show-trace</code></td></tr>` : ''}
  </table>
  ${v.screenshot ? `<a href="${esc(v.screenshot)}"><img loading="lazy" src="${esc(v.screenshot)}" alt="Screen of ${esc(v.who)}"></a>` : ''}
  <details><summary>Steps that led to it (${v.steps.length})</summary><ol>${v.steps.map((s) => `<li>${esc(s)}</li>`).join('')}</ol></details>
  ${rest.length ? `<details><summary>${rest.length} more of the same kind in this scenario</summary><ul>${rest.map((x) => `<li>${(x.atMs / 1000).toFixed(1)} s, ${esc(x.who)}: ${esc(x.sentence)} <small>expected ${esc(x.expected)}; observed ${esc(x.observed)}</small></li>`).join('')}</ul></details>` : ''}
</article>`;
}

function html(r: Report): string {
  const groups = new Map<string, Report['violations']>();
  for (const v of r.violations) {
    const k = `${v.scenario}|${v.rule}`;
    groups.set(k, [...(groups.get(k) ?? []), v]);
  }
  const byId = new Map<string, number>();
  for (const v of r.violations) byId.set(v.requirement, (byId.get(v.requirement) ?? 0) + 1);
  const colour = r.verdict === 'HEALTHY' ? '#1d6b3c' : r.verdict === 'VIOLATIONS' ? '#a3231c' : '#8a5a00';
  let i = 0;
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${r.verdict}</title><style>
body{font:15px/1.5 system-ui,sans-serif;margin:0;color:#1b1f24;background:#f5f6f8}main{max-width:980px;margin:auto;padding:0 20px 60px}
header{background:${colour};color:#fff;padding:22px 20px}header div{max-width:980px;margin:auto}h1{margin:0;font-size:30px}h2{margin:34px 0 10px}h3{margin:0 0 10px;font-size:17px}
article{background:#fff;border:1px solid #dfe3e8;border-radius:8px;padding:16px;margin:14px 0}.id{background:#1b1f24;color:#fff;border-radius:4px;padding:2px 7px;font-size:13px}
table{border-collapse:collapse;width:100%}th{text-align:left;vertical-align:top;width:120px;color:#57606a;font-weight:600}td,th{padding:4px 6px;overflow-wrap:anywhere}
img{max-height:300px;max-width:100%;border:1px solid #dfe3e8;margin:10px 0;display:block}details{margin-top:8px}summary{cursor:pointer;color:#0b57a4}small{color:#57606a}
.all td{border-top:1px solid #dfe3e8}.bad{color:#a3231c;font-weight:600}.warn{color:#8a5a00;font-weight:600}.ok{color:#1d6b3c}pre{white-space:pre-wrap;background:#fff;border:1px solid #dfe3e8;padding:10px;border-radius:6px}
</style></head><body><header><div><h1>${r.verdict}</h1>
<p>${r.violationCount} violations of the requirements, ${r.problemCount} problems of the test system. ${r.scenarios} scenarios, ${r.looks} looks at live screens, ${(r.durationMs / 60_000).toFixed(1)} minutes. Suite ${esc(r.suite)}, seed ${esc(r.seed)}, ${esc(r.startedAt)}.</p></div></header><main>
${r.violations.length ? `<h2>What is wrong for people</h2><p>${[...byId].map(([k, n]) => `<span class="id">${esc(k)}</span> × ${n}`).join(' &nbsp; ')}</p>${[...groups.values()].map((g) => card(g, ++i)).join('')}` : '<h2>No violations found</h2>'}
${r.problems.length ? `<h2>Problems of the test system</h2><p>These say nothing about the product. While there are any, the result is not complete.</p>${r.problems.map((p) => `<article><h3>${esc(p.scenario)}</h3><pre>${esc(p.text.slice(0, 3000))}</pre></article>`).join('')}` : ''}
<h2>All scenarios</h2><table class="all">${r.results
    .map((s) => `<tr><td>${s.problems.length ? '<span class="warn">problem</span>' : s.violations.length ? `<span class="bad">${s.violations.length} violations</span>` : '<span class="ok">healthy</span>'}</td><td>${esc(s.title)}<details><summary>What was done (${s.steps.length})</summary><ol>${s.steps.map((x) => `<li>${esc(x)}</li>`).join('')}</ol><p><small>${s.conditions.map(esc).join('<br>')}</small></p></details></td><td>${(s.durationMs / 1000).toFixed(0)} s</td><td>${s.looks} looks</td></tr>`)
    .join('')}</table></main></body></html>`;
}
