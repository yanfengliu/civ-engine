import { BundleIntegrityError, BundleRangeError } from './session-errors.js';
import { replayableUpperBound, type SessionBundle } from './session-bundle.js';

// An index silently replaces an earlier row at the same tick. Validate the
// supplied evidence before indexing it or folding any of its diffs. Keep
// the unpublished tail of incomplete recordings outside the replay horizon.
export function validateTimeline<E, C, D>(bundle: SessionBundle<E, C, D>): Set<number> {
  const { metadata: md, initialSnapshot, snapshots, ticks } = bundle;
  const start = md.startTick;
  const end = replayableUpperBound(md);
  if (!Number.isSafeInteger(start) || start < 0 || !Number.isSafeInteger(end) || end < start) {
    throw new BundleIntegrityError('invalid replay tick bounds', { code: 'invalid_tick_bounds' });
  }
  function fail(tick: number, code: string, detail: string): never {
    throw new BundleIntegrityError(`tick ${tick}: ${detail}`, { code, tick: Number.isSafeInteger(tick) ? tick : null });
  }
  // Live MemorySink exports before 1.1.4 left endTick at the start.
  // The last checkpoint is the reliable horizon. Later rows still exist.
  const limited = md.incomplete || md.endTick < md.persistedEndTick;
  if (initialSnapshot.tick !== start) {
    fail(start, 'checkpoint_tick_mismatch', 'initial checkpoint tick disagrees with the start tick');
  }
  const checkpoints = new Set<number>([start]);
  // The scenario adapter emits a terminal row even when it ran zero steps.
  const emptyScenario = md.sourceKind === 'scenario' && end === start && snapshots.length === 1;
  for (const { tick, snapshot } of snapshots) {
    if (limited && tick > end) continue;
    if (checkpoints.has(tick) && !emptyScenario) {
      fail(tick, 'duplicate_checkpoint', 'duplicate checkpoint');
    }
    if (!Number.isSafeInteger(tick) || tick < start || tick > end) {
      fail(tick, 'checkpoint_outside_recording', 'checkpoint outside the recording');
    }
    if (snapshot?.tick !== tick) {
      fail(tick, 'checkpoint_tick_mismatch', 'checkpoint tick disagrees with the snapshot');
    }
    checkpoints.add(tick);
  }
  const present = new Set<number>();
  for (const { tick, diff, events } of ticks) {
    if (limited && tick > end) continue;
    if (!Number.isSafeInteger(tick) || tick <= start || tick > end) {
      fail(tick, 'tick_outside_recording', 'tick entry outside the recording');
    }
    if (present.has(tick)) fail(tick, 'duplicate_tick_entry', 'duplicate tick entry');
    if (diff?.tick !== tick) fail(tick, 'diff_tick_mismatch', 'tick entry disagrees with the diff');
    if (!Array.isArray(events)) fail(tick, 'missing_tick_events', 'tick entry lacks an events array');
    present.add(tick);
  }
  return present;
}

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
    // Only the first 50 gaps are reported, even with a corrupt, enormous end tick.
    if (missing.length === 50) break;
  }
  if (missing.length === 0) return;
  throw new BundleIntegrityError(
    `bundle body is gapped: tick entries missing in (${fromTick}, ${toTick}] ` +
      `(truncated past the recorder's capacity, or tampered): ` +
      `${missing.slice(0, 10).join(', ')}${missing.length > 10 ? ', …' : ''}`,
    { code: 'missing_tick_entries', missing: missing.slice(0, 50), fromSnapshotTick: fromTick, requested: toTick },
  );
}
