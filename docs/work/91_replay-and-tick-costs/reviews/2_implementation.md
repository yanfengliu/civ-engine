# Review 2: implementation

## Target

civ-engine `6f9a1c72da2272996e44df7eaa1ba8c314876a50..cc50d8e60c1f3df98097f91bd54eb5ab7033d407`, the render update and JSON ancestry optimizations.

## Reviewers and coverage

Independent read-only Codex reviewer engine_cost_review compared the two built versions. The coordinator owns timing and the full gates. This review excluded previously checked replay code.

## Reports

### engine_cost_review

**Pass for `6f9a1c72da2272996e44df7eaa1ba8c314876a50..cc50d8e60c1f3df98097f91bd54eb5ab7033d407`.** No material regression found.

- `src/render-adapter.ts:216–233,338` captures touched identities before projector callbacks. Five paired 16-tick runs matched every message, projection and filter call, including ID reuse and reconnects from four callback types.
- `src/json.ts:42–68` retains the active ancestors when switching to a weak set and rechecks aliases after unwinding. All 390 paired Node 24 comparisons matched diagnostics and getter order through depth 1,024.
- **Pre-existing limitation.** Reconnecting during projection can emit two `renderTick` messages for the same tick in both versions. `src/world-tick.ts:213` iterates the live listener set. `tests/render-invalidation.test.ts:227` checks only the first message. Track this separately if single delivery is required.

`git diff --check` passed. Read-only review used the existing 2.15.5 and 2.15.7 builds. No heavy gates or independent timing runs.

## Findings and disposition

F6 (engine_cost_review) accepted. Reconnecting in a callback can deliver the same diff twice. An associated case also left a working listener after disconnecting during a snapshot send. Cover subscription order, removal, reconnect and disconnect in a separate repair. The timing changes themselves preserve prior delivery behaviour.

## Verification

The coordinator ran the 62 affected rendering and documentation tests at a0ff3d3 and 523 affected checks at cc50d8e along with typecheck, lint and build on both. Seven paired measurements of the 10,000-entity render workload showed a median 1.46 ms per single-entity update at 2.15.5 and 0.012 ms at 2.15.6. In nine paired scans of two saved states, 2.15.7 spent 16% and 17% less time validating them than 2.15.6. These are local measurements of individual operations.

## Round outcome

Keep the two performance changes and check the independent listener repair once.
