import { describe, expect, it } from 'vitest';
import { VisibilityMap, type VisibilityPlayerId } from '../src/visibility-map.js';

// A tile renderer needs sorted row-major IDs. Asking for positions and
// immediately mapping them back allocates one unused object per lit cell.
describe('VisibilityMap cell indices', () => {
  it('returns new ordered arrays for both views, including fractional overlaps, without a position round trip', () => {
    class TilesOnly extends VisibilityMap {
      override getVisibleCells(): never { throw new Error('requested a visible position'); }
      override getExploredCells(): never { throw new Error('requested an explored position'); }
    }
    const map = new TilesOnly(6, 4);
    map.setSource(1, 'last', { x: 5, y: 3, radius: 1 });
    map.setSource(1, 0, { x: .5, y: 1, radius: .5 });
    map.setSource(1, 'same', { x: 1, y: 1, radius: 0 });
    const visible = map.getVisibleCellIndices(1);
    const explored = map.getExploredCellIndices(1);
    expect(visible).toEqual([6, 7, 17, 22, 23]);
    expect(explored).toEqual(visible);
    visible.length = 0;
    explored[0] = -1;
    expect(map.getVisibleCellIndices(1)).toEqual([6, 7, 17, 22, 23]);
    expect(map.getExploredCellIndices(1)).toEqual([6, 7, 17, 22, 23]);
    expect(map.getState().players[0]![1].explored).toEqual([6, 7, 17, 22, 23]);
    expect(map.getMetrics()).toEqual({ recomputes: 1, computedCells: 5, visibilityQueries: 0 });
  });

  it('reads the final source batch and preserves player isolation, discovery, metrics and reload order', () => {
    const map = new VisibilityMap(7, 5);
    const reference = new VisibilityMap(7, 5);
    const compare = (owner: VisibilityPlayerId) => {
      const ids = (cells: { x: number; y: number }[]) => cells.map(p => p.y * 7 + p.x);
      expect(map.getVisibleCellIndices(owner)).toEqual(ids(reference.getVisibleCells(owner)));
      expect(map.getExploredCellIndices(owner)).toEqual(ids(reference.getExploredCells(owner)));
      expect(map.getMetrics()).toEqual(reference.getMetrics());
    };
    for (const m of [map, reference]) {
      m.setSource('1', 's', { x: 5, y: 4, radius: 1.25 });
      m.setSource(1, 's', { x: 3, y: 0, radius: 1 });
      m.setSource(1, 's', { x: 0, y: 0, radius: 0 });
    }
    compare('absent');
    expect(map.getMetrics().recomputes).toBe(0);
    compare(1);
    compare('1');
    expect(map.getExploredCellIndices(1)).toEqual([0]);
    for (const m of [map, reference]) {
      m.setSource(1, 's', { x: 4.5, y: 3, radius: 1.5 });
      m.removeSource('1', 's');
    }
    compare('1');
    compare(1);
    expect(map.getVisibleCellIndices('1')).toEqual([]);
    expect(map.getExploredCellIndices(1)[0]).toBe(0);
    expect(map.getState()).toEqual(reference.getState());
    const copy = VisibilityMap.fromState(map.getState());
    expect(copy.getExploredCellIndices('1')).toEqual([26, 32, 33, 34]);
    expect(copy.getVisibleCellIndices(1)).toEqual(map.getVisibleCellIndices(1));
    copy.clearPlayer(1);
    expect(copy.getExploredCellIndices(1)).toEqual([]);
    expect(copy.getState().players.map(([id]) => id)).toEqual(['1']);
  });
});
