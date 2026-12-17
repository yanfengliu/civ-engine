import { EngineError, EngineRangeError } from './engine-error.js';
import type { Position } from './types.js';

export type VisibilityPlayerId = number | string;
export type VisionSourceId = number | string;

/** Deterministic operation counters (1.1.0; metrics parity with
 *  OccupancyGrid — pre-1.0 review carry-over). No wall-clock fields:
 *  counters stay benchmark-gate-compatible. */
export interface VisibilityMapMetrics {
  /** Per-player visibility recomputations performed by update()/peekUpdated(). */
  recomputes: number;
  /** Total visible cells produced across recomputes. */
  computedCells: number;
  /** isVisible/isExplored point queries answered. */
  visibilityQueries: number;
}

function createVisibilityMapMetrics(): VisibilityMapMetrics {
  return { recomputes: 0, computedCells: 0, visibilityQueries: 0 };
}

export interface VisionSource {
  x: number;
  y: number;
  radius: number;
}

export interface VisibilityMapState {
  width: number;
  height: number;
  players: Array<
    [
      VisibilityPlayerId,
      {
        sources: Array<[VisionSourceId, VisionSource]>;
        explored: number[];
      },
    ]
  >;
}

interface PlayerVisibilityState {
  sources: Map<VisionSourceId, VisionSource>;
  visible: Set<number>;
  explored: Set<number>;
  sortedSourceIds: VisionSourceId[] | null;
  sortedExplored: number[] | null;
}

export class VisibilityMap {
  readonly width: number;
  readonly height: number;
  private players = new Map<VisibilityPlayerId, PlayerVisibilityState>();
  private sortedPlayerIds: VisibilityPlayerId[] | null = null;
  private metrics = createVisibilityMapMetrics();
  private dirtyPlayers = new Set<VisibilityPlayerId>();

  constructor(width: number, height: number) {
    assertPositiveInteger(width, 'width');
    assertPositiveInteger(height, 'height');
    this.width = width;
    this.height = height;
  }

  setSource(
    playerId: VisibilityPlayerId,
    sourceId: VisionSourceId,
    source: VisionSource,
  ): void {
    assertSourcePoint(source.x, source.y, this.width, this.height);
    assertNonNegativeFinite(source.radius, 'Vision radius');

    const player = this.ensurePlayer(playerId);
    const current = player.sources.get(sourceId);
    if (
      current &&
      current.x === source.x &&
      current.y === source.y &&
      current.radius === source.radius
    ) {
      return;
    }

    if (!current) player.sortedSourceIds = null;
    player.sources.set(sourceId, {
      x: source.x,
      y: source.y,
      radius: source.radius,
    });
    this.dirtyPlayers.add(playerId);
  }

  removeSource(playerId: VisibilityPlayerId, sourceId: VisionSourceId): void {
    const player = this.players.get(playerId);
    if (!player) return;
    if (player.sources.delete(sourceId)) {
      player.sortedSourceIds = null;
      this.dirtyPlayers.add(playerId);
    }
  }

  clearPlayer(playerId: VisibilityPlayerId): void {
    if (this.players.delete(playerId)) {
      this.sortedPlayerIds = null;
      this.dirtyPlayers.delete(playerId);
    }
  }

  update(): void {
    for (const playerId of [...this.dirtyPlayers]) {
      const player = this.players.get(playerId);
      if (!player) {
        this.dirtyPlayers.delete(playerId);
        continue;
      }

      const visible = this.computeVisible(player);
      this.metrics.recomputes++;
      this.metrics.computedCells += visible.size;
      player.visible = visible;
      const exploredSize = player.explored.size;
      for (const cell of visible) {
        player.explored.add(cell);
      }
      if (player.explored.size !== exploredSize) player.sortedExplored = null;
      this.dirtyPlayers.delete(playerId);
    }
  }

  getMetrics(): VisibilityMapMetrics {
    return { ...this.metrics };
  }

  resetMetrics(): void {
    this.metrics = createVisibilityMapMetrics();
  }

  isVisible(playerId: VisibilityPlayerId, x: number, y: number): boolean {
    this.metrics.visibilityQueries++;
    return this.peekUpdated(playerId)?.visible.has(this.toIndex(x, y)) ?? false;
  }

  isExplored(playerId: VisibilityPlayerId, x: number, y: number): boolean {
    this.metrics.visibilityQueries++;
    return this.peekUpdated(playerId)?.explored.has(this.toIndex(x, y)) ?? false;
  }

  getVisibleCells(playerId: VisibilityPlayerId): Position[] {
    const player = this.peekUpdated(playerId);
    return player ? this.toPositions(sortedCells(player.visible)) : [];
  }

  getExploredCells(playerId: VisibilityPlayerId): Position[] {
    const player = this.peekUpdated(playerId);
    return player ? this.toPositions(orderedExplored(player)) : [];
  }

  /** A detached row-major list of visible cells (y * width + x). */
  getVisibleCellIndices(playerId: VisibilityPlayerId): number[] {
    const player = this.peekUpdated(playerId);
    return player ? sortedCells(player.visible) : [];
  }

  /** As getExploredCells, with one flat cell index per explored tile. */
  getExploredCellIndices(playerId: VisibilityPlayerId): number[] {
    const player = this.peekUpdated(playerId);
    return player ? [...orderedExplored(player)] : [];
  }

  getSources(
    playerId: VisibilityPlayerId,
  ): Array<[VisionSourceId, VisionSource]> {
    const player = this.peekUpdated(playerId);
    if (!player) return [];
    return this.copySources(player);
  }

  getState(): VisibilityMapState {
    this.update();
    const ids = this.sortedPlayerIds ??= [...this.players.keys()].sort(compareNormalizedKeys);
    const players: VisibilityMapState['players'] = ids.map((playerId) => {
      const player = this.players.get(playerId)!;
      const explored = orderedExplored(player);
      return [playerId, { sources: this.copySources(player), explored: [...explored] }];
    });

    return {
      width: this.width,
      height: this.height,
      players,
    };
  }

  static fromState(state: VisibilityMapState): VisibilityMap {
    const map = new VisibilityMap(state.width, state.height);

    for (const [playerId, player] of state.players) {
      const target = map.ensurePlayer(playerId);
      for (const [sourceId, source] of player.sources) {
        assertSourcePoint(source.x, source.y, map.width, map.height);
        assertNonNegativeFinite(source.radius, 'Vision radius');
        target.sources.set(sourceId, { ...source });
      }
      for (const cell of player.explored) {
        assertCellIndex(cell, map.width, map.height);
        target.explored.add(cell);
      }
      map.dirtyPlayers.add(playerId);
    }

    map.update();
    return map;
  }

  private ensurePlayer(playerId: VisibilityPlayerId): PlayerVisibilityState {
    let player = this.players.get(playerId);
    if (!player) {
      player = {
        sources: new Map(),
        visible: new Set(),
        explored: new Set(),
        sortedSourceIds: null,
        sortedExplored: null,
      };
      this.players.set(playerId, player);
      this.sortedPlayerIds = null;
    }
    return player;
  }

  // Read-side accessor: does NOT create the player. A pure query for an unknown
  // id must not mutate canonical/serialized state or grow memory unbounded
  // (full-review 2026-06-13 M1). Returns null for an absent player; updates if dirty.
  private peekUpdated(playerId: VisibilityPlayerId): PlayerVisibilityState | null {
    const player = this.players.get(playerId);
    if (!player) return null;
    if (this.dirtyPlayers.has(playerId)) {
      this.update();
    }
    return player;
  }

  private orderedSourceIds(player: PlayerVisibilityState): VisionSourceId[] {
    // Store identities, not values: moving an existing source replaces its value.
    return player.sortedSourceIds ??= [...player.sources.keys()].sort(compareNormalizedKeys);
  }

  private copySources(player: PlayerVisibilityState): Array<[VisionSourceId, VisionSource]> {
    return this.orderedSourceIds(player)
      .map((sourceId) => [sourceId, { ...player.sources.get(sourceId)! }]);
  }

  private computeVisible(player: PlayerVisibilityState): Set<number> {
    const visible = new Set<number>();

    for (const sourceId of this.orderedSourceIds(player)) {
      const source = player.sources.get(sourceId)!;
      const minX = Math.max(0, Math.floor(source.x - source.radius));
      const maxX = Math.min(this.width - 1, Math.ceil(source.x + source.radius));
      const minY = Math.max(0, Math.floor(source.y - source.radius));
      const maxY = Math.min(
        this.height - 1,
        Math.ceil(source.y + source.radius),
      );
      const radiusSq = source.radius * source.radius;

      for (let y = minY; y <= maxY; y++) {
        for (let x = minX; x <= maxX; x++) {
          const dx = x - source.x;
          const dy = y - source.y;
          if (dx * dx + dy * dy <= radiusSq) {
            visible.add(this.toIndex(x, y));
          }
        }
      }
    }

    return visible;
  }

  private toPositions(cells: number[]): Position[] {
    return cells.map((cell) => ({
      x: cell % this.width,
      y: Math.floor(cell / this.width),
    }));
  }

  private toIndex(x: number, y: number): number {
    assertGridPoint(x, y, this.width, this.height);
    return y * this.width + x;
  }
}

function sortedCells(cells: Set<number>): number[] {
  return [...cells].sort((a, b) => a - b);
}

// The state export and both explored views use exactly the same order.
// Only a growth of the explored set invalidates this existing cache.
function orderedExplored(player: PlayerVisibilityState): number[] {
  return player.sortedExplored ??= sortedCells(player.explored);
}

function compareNormalizedKeys<T extends string | number>(
  a: T,
  b: T,
): number {
  // Code-unit comparison, NOT localeCompare: getState()'s canonical player/source
  // ordering must be deterministic across V8/ICU versions so a cross-runtime
  // stateDigest of visibility state stays stable for non-ASCII ids
  // (full-review 2026-07-10 L8).
  const ka = normalizeKey(a);
  const kb = normalizeKey(b);
  return ka < kb ? -1 : ka > kb ? 1 : 0;
}

function normalizeKey(value: string | number): string {
  return typeof value === 'number' ? `n:${value}` : `s:${value}`;
}

function assertPositiveInteger(value: number, label: string): void {
  if (!Number.isInteger(value) || value <= 0) {
    throw new EngineError('visibility_value_invalid', `${label} must be a positive integer`, { details: { label } });
  }
}

function assertNonNegativeFinite(value: number, label: string): void {
  if (!Number.isFinite(value) || value < 0) {
    throw new EngineError('visibility_value_invalid', `${label} must be a finite non-negative number`, { details: { label } });
  }
}

function assertCellIndex(index: number, width: number, height: number): void {
  if (!Number.isInteger(index) || index < 0 || index >= width * height) {
    throw new EngineError('visibility_index_out_of_bounds', `Cell index ${index} is out of bounds`, { details: { index } });
  }
}

function assertSourcePoint(x: number, y: number, width: number, height: number): void {
  if (!Number.isFinite(x) || !Number.isFinite(y)) {
    throw new EngineError('visibility_source_coords_invalid', 'Vision source coordinates x and y must be finite numbers', { details: { x, y } });
  }
  if (x < 0 || x >= width || y < 0 || y >= height) {
    throw new EngineRangeError('visibility_out_of_bounds', `Grid coordinate (${x}, ${y}) is out of bounds`, { details: { x, y } });
  }
}

function assertGridPoint(
  x: number,
  y: number,
  width: number,
  height: number,
): void {
  if (!Number.isInteger(x) || !Number.isInteger(y)) {
    throw new EngineError('visibility_coords_not_integer', 'Grid coordinates must be integers');
  }
  if (x < 0 || x >= width || y < 0 || y >= height) {
    throw new EngineRangeError('visibility_out_of_bounds', `Grid coordinate (${x}, ${y}) is out of bounds`, { details: { x, y } });
  }
}
