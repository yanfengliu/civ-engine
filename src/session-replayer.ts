import { advanceOneTick } from './playtest-advance.js';
import { compareTickDiff } from './session-replay-diff.js';
import { submitReplayCommands } from './session-replay-commands.js';
import type { JsonValue } from './json.js';
import type {
  EntityRef,
  Marker,
  MarkerKind,
  RecordedCommand,
  SessionBundle,
  SessionMetadata,
  SessionSnapshotEntry,
  SessionTickEntry,
} from './session-bundle.js';
import {
  BundleIntegrityError,
  BundleRangeError,
  BundleVersionError,
} from './session-errors.js';
import type { SessionSource } from './session-sink.js';
import { replayableUpperBound } from './session-bundle.js';
import { deepEqualOrdered, deepEqualWithPath } from './session-deep-equal.js';
import { ENGINE_VERSION } from './version.js';
import type { CommandExecutionResult, ComponentRegistry, World } from './world.js';
import type { WorldSnapshot } from './serializer.js';
import { createForkBuilder, type ForkBuilder } from './session-fork.js';
import { compareRegistration } from './session-registration.js';
import { assertContiguousTickEntries, assertIntegerTick, validateTimeline } from './session-continuity.js';
import { describeSelfCheckCoverage } from './session-self-check-coverage.js';
import { validateBundleMarkers } from './session-replayer-markers.js';
import { assertBundleShape, assertFactoryContract } from './session-replayer-guards.js';
import type {
  EventDivergence,
  ExecutionDivergence,
  MarkerValidationResult,
  ReplayerConfig,
  SelfCheckOptions,
  SelfCheckResult,
  StateDivergence,
  SubmissionDivergence,
  TickDiffDivergence,
} from './session-replayer-types.js';

export type {
  EventDivergence,
  ExecutionDivergence,
  MarkerValidationResult,
  ReplayerConfig,
  SelfCheckOptions,
  SelfCheckResult,
  SelfCheckCoverage,
  SelfCheckRange,
  SelfCheckUncoveredRange,
  SkippedSegment,
  StateDivergence,
  SubmissionDivergence,
  TickDiffDivergence,
} from './session-replayer-types.js';

/**
 * Loads a `SessionBundle` (or `SessionSource`) and exposes replay /
 * inspection / verification primitives per spec §9. Determinism contract
 * enforcement is via `selfCheck()` (state / events / submissions / executions); the
 * `worldFactory` is part of the contract per ADR 4.
 */
export class SessionReplayer<
  TEventMap extends Record<keyof TEventMap, unknown> = Record<string, never>,
  TCommandMap extends Record<keyof TCommandMap, unknown> = Record<string, never>,
  TDebug = JsonValue,
  // Appended after TDebug (non-breaking) so worldFactory / openAt carry the
  // game's component+state registry instead of erasing it (recorder-generics).
  TComponents extends ComponentRegistry = Record<string, unknown>,
  TState extends Record<string, unknown> = Record<string, unknown>,
> {
  private readonly _bundle: SessionBundle<TEventMap, TCommandMap, TDebug>;
  private readonly _config: ReplayerConfig<TEventMap, TCommandMap, TComponents, TState>;
  // Pre-grouped per-tick indices for O(1) lookup during replay/selfCheck.
  // Iter-2 code review M1: previously filter/find over the full bundle once
  // per replayed tick → O(N·T) per segment, blocking spec §13.2 throughput
  // target on long captures.
  private readonly _commandsByTick: Map<number, Array<typeof this._bundle.commands[number]>>;
  private readonly _ticksByTick: Map<number, SessionTickEntry<TEventMap, TDebug>>;
  private readonly _executionsByTick: Map<number, typeof this._bundle.executions>;

  private constructor(
    bundle: SessionBundle<TEventMap, TCommandMap, TDebug>,
    config: ReplayerConfig<TEventMap, TCommandMap, TComponents, TState>,
  ) {
    this._bundle = bundle;
    this._config = config;
    this._verifyVersionCompat();
    validateTimeline(bundle);
    // Build per-tick indices once at construction. Commands are sorted by
    // sequence within a tick to preserve ordering for replay; events and
    // executions retain bundle order (already monotonic per tick).
    this._commandsByTick = new Map();
    for (const cmd of bundle.commands) {
      const list = this._commandsByTick.get(cmd.submissionTick);
      if (list) list.push(cmd);
      else this._commandsByTick.set(cmd.submissionTick, [cmd]);
    }
    for (const list of this._commandsByTick.values()) {
      list.sort((a, b) => a.sequence - b.sequence);
    }
    this._ticksByTick = new Map();
    for (const tickEntry of bundle.ticks) {
      this._ticksByTick.set(tickEntry.tick, tickEntry);
    }
    this._executionsByTick = new Map();
    for (const exec of bundle.executions) {
      const list = this._executionsByTick.get(exec.tick);
      if (list) list.push(exec);
      else this._executionsByTick.set(exec.tick, [exec]);
    }
  }

  /**
   * The single factory-invocation path (registration-manifest objective):
   * both `openAt` and `_checkSegment` construct replay worlds here, and the
   * recorded registration manifest — when present and not skipped — is
   * verified on EVERY construction, before any stepping.
   */
  private _constructReplayWorld(snapshot: WorldSnapshot): World<TEventMap, TCommandMap, TComponents, TState> {
    const world = this._config.worldFactory(snapshot);
    const recorded = this._bundle.metadata.registration;
    if (recorded && this._config.skipRegistrationCheck !== true) {
      const details = compareRegistration(recorded, world, snapshot);
      if (details) {
        throw new BundleIntegrityError(
          'worldFactory registration mismatch: the factory does not reproduce the recorded registration (see details; pass skipRegistrationCheck: true for deliberately instrumented replay)',
          details,
        );
      }
    }
    // Factory-contract guards (error-quality audit 1.0.1) — see
    // session-replayer-guards for the silent-failure history.
    assertFactoryContract(world, snapshot);
    return world;
  }

  static fromBundle<
    TEventMap extends Record<keyof TEventMap, unknown>,
    TCommandMap extends Record<keyof TCommandMap, unknown>,
    TDebug,
    TComponents extends ComponentRegistry = Record<string, unknown>,
    TState extends Record<string, unknown> = Record<string, unknown>,
  >(
    bundle: SessionBundle<TEventMap, TCommandMap, TDebug>,
    config: ReplayerConfig<TEventMap, TCommandMap, TComponents, TState>,
  ): SessionReplayer<TEventMap, TCommandMap, TDebug, TComponents, TState> {
    return new SessionReplayer(bundle, config);
  }

  static fromSource<
    TEventMap extends Record<keyof TEventMap, unknown>,
    TCommandMap extends Record<keyof TCommandMap, unknown>,
    TDebug,
    TComponents extends ComponentRegistry = Record<string, unknown>,
    TState extends Record<string, unknown> = Record<string, unknown>,
  >(
    source: SessionSource,
    config: ReplayerConfig<TEventMap, TCommandMap, TComponents, TState>,
  ): SessionReplayer<TEventMap, TCommandMap, TDebug, TComponents, TState> {
    const bundle = source.toBundle() as unknown as SessionBundle<TEventMap, TCommandMap, TDebug>;
    return new SessionReplayer(bundle, config);
  }

  get metadata(): SessionMetadata { return this._bundle.metadata; }
  get markerCount(): number { return this._bundle.markers.length; }

  markers(): Marker[] { return this._bundle.markers.slice(); }
  markersAt(tick: number): Marker[] { return this._bundle.markers.filter((m) => m.tick === tick); }
  markersOfKind(kind: MarkerKind): Marker[] { return this._bundle.markers.filter((m) => m.kind === kind); }

  markersByEntity(ref: EntityRef): Marker[] {
    return this._bundle.markers.filter(
      (m) => m.refs?.entities?.some((e) => e.id === ref.id && e.generation === ref.generation),
    );
  }

  markersByEntityId(id: number): Marker[] {
    return this._bundle.markers.filter((m) => m.refs?.entities?.some((e) => e.id === id));
  }

  snapshotTicks(): number[] {
    const all = [
      this._bundle.metadata.startTick,
      ...this._bundle.snapshots.map((s) => s.tick),
    ];
    return all.sort((a, b) => a - b);
  }

  ticks(): number[] { return this._bundle.ticks.map((t) => t.tick); }

  /** Begin a counterfactual fork at `targetTick`. See DESIGN.md (v4) §4 +
   *  PLAN.md Step 2. Eagerly calls `openAt(targetTick)` so `.snapshot()` works
   *  pre-`run()`. Inherits openAt's preconditions. */
  forkAt(targetTick: number): ForkBuilder<TEventMap, TCommandMap> {
    const world = this.openAt(targetTick);
    const cmdsAtTarget = this._commandsByTick.get(targetTick) ?? [];
    const sourceCommandsAtTargetTick = new Map<number, RecordedCommand<TCommandMap>>();
    for (const rc of cmdsAtTarget) sourceCommandsAtTargetTick.set(rc.sequence, rc);
    return createForkBuilder<TEventMap, TCommandMap>({
      // ForkBuilder stays default-generic (recorder-generics scope) — drop the typed world here; runtime-identical.
      world: world as unknown as World<TEventMap, TCommandMap>,
      sourceBundle: this._bundle as unknown as SessionBundle<TEventMap, TCommandMap>,
      sourceCommandsAtTargetTick,
      advance: this._config.advance ? () => advanceOneTick(world, () => this._config.advance!(world)) : undefined,
      targetTick,
    });
  }

  openAt(targetTick: number): World<TEventMap, TCommandMap, TComponents, TState> {
    assertIntegerTick(targetTick);
    const md = this._bundle.metadata;
    const upper = replayableUpperBound(md);
    if (targetTick < md.startTick) {
      throw new BundleRangeError(
        `tick ${targetTick} below startTick ${md.startTick}`,
        { code: 'too_low', requested: targetTick, startTick: md.startTick },
      );
    }
    if (targetTick > upper) {
      throw new BundleRangeError(
        `tick ${targetTick} above upper bound ${upper}` +
          (md.incomplete ? ' (incomplete bundle uses persistedEndTick)' : ''),
        { code: 'too_high', requested: targetTick, upper, incomplete: md.incomplete ?? false },
      );
    }
    if (md.failedTicks?.some((ft) => targetTick >= ft)) {
      throw new BundleIntegrityError(
        `replay across a recorded TickFailure is out of scope: openAt a tick below the first failure (failedTicks in details), or inspect the terminal state directly — v6 snapshots carry the failure and World.deserialize(snapshot, undefined, { restorePoison: true }) restores it`,
        { code: 'replay_across_failure', failedTicks: md.failedTicks, requested: targetTick },
      );
    }
    if (targetTick > md.startTick && this._bundle.commands.length === 0) {
      throw new BundleIntegrityError(
        'bundle has no command payloads; replay forward is impossible (the bundle was recorded without payload capture or its commands were stripped). To read recorded state at a snapshot tick, use snapshotAtTick(bundle, tick) or the source\'s readSnapshot(tick) — openAt cannot reach any tick above startTick without command payloads.',
        { code: 'no_replay_payloads', requested: targetTick },
      );
    }

    // Build normalized snapshot list.
    const all: SessionSnapshotEntry[] = [
      { tick: md.startTick, snapshot: this._bundle.initialSnapshot },
      ...this._bundle.snapshots,
    ];
    let start: SessionSnapshotEntry = all[0];
    for (const s of all) {
      if (s.tick <= targetTick && s.tick >= start.tick) start = s;
    }

    // A truncated (rolling-buffer scenario) or tampered body can miss tick
    // entries in the replay range; replaying over the gap silently yields wrong
    // state, so fail fast (full-review 2026-07-10 M1).
    assertContiguousTickEntries(this._bundle.ticks, start.tick, targetTick);

    const world = this._constructReplayWorld(start.snapshot);

    for (let t = start.tick; t < targetTick; t++) {
      submitReplayCommands(world, t, this._commandsByTick.get(t));
      if (this._config.advance) advanceOneTick(world, () => this._config.advance!(world));
      else world.step();
    }
    return world;
  }

  stateAtTick(tick: number): WorldSnapshot {
    return this.openAt(tick).serialize();
  }

  tickEntriesBetween(fromTick: number, toTick: number): SessionTickEntry<TEventMap, TDebug>[] {
    assertIntegerTick(fromTick);
    assertIntegerTick(toTick);
    const md = this._bundle.metadata;
    // Shared reachable-upper-bound rule (persistedEndTick for incomplete
    // bundles; max(endTick, persistedEndTick) recovers a legacy understated
    // endTick for complete ones). Iter-1 code review fix + aoe2-feedback 2026-06-13.
    const upper = replayableUpperBound(md);
    if (fromTick < md.startTick || toTick > upper || fromTick > toTick) {
      throw new BundleRangeError(
        `tick range [${fromTick}, ${toTick}] outside [${md.startTick}, ${upper}] or inverted`,
        { code: 'range_invalid', fromTick, toTick, startTick: md.startTick, upper, incomplete: md.incomplete ?? false },
      );
    }
    return this._bundle.ticks.filter((e) => e.tick >= fromTick && e.tick <= toTick);
  }

  selfCheck(options: SelfCheckOptions = {}): SelfCheckResult {
    const checkState = options.checkState ?? true;
    const checkEvents = options.checkEvents ?? true;
    const checkExecutions = options.checkExecutions ?? true;
    const checkSubmissions = options.checkSubmissions ?? checkExecutions;
    const checkTickDiffs = options.checkTickDiffs ?? false;
    const md = this._bundle.metadata;
    const horizon = { fromTick: md.startTick, toTick: replayableUpperBound(md) };
    const enabledChecks = {
      state: checkState, events: checkEvents, submissions: checkSubmissions, executions: checkExecutions, tickDiffs: checkTickDiffs,
    };
    const completed: Array<{ fromTick: number; toTick: number }> = [];
    const submissionDivergences: SubmissionDivergence[] = [];
    const tickDiffDivergences: TickDiffDivergence[] = [];
    const result: SelfCheckResult = {
      ok: true, checkedSegments: 0, tickDiffDivergences,
      stateDivergences: [], eventDivergences: [], submissionDivergences, executionDivergences: [], skippedSegments: [],
    };
    if (this._bundle.commands.length === 0 && horizon.toTick > horizon.fromTick) {
      console.warn(
        `[SessionReplayer] selfCheck on bundle without command payloads is a no-op (${md.sessionId})`,
      );
      result.coverage = describeSelfCheckCoverage(horizon, enabledChecks, [], [], { noPayloads: true });
      return result;
    }
    const allSnapshots: SessionSnapshotEntry[] = [
      { tick: md.startTick, snapshot: this._bundle.initialSnapshot },
      ...this._bundle.snapshots.filter(s => s.tick > md.startTick && s.tick <= horizon.toTick),
    ].sort((a, b) => a.tick - b.tick);
    const presentTicks = new Set(this._bundle.ticks.map(entry => entry.tick));
    let stopped = false;
    for (let i = 0; i < allSnapshots.length - 1; i++) {
      const a = allSnapshots[i];
      const b = allSnapshots[i + 1];
      // A failure at b is inside (a,b]; a failure at a belongs to the preceding segment.
      if (md.failedTicks?.some(ft => ft > a.tick && ft <= b.tick)) {
        result.skippedSegments.push({ fromTick: a.tick, toTick: b.tick, reason: 'failure_in_segment' });
        continue;
      }
      assertContiguousTickEntries(this._bundle.ticks, a.tick, b.tick, presentTicks);
      const segDiv = this._checkSegment(a, b, { checkState, checkEvents, checkSubmissions, checkExecutions, checkTickDiffs });
      result.checkedSegments++;
      completed.push({ fromTick: a.tick, toTick: b.tick });
      result.stateDivergences.push(...segDiv.state);
      result.eventDivergences.push(...segDiv.events);
      submissionDivergences.push(...segDiv.submissions);
      result.executionDivergences.push(...segDiv.executions);
      for (const issue of segDiv.tickDiffs) tickDiffDivergences.push(issue);
      if (segDiv.state.length || segDiv.events.length || segDiv.submissions.length || segDiv.executions.length || segDiv.tickDiffs.length) {
        result.ok = false;
        if (options.stopOnFirstDivergence) { stopped = true; break; }
      }
    }
    result.coverage = describeSelfCheckCoverage(horizon, enabledChecks, completed, result.skippedSegments, { stopped });
    return result;
  }

  validateMarkers(): MarkerValidationResult {
    return validateBundleMarkers(this._bundle.markers, (t) => this.stateAtTick(t));
  }

  // --- internal ---

  private _checkSegment(
    a: SessionSnapshotEntry,
    b: SessionSnapshotEntry,
    flags: Required<Omit<SelfCheckOptions, 'stopOnFirstDivergence'>>,
  ): {
    state: StateDivergence[]; events: EventDivergence[]; submissions: SubmissionDivergence[];
    executions: ExecutionDivergence[]; tickDiffs: TickDiffDivergence[];
  } {
    const tickDiffs: TickDiffDivergence[] = [];
    const stateDivs: StateDivergence[] = [];
    const eventDivs: EventDivergence[] = [];
    const submissionDivs: SubmissionDivergence[] = [];
    const execDivs: ExecutionDivergence[] = [];
    const world = this._constructReplayWorld(a.snapshot);

    // Bucket replay-side executions by tick (O(1) per-tick lookup, mirroring the
    // recorded-side _executionsByTick index) instead of re-filtering the whole
    // accumulated array each tick — was O(T·E) per segment (full-review L4).
    const replayExecsByTick = new Map<number, CommandExecutionResult[]>();
    const execListener = (r: CommandExecutionResult<keyof TCommandMap>): void => {
      const exec = r as unknown as CommandExecutionResult;
      const list = replayExecsByTick.get(exec.tick);
      if (list) list.push(exec); else replayExecsByTick.set(exec.tick, [exec]);
    };
    world.onCommandExecution(execListener);

    try {
      for (let t = a.tick; t < b.tick; t++) {
        submitReplayCommands(world, t, this._commandsByTick.get(t), flags.checkSubmissions ? submissionDivs : undefined);
        if (this._config.advance) advanceOneTick(world, () => this._config.advance!(world));
        else world.step();
        if (flags.checkTickDiffs) {
          const issue = compareTickDiff(this._ticksByTick.get(t + 1)!.diff, world.getDiff());
          if (issue) tickDiffs.push(issue);
        }
        if (flags.checkEvents) {
          const expected = this._ticksByTick.get(t + 1)?.events ?? [];
          const actual = [...world.getEvents()] as Array<{ type: PropertyKey; data: unknown }>;
          if (!deepEqualOrdered(expected, actual)) {
            eventDivs.push({ tick: t + 1, expected: expected as Array<{ type: PropertyKey; data: unknown }>, actual });
          }
        }
        if (flags.checkExecutions) {
          // Compare execution streams ignoring `submissionSequence`.
          // `submissionSequence` is engine-level bookkeeping that monotonically
          // counts across the whole session. On replay starting from a
          // mid-bundle snapshot, the world's counter resets to 0 — so
          // recorded executions have higher sequences than replayed ones
          // even on a clean recording. WorldSnapshot v5 doesn't carry the
          // counter; v6 (future spec) would lift this caveat. For v1, we
          // strip submissionSequence from comparison so multi-segment
          // selfCheck doesn't false-positive. Iter-1 code review fix
          // (Opus H1; spec §13.5 CI gate).
          const stripSeq = (e: unknown): Record<string, unknown> => {
            const { submissionSequence: _drop, ...rest } = e as { submissionSequence?: number } & Record<string, unknown>;
            void _drop;
            return rest;
          };
          const expectedRaw = this._executionsByTick.get(t + 1) ?? [];
          const actualRaw = replayExecsByTick.get(t + 1) ?? [];
          const expected = expectedRaw.map(stripSeq);
          const actual = actualRaw.map(stripSeq);
          if (!deepEqualOrdered(expected, actual)) {
            execDivs.push({
              tick: t + 1,
              expected: expectedRaw as unknown as CommandExecutionResult[],
              actual: actualRaw,
            });
          }
        }
      }

      if (flags.checkState) {
        const actualB = world.serialize();
        const eq = deepEqualWithPath(actualB, b.snapshot);
        if (!eq.equal) {
          stateDivs.push({
            fromTick: a.tick, toTick: b.tick,
            expected: b.snapshot, actual: actualB,
            ...(eq.firstDifferingPath ? { firstDifferingPath: eq.firstDifferingPath } : {}),
          });
        }
      }
    } finally {
      world.offCommandExecution(execListener);
    }

    return { state: stateDivs, events: eventDivs, submissions: submissionDivs, executions: execDivs, tickDiffs };
  }

  private _verifyVersionCompat(): void {
    // Shape guard FIRST (error-quality audit 1.0.1) — see session-replayer-guards.
    // No property reads before it: fromBundle(null) must say "not a bundle".
    assertBundleShape(this._bundle);
    const md = this._bundle.metadata;

    // Schema version check before engine-version check. Iter-1 code review fix.
    if (this._bundle.schemaVersion !== 1) {
      throw new BundleVersionError(
        `unsupported bundle schemaVersion: ${this._bundle.schemaVersion} (replayer supports 1)`,
        { code: 'schema_unsupported', schemaVersion: this._bundle.schemaVersion },
      );
    }
    const bundleParts = md.engineVersion.split('.').map((p) => Number(p));
    const runtimeParts = ENGINE_VERSION.split('.').map((p) => Number(p));
    const [ba, bb] = bundleParts;
    const [ra, rb] = runtimeParts;
    if (ba !== ra) {
      throw new BundleVersionError(
        `engineVersion cross-major: bundle ${md.engineVersion} vs runtime ${ENGINE_VERSION} — bundle replay is same-major tooling; replay this bundle with a matching ${md.engineVersion.split('.')[0]}.x engine`,
        { code: 'cross_a', bundleVersion: md.engineVersion, runtimeVersion: ENGINE_VERSION },
      );
    }
    if (bb !== rb) {
      // 1.0 policy change (release review C-M3, ADR 48): under the semver
      // freeze the b-component is the ADDITIVE axis, so same-major cross-b
      // bundles WARN instead of throwing — a fatal gate here would orphan
      // every recorded corpus at every minor release, against the AI-first
      // corpus thesis. selfCheck remains the divergence backstop. (Pre-1.0,
      // b was the breaking axis and this gate was fatal by design.)
      console.warn(
        `[SessionReplayer] engineVersion cross-b (same major): bundle ${md.engineVersion} vs runtime ${ENGINE_VERSION} — additive axis under the 1.0 freeze; selfCheck will surface real divergences`,
      );
    } else if (md.engineVersion !== ENGINE_VERSION) {
      console.warn(
        `[SessionReplayer] within-b engineVersion mismatch: bundle ${md.engineVersion} vs runtime ${ENGINE_VERSION}`,
      );
    }
    // Node version: warn-only on major mismatch
    const runtimeNode = typeof process !== 'undefined' ? process.version : 'unknown';
    const bundleMajor = parseNodeMajor(md.nodeVersion);
    const runtimeMajor = parseNodeMajor(runtimeNode);
    if (bundleMajor !== null && runtimeMajor !== null && bundleMajor !== runtimeMajor) {
      console.warn(
        `[SessionReplayer] cross-Node-major: bundle ${md.nodeVersion} vs runtime ${runtimeNode} (transcendentals may diverge)`,
      );
    }
  }
}

function parseNodeMajor(version: string): number | null {
  const m = /v?(\d+)/.exec(version);
  return m ? Number(m[1]) : null;
}

export { deepEqualWithPath } from './session-deep-equal.js';
