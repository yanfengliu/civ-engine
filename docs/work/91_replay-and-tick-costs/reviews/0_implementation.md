# Review 0: implementation

## Target

civ-engine `a83fae645f4b59d97262f1547960d4f0b45c6a85..d172cd99e96ddc4274592374f69f5b323c2c9b99`. Review the replay reader, coverage, command decision checks and opt-in diff diagnostics.

## Reviewers and coverage

An independent read-only Codex reviewer (review_replay_revision) inspected the engine source and ran built-engine probes. This review was scoped to replay. The audit prerequisite and distribution chain require separate checks.

## Reports

### review_replay_revision

**Verdict — hold `d172cd9` for replay corrections.** I reproduced five issues in the built engine and sent the examples to the coordinator.

- Reversed tick rows pass full verification but return the wrong snapshot. `src/session-continuity.ts:37–45`, `src/session-bundle-diff.ts:433–437`.
- Invalid submission ticks or duplicate command identities can silently pass. `src/session-replayer.ts:97–104`, `src/session-replay-commands.ts:32–42`.
- An uncheckpointed tail blocks recovery of older live exports. `src/session-continuity.ts:37–41`, `src/session-bundle.ts:147–166`.
- A genuine zero-step scenario can return different states from the two seek APIs. `src/session-replayer.ts:248–250`, `src/session-bundle-diff.ts:395–398,421–424`.
- A validator-only rejection throws `handler_missing` on matching replay. `src/session-replay-commands.ts:19–25`, `src/world-commands.ts:84–95`.

Twenty invalid-seek controls passed. A clean four-segment recording, changed rejection reason, replay-local numbering, transient tick diff and incomplete horizon also behaved correctly. No edits or full gates run. This review covers the requested revision only.

## Findings and disposition

- F0 (review_replay_revision) accepted. Fold a filtered copy in tick order to keep random access consistent with verification and leave the source intact. Fixed in `a614ee7e7aeaeed214c4e1e0475d74891f096dbc`.
- F1 (review_replay_revision) accepted. Validate ticks, safe sequence numbers and identity uniqueness at the replay boundary. Fixed in `0cce09e5203d21ff16215d96e04b590cabcdb24d`.
- F2 (review_replay_revision) accepted. Recover through the declared durable checkpoint when an old live recording contains later uncommitted steps. Fixed in `572c5df088e9e4d828ede228b229a68fcd5868ae`.
- F3 (review_replay_revision) accepted. Give the terminal snapshot precedence even when both snapshots have the same tick. Fixed in `b2839061893b2001e23c1313830ba4b449c7d9fe`.
- F4 (review_replay_revision) accepted. Allow rejections by a validator alone while keeping the guard on a missing execution handler. Fixed in `de0c1a36bdc5deb22d8259640af6a78623ff80ea`.

## Verification

The eleven local gates passed on d172cd9. The independent probes above showed gaps in their coverage. Regression tests accompany the individual repairs.

## Round outcome

Hold distribution pending the five repairs and a bounded recheck.
