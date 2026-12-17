import { assertJsonCompatible } from './json.js';
import type { TickDiff } from './diff.js';
import type { EntityId, EntityRef } from './types.js';
import type { World, ComponentRegistry } from './world.js';

export interface RenderEntity<TView = unknown> {
  ref: EntityRef;
  view: TView;
}

export interface RenderSnapshot<
  TView = unknown,
  TFrame = unknown,
> {
  tick: number;
  entities: Array<RenderEntity<TView>>;
  frame: TFrame | null;
}

export interface RenderDiff<
  TView = unknown,
  TFrame = unknown,
> {
  tick: number;
  created: Array<RenderEntity<TView>>;
  updated: Array<RenderEntity<TView>>;
  destroyed: EntityRef[];
  frame: TFrame | null;
}

export interface RenderEntityChange {
  id: EntityId;
  created: boolean;
  destroyed: boolean;
  componentKeys: string[];
  resourceKeys: string[];
  previousRef: EntityRef | null;
  currentRef: EntityRef | null;
}

export interface RenderProjector<
  TEventMap extends Record<keyof TEventMap, unknown>,
  TCommandMap extends Record<keyof TCommandMap, unknown>,
  TView = unknown,
  TFrame = unknown,
  TComponents extends ComponentRegistry = Record<string, unknown>,
  TState extends Record<string, unknown> = Record<string, unknown>,
> {
  projectEntity(
    ref: EntityRef,
    world: World<TEventMap, TCommandMap, TComponents, TState>,
    change: RenderEntityChange | null,
  ): TView | null;
  projectFrame?(
    world: World<TEventMap, TCommandMap, TComponents, TState>,
    diff: TickDiff | null,
  ): TFrame | null;
  shouldProjectChange?(change: RenderEntityChange): boolean;
}

export type RenderServerMessage<
  TView = unknown,
  TFrame = unknown,
  TDebug = unknown,
> =
  | {
      type: 'renderSnapshot';
      data: {
        render: RenderSnapshot<TView, TFrame>;
        debug: TDebug | null;
      };
    }
  | {
      type: 'renderTick';
      data: {
        render: RenderDiff<TView, TFrame>;
        debug: TDebug | null;
      };
    };

export interface RenderDebugCapture<
  TDebug = unknown,
> {
  capture(): TDebug | null;
}

export class RenderAdapter<
  TEventMap extends Record<keyof TEventMap, unknown>,
  TCommandMap extends Record<keyof TCommandMap, unknown>,
  TView = unknown,
  TFrame = unknown,
  TDebug = unknown,
  TComponents extends ComponentRegistry = Record<string, unknown>,
  TState extends Record<string, unknown> = Record<string, unknown>,
> {
  private readonly world: World<TEventMap, TCommandMap, TComponents, TState>;
  private readonly projector: RenderProjector<
    TEventMap,
    TCommandMap,
    TView,
    TFrame,
    TComponents,
    TState
  >;
  private readonly send: (
    message: RenderServerMessage<TView, TFrame, TDebug>,
  ) => void;
  private readonly onError?: (error: unknown) => void;
  private readonly debug?: RenderDebugCapture<TDebug>;
  private readonly knownRefs = new Map<EntityId, EntityRef>();
  private readonly renderedRefs = new Map<EntityId, EntityRef>();
  private connected = false;
  private diffListener: ((diff: TickDiff) => void) | null = null;
  private invalidated = new Map<EntityId, EntityRef>();

  constructor(config: {
    world: World<TEventMap, TCommandMap, TComponents, TState>;
    projector: RenderProjector<TEventMap, TCommandMap, TView, TFrame, TComponents, TState>;
    send: (message: RenderServerMessage<TView, TFrame, TDebug>) => void;
    onError?: (error: unknown) => void;
    debug?: RenderDebugCapture<TDebug>;
  }) {
    this.world = config.world;
    this.projector = config.projector;
    this.send = config.send;
    this.onError = config.onError;
    this.debug = config.debug;
  }

  connect(): void {
    if (this.connected) return;
    this.invalidated.clear();
    this.connected = true;

    if (
      !this.safeSend({
        type: 'renderSnapshot',
        data: {
          render: this.buildSnapshot(),
          debug: this.captureDebug(),
        },
      })
    ) {
      return;
    }

    // The snapshot callback can disconnect or finish a nested
    // connection. Only the still-unsubscribed connection may install.
    if (!this.connected || this.diffListener) return;
    this.diffListener = (diff: TickDiff) => {
      this.safeSend({
        type: 'renderTick',
        data: {
          render: this.buildDiff(diff),
          debug: this.captureDebug(),
        },
      });
    };
    this.world.onDiff(this.diffListener);
  }

  disconnect(): void {
    if (!this.connected) return;
    this.connected = false;
    this.invalidated.clear();
    if (this.diffListener) {
      this.world.offDiff(this.diffListener);
      this.diffListener = null;
    }
  }

  /** Queue live entities for re-projection on the next diff, bypassing the change filter.
   * Does not change the World or emit a message immediately. Disconnected calls are ignored.
   */
  invalidate(entityIds: Iterable<EntityId>): void {
    if (!this.connected) return;
    for (const id of entityIds) {
      const ref = this.world.getEntityRef(id);
      if (ref !== null) this.invalidated.set(id, ref);
    }
  }

  private buildSnapshot(): RenderSnapshot<TView, TFrame> {
    this.knownRefs.clear();
    this.renderedRefs.clear();

    const entities: Array<RenderEntity<TView>> = [];
    for (const id of this.world.getAliveEntities()) {
      const ref = {
        id,
        generation: this.world.getEntityGeneration(id),
      };
      this.knownRefs.set(id, ref);
      const projected = this.projector.projectEntity(ref, this.world, null);
      if (projected === null) continue;
      assertJsonCompatible(projected, `render entity ${id}`);
      entities.push({ ref, view: projected });
      this.renderedRefs.set(id, ref);
    }

    const frame = this.captureFrame(null);
    return {
      tick: this.world.tick,
      entities,
      frame,
    };
  }

  private buildDiff(diff: TickDiff): RenderDiff<TView, TFrame> {
    // Detach before calling projectors: callback requests belong to the next diff.
    const pending = this.invalidated;
    this.invalidated = new Map();
    const invalidatedIds = new Set<EntityId>();
    for (const [id, ref] of pending) {
      if (this.world.getEntityRef(id)?.generation === ref.generation) invalidatedIds.add(id);
    }
    // Capture only touched IDs, before any projector callback can
    // reconnect the adapter and replace the snapshot under this diff.
    const changes = collectEntityChanges(diff, this.knownRefs, this.world, invalidatedIds);
    const previousRendered = changes.map(change => this.renderedRefs.get(change.id) ?? null);
    const created: Array<RenderEntity<TView>> = [];
    const updated: Array<RenderEntity<TView>> = [];
    const destroyed: EntityRef[] = [];
    const destroyedKeys = new Set<string>();

    const pushDestroyed = (ref: EntityRef | null): void => {
      if (!ref) return;
      const key = refKey(ref);
      if (destroyedKeys.has(key)) return;
      destroyed.push(ref);
      destroyedKeys.add(key);
    };

    for (let i = 0; i < changes.length; i++) {
      const change = changes[i];
      const previousRenderedRef = previousRendered[i];
      const currentRef = change.currentRef;

      if (currentRef === null) {
        this.knownRefs.delete(change.id);
        this.renderedRefs.delete(change.id);
        pushDestroyed(previousRenderedRef);
        continue;
      }

      this.knownRefs.set(change.id, currentRef);

      const shouldProjectChange = invalidatedIds.has(change.id)
        || (this.projector.shouldProjectChange?.(change) ?? true);
      if (
        !change.created &&
        !change.destroyed &&
        !shouldProjectChange
      ) {
        continue;
      }

      const projected = this.projector.projectEntity(currentRef, this.world, change);
      if (projected === null) {
        this.renderedRefs.delete(change.id);
        pushDestroyed(previousRenderedRef);
        continue;
      }

      assertJsonCompatible(projected, `render entity ${change.id}`);

      if (
        previousRenderedRef === null ||
        previousRenderedRef.generation !== currentRef.generation
      ) {
        pushDestroyed(previousRenderedRef);
        created.push({ ref: currentRef, view: projected });
      } else if (change.created) {
        created.push({ ref: currentRef, view: projected });
      } else {
        updated.push({ ref: currentRef, view: projected });
      }

      this.renderedRefs.set(change.id, currentRef);
    }

    return {
      tick: diff.tick,
      created,
      updated,
      destroyed,
      frame: this.captureFrame(diff),
    };
  }

  private captureFrame(diff: TickDiff | null): TFrame | null {
    const frame = this.projector.projectFrame?.(this.world, diff) ?? null;
    if (frame !== null) {
      assertJsonCompatible(frame, 'render frame');
    }
    return frame;
  }

  private captureDebug(): TDebug | null {
    const debug = this.debug?.capture() ?? null;
    if (debug !== null) {
      assertJsonCompatible(debug, 'render debug payload');
    }
    return debug;
  }

  private safeSend(message: RenderServerMessage<TView, TFrame, TDebug>): boolean {
    try {
      this.send(message);
      return true;
    } catch (error) {
      this.onError?.(error);
      this.disconnect();
      return false;
    }
  }
}

function collectEntityChanges<
  TEventMap extends Record<keyof TEventMap, unknown>,
  TCommandMap extends Record<keyof TCommandMap, unknown>,
  TComponents extends ComponentRegistry,
  TState extends Record<string, unknown>,
>(
  diff: TickDiff,
  previousKnown: ReadonlyMap<EntityId, EntityRef>,
  world: World<TEventMap, TCommandMap, TComponents, TState>,
  invalidatedIds: ReadonlySet<EntityId>,
): RenderEntityChange[] {
  const byId = new Map<EntityId, RenderEntityChange>();

  const ensure = (id: EntityId): RenderEntityChange => {
    let change = byId.get(id);
    if (!change) {
      change = {
        id,
        created: false,
        destroyed: false,
        componentKeys: [],
        resourceKeys: [],
        previousRef: previousKnown.get(id) ?? null,
        currentRef: null,
      };
      byId.set(id, change);
    }
    return change;
  };

  for (const id of invalidatedIds) ensure(id);

  for (const id of diff.entities.created) {
    ensure(id).created = true;
  }

  for (const id of diff.entities.destroyed) {
    ensure(id).destroyed = true;
  }

  for (const [key, changes] of Object.entries(diff.components)) {
    for (const [id] of changes.set) {
      ensure(id).componentKeys.push(key);
    }
    for (const id of changes.removed) {
      ensure(id).componentKeys.push(key);
    }
  }

  for (const [key, changes] of Object.entries(diff.resources)) {
    for (const [id] of changes.set) {
      ensure(id).resourceKeys.push(key);
    }
    for (const id of changes.removed) {
      ensure(id).resourceKeys.push(key);
    }
  }

  return [...byId.values()]
    .sort((a, b) => a.id - b.id)
    .map((change) => ({
      ...change,
      componentKeys: uniqueSorted(change.componentKeys),
      resourceKeys: uniqueSorted(change.resourceKeys),
      currentRef: world.getEntityRef(change.id),
    }));
}

function uniqueSorted(values: string[]): string[] {
  return [...new Set(values)].sort((a, b) => a.localeCompare(b));
}

function refKey(ref: EntityRef): string {
  return `${ref.id}:${ref.generation}`;
}
