/**
 * The testing system must not know about defects that were put in on purpose, and must not use product code.
 * Only protocol/src/freshness.ts (the thresholds) may be imported. Run: node --test guard.test.ts
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { test } from 'node:test';

const ROOT = import.meta.dirname;
const SKIP = new Set(['node_modules', '.cache', 'report', 'test-results', 'package-lock.json', 'clips.json', 'guard.test.ts']);

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (SKIP.has(e.name)) return [];
    const p = join(dir, e.name);
    return e.isDirectory() ? files(p) : [p];
  });
}

const FORBIDDEN: [string, RegExp][] = [
  ['a switch for defects', /bug[_-]?flags?/i],
  ['the file with the switches', /\.env\.bugs/i],
  ['the list of defects', /BUGS\.md/i],
  ['the script that switches defects', /bug\.sh/i],
  ['the settings object of the page', /__config/],
  ['the number of a known defect', /["'`]B\d{2}["'`]/],
];

const all = files(ROOT);

test('nothing refers to defects that were put in on purpose', () => {
  for (const f of all) {
    const text = readFileSync(f, 'utf8');
    for (const [what, re] of FORBIDDEN) assert.ok(!re.test(text), `${relative(ROOT, f)} mentions ${what}: ${re.exec(text)?.[0]}`);
  }
});

test('no product code is imported, except the freshness thresholds', () => {
  const allowed = resolve(ROOT, '../protocol/src/freshness.ts');
  for (const f of all.filter((x) => /\.(ts|mts|js|mjs)$/.test(x))) {
    const text = readFileSync(f, 'utf8');
    for (const m of text.matchAll(/(?:from\s*|import\s*\(?\s*|require\s*\(\s*)["'`]([^"'`]+)["'`]/g)) {
      const target = m[1]!;
      assert.ok(!/^@cockpit\//.test(target), `${relative(ROOT, f)} imports the product package ${target}`);
      if (!target.startsWith('.') && !/^([A-Za-z]:|\/|file:)/.test(target)) continue;
      const path = resolve(join(f, '..'), target);
      assert.ok(!relative(ROOT, path).startsWith('..') || path === allowed, `${relative(ROOT, f)} imports product code: ${target}`);
    }
  }
});

test('the guard looks at something', () => {
  assert.ok(all.length > 10);
});
