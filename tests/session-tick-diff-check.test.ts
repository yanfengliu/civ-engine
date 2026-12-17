import { describe, expect, it } from 'vitest';
import {
  MemorySink, SessionRecorder, SessionReplayer, World, type SessionBundle, type WorldSnapshot,
} from '../src/index.js';

type Events = Record<string, never>;
type Commands = { go: { x: number } };
type Match = SessionBundle<Events, Commands>;

function setup(delay: boolean) {
  const world = new World<Events, Commands>({ gridWidth: 5, gridHeight: 5, tps: 10, positionKey: 'position' });
  world.registerComponent<{ x: number; y: number }>('position');
  world.registerHandler('go', () => undefined);
  world.registerSystem({ name: 'scout', phase: 'update', execute: w => {
    w.setState('test.step', w.tick);
    for (const id of w.query('position')) {
      if (delay && w.tick === 0) continue;
      w.setPosition(id, { x: (w.tick + 1) % 5, y: 2 });
    }
  } });
  return world;
}

function record() {
  const world = setup(false);
  const id = world.createEntity();
  world.setPosition(id, { x: 0, y: 2 });
  const recorder = new SessionRecorder({ world, sink: new MemorySink(), snapshotInterval: 3 });
  recorder.connect();
  world.submit('go', { x: 1 });
  for (let i = 0; i < 6; i++) world.step();
  recorder.disconnect();
  return { bundle: recorder.toBundle() as unknown as Match, id };
}

function replay(bundle: Match, delay = false, pulled?: () => void) {
  return SessionReplayer.fromBundle(bundle, {
    worldFactory(snapshot: WorldSnapshot) {
      const world = setup(delay);
      world.applySnapshot(snapshot);
      const get = world.getDiff.bind(world);
      world.getDiff = () => { pulled?.(); return get(); };
      return world;
    },
  });
}

describe('optional comparison of each recorded tick diff', () => {
  it('catches a one-tick delay even if both scouts reach the same checkpoint', () => {
    const { bundle, id } = record();
    let pulls = 0;
    const view = replay(bundle, true, () => { pulls++; });
    expect(view.selfCheck().ok).toBe(true);
    expect(pulls).toBe(0);
    const result = view.selfCheck({ checkTickDiffs: true });
    expect(result.ok).toBe(false);
    expect(result.stateDivergences).toEqual([]);
    expect(result.tickDiffDivergences).toHaveLength(1);
    expect(result.tickDiffDivergences?.[0]).toMatchObject({
      tick: 1, firstDifferingPath: 'components.position.set[0]', expectedEntityId: id,
    });
    expect(result.tickDiffDivergences?.[0]?.actualEntityId).toBeUndefined();
    expect(result.coverage).toMatchObject({ complete: true, enabledChecks: { tickDiffs: true } });
    expect(pulls).toBe(6);
  });

  it('points at both entity rows for a changed value with no payload retained', () => {
    const { bundle, id } = record();
    const row = bundle.ticks[1].diff.components.position.set[0];
    row[1] = { x: 99, y: 2 };
    const result = replay(bundle).selfCheck({ checkTickDiffs: true, stopOnFirstDivergence: true });
    expect(result.tickDiffDivergences).toEqual([
      { tick: 2, firstDifferingPath: 'components.position.set[0][1].x', expectedEntityId: id, actualEntityId: id },
    ]);
    expect(result.checkedSegments).toBe(1);
    expect(result.coverage?.uncoveredRanges).toEqual([{ fromTick: 3, toTick: 6, reason: 'stopped_on_divergence' }]);
  });

  it('works as the only check and reports a state-only change without inventing an entity', () => {
    const { bundle } = record();
    const options = { checkState: false, checkEvents: false, checkExecutions: false, checkTickDiffs: true };
    expect(replay(bundle).selfCheck(options)).toMatchObject({
      ok: true, tickDiffDivergences: [], coverage: { complete: true, stateComparisonTicks: [] },
    });
    bundle.ticks[4].diff.state.set.test = 7;
    const result = replay(bundle).selfCheck(options);
    expect(result.ok).toBe(false);
    expect(result.tickDiffDivergences).toEqual([{ tick: 5, firstDifferingPath: 'state.set.test', only: 'recorded' }]);
  });

  it('names the dotted key and side for a missing publication that later checkpoints cannot expose', () => {
    const { bundle } = record();
    delete bundle.ticks[2].diff.state.set['test.step'];
    const result = replay(bundle).selfCheck({ checkTickDiffs: true });
    expect(result.stateDivergences).toEqual([]);
    expect(result.tickDiffDivergences).toEqual([{ tick: 3, firstDifferingPath: 'state.set.test.step', only: 'replayed' }]);
  });

  it('finds a missing removal when the component name contains a dot', () => {
    const { bundle, id } = record();
    bundle.ticks[3].diff.components['unit.armor'] = { removed: [id], set: [] };
    const result = replay(bundle).selfCheck({ checkTickDiffs: true });
    expect(result.tickDiffDivergences).toEqual([
      { tick: 4, firstDifferingPath: 'components.unit.armor.removed[0]', expectedEntityId: id },
    ]);
  });

  it('does not pull a diff during ordinary seeks, skipped segments or an unchecked tail', () => {
    const { bundle } = record();
    let pulls = 0;
    bundle.metadata.failedTicks = [3];
    const view = replay(bundle, false, () => { pulls++; });
    expect(view.openAt(2).tick).toBe(2);
    expect(view.selfCheck({ checkTickDiffs: true }).tickDiffDivergences).toEqual([]);
    expect(pulls).toBe(3);
    bundle.metadata.failedTicks = [];
    bundle.snapshots.pop();
    expect(replay(bundle, false, () => { pulls++; }).selfCheck({ checkTickDiffs: true }).coverage?.complete).toBe(false);
    expect(pulls).toBe(6);
  });
});
