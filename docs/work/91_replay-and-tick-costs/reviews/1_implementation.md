# Review 1: implementation

## Target

civ-engine `d172cd99e96ddc4274592374f69f5b323c2c9b99..de0c1a36bdc5deb22d8259640af6a78623ff80ea`. Check the five replay repairs from [round 0](0_implementation.md).

## Reviewers and coverage

A fresh independent read-only Codex reviewer (replay_fix_check) examined the changes and corresponding tests. This recheck covered F0 to F4. It did not rerun the whole suite.

## Reports

### replay_fix_check

**Pass.** All five findings are resolved at `de0c1a36bdc5deb22d8259640af6a78623ff80ea` against `d172cd99e96ddc4274592374f69f5b323c2c9b99`. All 135 tests in seven focused suites passed. No material side effects found within scope.

- F0 sorts a filtered copy and preserves the original recording. `src/session-bundle-diff.ts:428–430`, `tests/session-self-check-coverage.test.ts:92–109`
- F1 validates tick bounds and safe, unique per-tick sequences while allowing pending input. `src/session-replay-commands.ts:12–43`, `tests/session-replay-submissions.test.ts:46–79`
- F2 preserves valid reads through the durable checkpoint and still rejects corruption inside it. `src/session-continuity.ts:19–41`, `tests/session-self-check-coverage.test.ts:111–124`. Matches unchanged `src/session-bundle.ts:147–166`.
- F3 gives the terminal checkpoint precedence at zero steps. `src/session-bundle-diff.ts:394,420–422`, `tests/scenario-bundle.test.ts:33–52`
- F4 allows validator-only rejection and stops accidental acceptance before stepping. `src/session-replay-commands.ts:58–69`, `tests/session-replay-submissions.test.ts:81–108`. Confirmed against unchanged `src/world-commands.ts:84–95`.

Minor comment drift at `src/session-bundle-diff.ts:412–413` omits the zero-step exception documented just below. No edits or heavy gates.

## Findings and disposition

F0 to F4 confirmed fixed by replay_fix_check. F5 (replay_fix_check) is a minor wording issue. The tie rule immediately below the general case documents the exception and the scenario test exercises it. No further code round needed.

## Verification

At de0c1a3 the reviewer ran 135 checks. The coordinator separately ran 244 affected tests, type checking, lint and build. Repeat all gates on the final tree.

## Round outcome

The replay changes pass the bounded recheck and can proceed to the full distribution checks.
