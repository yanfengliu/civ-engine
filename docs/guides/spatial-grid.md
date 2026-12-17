# Spatial Grid Guide

This guide covers the 2D spatial grid, how automatic synchronization works, and how to use spatial queries effectively.

## Table of Contents

1. [Overview](#overview)
2. [Automatic Synchronization](#automatic-synchronization)
3. [Querying the Grid](#querying-the-grid)
4. [Direction Offsets](#direction-offsets)
5. [Custom Position Key](#custom-position-key)
6. [Common Patterns](#common-patterns)

---

## Overview

The spatial grid is a sparse occupied-cell structure owned by World. `setPosition`, `setComponent`, and `patchComponent` synchronize the grid immediately when writing the configured position key (`addComponent` aliases `setComponent`). Raw reference mutations do not synchronize it. A successful patch that mutates its argument preserves the component object's identity while moving its grid membership.

The grid exposed as `world.grid` is a runtime-immutable read-only delegate. Mutating methods such as `insert()`, `remove()`, and `move()` are not available through the World API. `getAt()` returns a fresh `Set` copy on every call so even mutating the returned cell view cannot corrupt the underlying grid.

```typescript
const world = new World({ gridWidth: 64, gridHeight: 64, tps: 10 });
// world.grid is a read-only SpatialGridView with dimensions 64x64
```

Placement and movement ownership belong to `OccupancyBinding`, separately from this proximity index. Its `occupy(entity, area, { blocksMovement:false })` keeps a footprint exclusive while allowing movement and subcell units; see [RTS primitives](rts-primitives.md#occupancy-and-reservation).

## Automatic Synchronization

The grid is updated lock-step with position writes. Calling `world.setPosition(id, { x, y })` (or `world.setComponent(id, 'position', { x, y })` when `position` is the configured `positionKey`) inserts/moves the entity in the grid and updates the engine's `previousPositions` record in the same call. `world.removeComponent(id, 'position')` removes the entity from the grid.

In-place mutation of a position object (`world.getComponent(id, 'position').x = 5`) creates no grid synchronization or dirty notification. Use `setPosition`/`setComponent`/`patchComponent` for published movement. `patchComponent` does not roll back callback mutations if its callback or subsequent position/JSON validation fails: the live position may change while grid membership remains at the old cell. Return a new position without changing the input when the old value must survive validation failure.

```typescript
function movementSystem(w: World): void {
  for (const id of w.query('position', 'velocity')) {
    const pos = w.getComponent<Position>(id, 'position')!;
    const vel = w.getComponent<Velocity>(id, 'velocity')!;
    // setPosition keeps component state and grid state in sync immediately
    w.setPosition(id, { x: pos.x + vel.dx, y: pos.y + vel.dy });
  }
}
```

### Timing within a tick

The grid is in sync with explicit position writes at all times. There is no per-tick scan or auto-detection of in-place mutations.

- `world.setPosition(id, { x, y })` (and `world.setComponent(id, 'position', ...)` when the configured `positionKey` is `'position'`) updates the component store **and** the spatial grid in the same call. Subsequent `world.grid.getAt()` / `getNeighbors()` / `getInRadius()` queries — including from later systems in the same tick — see the move.
- `world.removeComponent(id, 'position')` removes the entity from the grid in the same call.
- Direct in-place mutation (`world.getComponent(id, 'position').x = 5`) is **not** auto-detected; the grid will never see the change. Game code must call `setPosition`/`setComponent` for movement to take effect.

## Querying the Grid

### Get entities at a cell

```typescript
const entities = world.grid.getAt(5, 3);
// Returns ReadonlySet<EntityId> | null
// null means no entities at that cell

if (entities) {
  console.log(`${entities.size} entities at (5, 3)`);
  for (const id of entities) {
    // process entity
  }
}
```

Throws `RangeError` for out-of-bounds coordinates:

```typescript
world.grid.getAt(-1, 0);  // RangeError: Position (-1, 0) is out of bounds
world.grid.getAt(64, 0);  // RangeError (if grid width is 64)
```

### Get neighbors

```typescript
import { ORTHOGONAL, DIAGONAL, ALL_DIRECTIONS } from 'civ-engine';

// 4 orthogonal neighbors (default)
const nearby = world.grid.getNeighbors(5, 3);

// 8 directions (orthogonal + diagonal)
const allNearby = world.grid.getNeighbors(5, 3, ALL_DIRECTIONS);

// Only diagonal
const diagNearby = world.grid.getNeighbors(5, 3, DIAGONAL);
```

Returns a flat `EntityId[]` of all entities in the neighboring cells. Automatically skips out-of-bounds cells (corners and edges have fewer neighbors).

Throws `RangeError` if the center position is out of bounds.

### Get entities within a radius

```typescript
// All entities within Euclidean distance 4 of (5, 3) — 'euclidean' is the default metric
const inRange = world.grid.getInRadius(5, 3, 4);

// Manhattan (diamond) distance instead
const diamond = world.grid.getInRadius(5, 3, 4, 'manhattan');
```

Returns a flat `EntityId[]` of every entity whose cell lies within `radius` of the center under the chosen `metric` — `'euclidean'` (default) or `'manhattan'`. Results are id-sorted for determinism, and the center cell is included when occupied.

Throws `RangeError` if the center is out of bounds, or if the radius is negative or non-finite.

## Direction Offsets

Three built-in offset constants:

### `ORTHOGONAL` (default)

```
     [0,-1]
      ↑
[-1,0] ← → [1,0]
      ↓
     [0,1]
```

4 directions: up, down, left, right.

### `DIAGONAL`

```
[-1,-1]     [1,-1]
    ↖     ↗
      (x,y)
    ↙     ↘
[-1,1]     [1,1]
```

4 directions: the four corners.

### `ALL_DIRECTIONS`

All 8 neighbors (orthogonal + diagonal combined).

### Custom offsets

Pass any `ReadonlyArray<[number, number]>` for custom patterns:

```typescript
// Only check left and right
const horizontal: ReadonlyArray<[number, number]> = [[-1, 0], [1, 0]];
const neighbors = world.grid.getNeighbors(5, 3, horizontal);

// Extended range (2 cells away)
const longRange: ReadonlyArray<[number, number]> = [
  [0, -2], [0, 2], [-2, 0], [2, 0],
];
const farNeighbors = world.grid.getNeighbors(5, 3, longRange);
```

## Custom Position Key

By default, the grid syncs with the `'position'` component. Override with `positionKey`:

```typescript
const world = new World({
  gridWidth: 32, gridHeight: 32, tps: 10,
  positionKey: 'pos',
});

world.registerComponent<Position>('pos');
// Grid now syncs with 'pos' components
```

## Common Patterns

### Range queries

> **Built-in first:** the engine ships range queries that supersede this hand-rolled loop — `world.grid.getInRadius(cx, cy, radius, metric?)` returns the entities in range, and `world.queryInRadius(cx, cy, radius, ...components)` is a generator that yields only the in-range entities that also have all the given components. Prefer them; the manual version below is kept for cases that need custom per-cell logic.

Find all entities within a radius:

```typescript
function getEntitiesInRange(
  world: World,
  centerX: number,
  centerY: number,
  range: number,
): EntityId[] {
  const result: EntityId[] = [];
  for (let dy = -range; dy <= range; dy++) {
    for (let dx = -range; dx <= range; dx++) {
      const x = centerX + dx;
      const y = centerY + dy;
      if (x < 0 || x >= world.grid.width || y < 0 || y >= world.grid.height) continue;
      // Manhattan distance check
      if (Math.abs(dx) + Math.abs(dy) > range) continue;
      const entities = world.grid.getAt(x, y);
      if (entities) {
        for (const id of entities) result.push(id);
      }
    }
  }
  return result;
}
```

### Collision detection

Check if a cell is occupied before moving:

```typescript
function movementSystem(w: World): void {
  for (const id of w.query('position', 'velocity')) {
    const pos = w.getComponent<Position>(id, 'position')!;
    const vel = w.getComponent<Velocity>(id, 'velocity')!;
    
    const newX = pos.x + vel.dx;
    const newY = pos.y + vel.dy;
    
    // Bounds check
    if (newX < 0 || newX >= w.grid.width || newY < 0 || newY >= w.grid.height) continue;
    
    // Collision check (using current grid state)
    const occupants = w.grid.getAt(newX, newY);
    if (occupants && occupants.size > 0) continue; // cell occupied
    
    w.setPosition(id, { x: newX, y: newY });
  }
}
```

### Nearest entity search

> **Built-in first:** `world.findNearest(cx, cy, ...components)` performs an expanding-ring nearest-entity search (by Euclidean distance, with a deterministic lowest-id tiebreak) and supersedes this hand-rolled version. Prefer it; the manual version below is kept for cases that need custom matching.

Find the closest entity with a specific component:

```typescript
function findNearest(
  world: World,
  fromX: number,
  fromY: number,
  componentKey: string,
  maxRange: number,
): EntityId | null {
  for (let range = 1; range <= maxRange; range++) {
    for (let dy = -range; dy <= range; dy++) {
      for (let dx = -range; dx <= range; dx++) {
        if (Math.abs(dx) + Math.abs(dy) !== range) continue; // ring only
        const x = fromX + dx;
        const y = fromY + dy;
        if (x < 0 || x >= world.grid.width || y < 0 || y >= world.grid.height) continue;
        
        const entities = world.grid.getAt(x, y);
        if (!entities) continue;
        
        for (const id of entities) {
          if (world.getComponent(id, componentKey) !== undefined) {
            return id;
          }
        }
      }
    }
  }
  return null;
}
```

### Area-of-effect

Apply damage to all entities in a blast radius:

```typescript
function explode(world: World, centerX: number, centerY: number, radius: number, damage: number): void {
  const affected = getEntitiesInRange(world, centerX, centerY, radius);
  for (const id of affected) {
    const hp = world.getComponent<Health>(id, 'health');
    if (hp) {
      const pos = world.getComponent<Position>(id, 'position')!;
      const dist = Math.abs(pos.x - centerX) + Math.abs(pos.y - centerY);
      const falloff = 1 - dist / (radius + 1);
      hp.hp -= Math.floor(damage * falloff);
    }
  }
}
```

Visibility is a separate spatial utility: `VisibilityMap` accepts finite fractional source centers while visible/explored queries address integer cells. Its inclusive source circles use those cell coordinates directly, with no half-cell offset. Use `getVisibleCellIndices(playerId)` and `getExploredCellIndices(playerId)` to address a tile buffer directly in row order with `y * width + x`. See [Fog and Visibility](rts-primitives.md#fog-and-visibility) for batching and saved-state reader compatibility.

### Distance to several destinations

`gridDistanceField(sources, options)` computes travel costs for every grid cell using occupancy, obstacles, optional directed edge costs and diagonal rules. Read row-major `distances` and `sourceIndices`; unreachable cells are Infinity/-1. Use this when obstacles matter: geometric nearest-entity queries answer a different question. See the [RTS example](rts-primitives.md#grid-pathfinding-and-queues). The result uses memory proportional to grid area and is independent of World ticks.
