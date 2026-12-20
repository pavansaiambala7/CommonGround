/** Findings about the product. A finding never stops the scenario: other checks go on. */
export interface Violation {
  requirement: string;
  /** Short name of the rule that noticed it. */
  rule: string;
  /** What is wrong for the person, in one plain sentence. */
  sentence: string;
  expected: string;
  observed: string;
  /** Person and device, or "API", "record". */
  who: string;
  /** Milliseconds since the start of the test. */
  atMs: number;
  /** How many times the same thing was seen. */
  times: number;
  screenshot?: string;
}

export interface Finding {
  requirement: string;
  rule: string;
  sentence: string;
  expected: string;
  observed: string;
  who: string;
  /** Same key = same finding. Default: rule + who. */
  key?: string;
}

/** Thrown when a person could not do something. Already written down; the next step may go on. */
export class Blocked extends Error {
  override name = 'Blocked';
}

export class Ledger {
  readonly violations: Violation[] = [];
  private byKey = new Map<string, Violation>();
  private shots: Promise<void>[] = [];
  /** Set by the scenario: takes a picture of one person's screen. */
  shoot: ((who: string, name: string) => Promise<string | undefined>) | undefined;

  constructor(readonly startedAt: number) {}

  add(f: Finding): Violation {
    const key = f.key ?? `${f.rule}|${f.who}`;
    const old = this.byKey.get(key);
    if (old) {
      old.times++;
      return old;
    }
    const { key: _k, ...rest } = f;
    const v: Violation = { ...rest, atMs: Date.now() - this.startedAt, times: 1 };
    this.byKey.set(key, v);
    this.violations.push(v);
    if (this.shoot && this.violations.length <= 12) {
      const name = `violation-${this.violations.length}`;
      this.shots.push(
        this.shoot(f.who, name)
          .then((p) => {
            if (p) v.screenshot = p;
          })
          .catch(() => undefined),
      );
    }
    return v;
  }

  /** A single check: writes a violation when `ok` is false. Returns `ok`. */
  check(ok: boolean, f: Finding): boolean {
    if (!ok) this.add(f);
    return ok;
  }

  async settle(): Promise<void> {
    await Promise.all(this.shots);
  }
}
