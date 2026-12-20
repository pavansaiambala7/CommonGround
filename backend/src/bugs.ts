/**
 * Deliberately injected bugs (docs/BUGS.md), switched on with scripts/bug.sh.
 * With BUG_FLAGS empty the product must behave correctly.
 */
const active = new Set((process.env.BUG_FLAGS ?? '').split(',').map((s) => s.trim()).filter(Boolean));

export function bug(id: string): boolean {
  return active.has(id);
}
