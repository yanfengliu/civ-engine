import { BundleIntegrityError, BundleRangeError } from './session-errors.js';

export function assertIntegerTick(tick: number): void {
  // Reject NaN/fractional up front: the engine's tick discipline is
  // non-negative integers, and the range/failure/continuity checks below all
  // pass for NaN (every comparison is false) — without this a NaN/2.5 tick
  // would fold to a made-up state instead of erroring (full-review 2026-06-13 M5).
  if (!Number.isInteger(tick)) {
    throw new BundleRangeError(
      `tick ${tick} must be a non-negative integer`,
      { code: 'tick_not_integer', requested: Number.isFinite(tick) ? tick : null },
    );
  }
}

/**
 * Assert that `ticks` contiguously covers `(fromTick, toTick]` — every tick in
 * that half-open-below range has a `SessionTickEntry`. A gap means the bundle
 * body was truncated past the recorder's rolling-buffer capacity, or tampered;
 * replaying forward (SessionReplayer.openAt) or folding diffs (snapshotAtTick)
 * over the gap would silently yield WRONG state, so both callers fail fast here
 * with a coded `missing_tick_entries` error instead (full-review 2026-07-10 M1).
 * No-op for a healthy bundle. Failed ticks are handled by the callers' separate
 * `replay_across_failure` guard, which runs before this.
 */
export function assertContiguousTickEntries(
  ticks: readonly { tick: number }[],
  fromTick: number,
  toTick: number,
  present: ReadonlySet<number> = new Set(ticks.map((te) => te.tick)),
): void {
  const missing: number[] = [];
  for (let t = fromTick + 1; t <= toTick; t++) {
    if (!present.has(t)) missing.push(t);
  }
  if (missing.length === 0) return;
  throw new BundleIntegrityError(
    `bundle body is gapped: tick entries missing in (${fromTick}, ${toTick}] ` +
      `(truncated past the recorder's capacity, or tampered): ` +
      `${missing.slice(0, 10).join(', ')}${missing.length > 10 ? ', …' : ''}`,
    { code: 'missing_tick_entries', missing: missing.slice(0, 50), fromSnapshotTick: fromTick, requested: toTick },
  );
}
