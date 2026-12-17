import type { TickDiff } from './diff.js';
import { deepEqualWithPath } from './session-deep-equal.js';
import type { TickDiffDivergence } from './session-replayer-types.js';

// A length mismatch in a position list is much easier to investigate if
// we identify the first different row. Read IDs from each side, since a
// missing write can shift following rows. Never interpret a dotted store
// name as a path or retain the (possibly very large) payload.
function firstRow(
  tick: number,
  prefix: 'components' | 'resources',
  expected: TickDiff['components'],
  actual: TickDiff['components'],
): TickDiffDivergence | undefined {
  for (const name of new Set([...Object.keys(expected), ...Object.keys(actual)])) {
    const a = Object.hasOwn(expected, name) ? expected[name] : undefined;
    const b = Object.hasOwn(actual, name) ? actual[name] : undefined;
    for (const collection of ['set', 'removed'] as const) {
      const left = a?.[collection] ?? [];
      const right = b?.[collection] ?? [];
      for (let i = 0; i < Math.max(left.length, right.length); i++) {
        const x = left[i];
        const y = right[i];
        const path = `${prefix}.${name}.${collection}[${i}]`;
        const cmp = deepEqualWithPath(x, y, path);
        if (cmp.equal) continue;
        const expectedEntityId = Array.isArray(x) ? x[0] : x;
        const actualEntityId = Array.isArray(y) ? y[0] : y;
        return {
          tick, firstDifferingPath: cmp.firstDifferingPath ?? path,
          ...(typeof expectedEntityId === 'number' ? { expectedEntityId } : {}),
          ...(typeof actualEntityId === 'number' ? { actualEntityId } : {}),
        };
      }
    }
  }
}

export function compareTickDiff(expected: TickDiff, actual: TickDiff | null): TickDiffDivergence | undefined {
  const comparison = deepEqualWithPath(expected, actual);
  if (comparison.equal) return;
  const tick = expected.tick;
  const firstDifferingPath = comparison.firstDifferingPath ?? '<root>';
  if (actual) {
    if (firstDifferingPath === 'state.set.<keys>'
        || (firstDifferingPath.startsWith('state.set.') && firstDifferingPath.endsWith('<missing>'))) {
      const recorded = expected.state.set;
      const replayed = actual.state.set;
      for (const name of Object.keys(recorded)) {
        if (!Object.hasOwn(replayed, name)) return { tick, firstDifferingPath: 'state.set.' + name, only: 'recorded' };
      }
      for (const name of Object.keys(replayed)) {
        if (!Object.hasOwn(recorded, name)) return { tick, firstDifferingPath: 'state.set.' + name, only: 'replayed' };
      }
    }
    for (const group of ['components', 'resources'] as const) {
      if (firstDifferingPath.startsWith(group + '.') && expected[group] && actual[group]) {
        return firstRow(tick, group, expected[group], actual[group]) ?? { tick, firstDifferingPath };
      }
    }
  }
  return { tick, firstDifferingPath };
}
