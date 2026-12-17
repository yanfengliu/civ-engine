import { describe, expect, it } from 'vitest';
import {
  BundleIntegrityError, MemorySink, SessionRecorder, SessionReplayer, World,
  type SessionBundle, type WorldSnapshot,
} from '../src/index.js';

type Events = Record<string, never>;
type Commands = { build: { size: number } };
type Match = SessionBundle<Events, Commands>;

function make(reason = 'occupied') {
  const world = new World<Events, Commands>({ gridWidth: 6, gridHeight: 6, tps: 10 });
  world.registerValidator('build', data => data.size > 1
    ? { code: reason, message: 'No space', details: { size: data.size } }
    : true);
  world.registerHandler('build', () => undefined);
  return world;
}

function record(): Match {
  const world = make();
  world.submit('build', { size: 1 });
  world.step();
  const recorder = new SessionRecorder({ world, sink: new MemorySink(), snapshotInterval: 3 });
  recorder.connect();
  for (let i = 0; i < 6; i++) {
    world.submit('build', { size: 2 });
    world.submit('build', { size: 1 });
    world.step();
  }
  recorder.disconnect();
  return recorder.toBundle() as unknown as Match;
}

function replay(bundle: Match, reason?: string) {
  return SessionReplayer.fromBundle(bundle, {
    worldFactory(snapshot: WorldSnapshot) {
      const world = make(reason);
      world.applySnapshot(snapshot);
      return world;
    },
  });
}

describe('checking recorded submissions separately from execution', () => {
  it.each([-3, 0, 0.5, 1.5, NaN, 8])('rejects a misplaced command at %s before lookup can skip it', tick => {
    const bundle = record();
    bundle.commands[0].submissionTick = tick;
    expect(() => replay(bundle)).toThrowError(expect.objectContaining({ code: 'invalid_submission_tick' }));
  });

  it.each([-1, 2.5, NaN, Number.MAX_SAFE_INTEGER + 1, undefined])('requires a usable recorded sequence (%s)', value => {
    const bundle = record();
    const row = bundle.commands[0];
    Object.assign(row, { sequence: value });
    Object.assign(row.result, { sequence: value });
    expect(() => replay(bundle)).toThrowError(expect.objectContaining({ code: 'invalid_submission_sequence' }));
  });

  it('rejects duplicated command identities at a tick even when both results repeat that identity', () => {
    const bundle = record();
    const repeated = bundle.commands[0].sequence;
    bundle.commands[1].sequence = repeated;
    Object.assign(bundle.commands[1].result, { sequence: repeated });
    expect(() => replay(bundle)).toThrowError(expect.objectContaining({ code: 'duplicate_submission_sequence' }));
  });

  it('allows a pending command at the end and ignores an unpublished tail beyond an incomplete horizon', () => {
    const bundle = record();
    const pending = structuredClone(bundle.commands[0]);
    pending.submissionTick = bundle.metadata.endTick;
    Object.assign(pending.result, { tick: pending.submissionTick });
    bundle.commands.push(pending);
    expect(replay(bundle).selfCheck().ok).toBe(true);
    bundle.metadata.incomplete = true;
    bundle.metadata.persistedEndTick = 3;
    bundle.commands.push(structuredClone(pending));
    expect(replay(bundle).selfCheck()).toMatchObject({ ok: true, coverage: { complete: true } });
  });

  it('can replay a genuine rejection with only a validator, but still guards accidental acceptance', () => {
    const create = (accept: boolean) => {
      const world = new World<Events, Commands>({ gridWidth: 4, gridHeight: 4, tps: 10 });
      world.registerValidator('build', () => accept);
      return world;
    };
    const world = create(false);
    const recorder = new SessionRecorder({ world, sink: new MemorySink(), snapshotInterval: 2 });
    recorder.connect();
    expect(world.submit('build', { size: 1 })).toBe(false);
    world.step();
    world.step();
    recorder.disconnect();
    const bundle = recorder.toBundle() as unknown as Match;
    expect(bundle.executions).toHaveLength(0);
    const check = (accept: boolean) => SessionReplayer.fromBundle(bundle, {
      worldFactory: snap => {
        const copy = create(accept);
        copy.applySnapshot(snap);
        return copy;
      },
    });
    expect(check(false).openAt(1).tick).toBe(1);
    expect(check(false).selfCheck()).toMatchObject({ ok: true, coverage: { complete: true } });
    for (const read of [() => check(true).openAt(1), () => check(true).selfCheck()]) {
      expect(read).toThrowError(expect.objectContaining({ code: 'handler_missing' }));
    }
  });

  it('handles mid-session capture, rejection, two submissions at a tick and local sequence resets', () => {
    const bundle = record();
    expect(bundle.commands[0]).toMatchObject({ submissionTick: 1, sequence: 1, result: { accepted: false } });
    expect(bundle.executions).toHaveLength(6);
    expect(replay(bundle).selfCheck()).toMatchObject({
      ok: true, checkedSegments: 3, submissionDivergences: [], coverage: {
        complete: true, enabledChecks: { submissions: true },
      },
    });
  });

  it('detects changed rejection reasons without a changed execution, event or checkpoint', () => {
    const result = replay(record(), 'out_of_range').selfCheck();
    expect(result.ok).toBe(false);
    expect(result.submissionDivergences).toHaveLength(6);
    expect(result.submissionDivergences?.[2]).toMatchObject({
      tick: 3, sequence: 5,
      expected: { commandType: 'build', accepted: false, code: 'occupied', sequence: 5 },
      actual: { commandType: 'build', accepted: false, code: 'out_of_range' },
    });
    expect(result.stateDivergences).toEqual([]);
    expect(result.executionDivergences).toEqual([]);
    expect(result.eventDivergences).toEqual([]);
    expect(result.coverage?.complete).toBe(true);
  });

  it.each([
    ['accepted', false], ['code', 'other'], ['commandType', 'other'], ['tick', 5], ['sequence', 7],
    ['validatorIndex', 1], ['message', 'other'], ['details', { lot: true }], ['schemaVersion', 2],
  ])('identifies a changed %s at the recorded sequence', (field, value) => {
    const bundle = record();
    const command = bundle.commands[5];
    Object.assign(command.result, { [field]: value });
    const result = replay(bundle).selfCheck();
    expect(result.ok).toBe(false);
    expect(result.submissionDivergences).toHaveLength(1);
    expect(result.submissionDivergences?.[0]).toMatchObject({ tick: 3, sequence: command.sequence });
  });

  it('rejects a missing submission result without losing the tick and sequence', () => {
    const bundle = record();
    Reflect.deleteProperty(bundle.commands[1], 'result');
    expect(() => replay(bundle).selfCheck()).toThrowError(expect.objectContaining({
      name: BundleIntegrityError.name, code: 'missing_submission_result',
      details: { code: 'missing_submission_result', tick: 1, sequence: 2 },
    }));
  });

  it('can isolate submission checks and stops at the end of the first divergent segment', () => {
    const replayer = replay(record(), 'out_of_range');
    const result = replayer.selfCheck({
      checkEvents: false, checkExecutions: false, checkState: false,
      checkSubmissions: true, stopOnFirstDivergence: true,
    });
    expect(result.checkedSegments).toBe(1);
    expect(result.submissionDivergences?.map(issue => issue.tick)).toEqual([1, 2]);
    expect(result.coverage).toMatchObject({
      complete: false, stateComparisonTicks: [],
      enabledChecks: { submissions: true, executions: false, state: false, events: false },
      uncoveredRanges: [{ fromTick: 3, toTick: 7, reason: 'stopped_on_divergence' }],
    });
    for (const options of [{ checkExecutions: false }, { checkSubmissions: false }]) {
      expect(replayer.selfCheck(options)).toMatchObject({
        ok: true, submissionDivergences: [], coverage: { enabledChecks: { submissions: false } },
      });
    }
  });

  it('compares submissions only on covered transitions', () => {
    const bundle = record();
    bundle.metadata.failedTicks = [3];
    bundle.snapshots.pop();
    const result = replay(bundle, 'out_of_range').selfCheck();
    expect(result.checkedSegments).toBe(1);
    expect(result.submissionDivergences?.map(issue => issue.tick)).toEqual([3, 4, 5]);
    expect(result.coverage?.complete).toBe(false);
  });
});
