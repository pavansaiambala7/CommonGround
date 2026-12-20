import { config } from './config';

/**
 * Deliberately injected bugs (docs/BUGS.md), switched on with scripts/bug.sh.
 * With no flags the product must behave correctly.
 */
const active = new Set(config.bugFlags.split(',').map((s) => s.trim()).filter(Boolean));

export function bug(id: string): boolean {
  return active.has(id);
}
