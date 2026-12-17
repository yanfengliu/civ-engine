# Review 3: implementation

## Target

civ-engine `cc50d8e60c1f3df98097f91bd54eb5ab7033d407..a296cecc21cca5175d80d036b5ac8407995f0808`. Bounded check of F6 from [round 2](2_implementation.md).

## Reviewers and coverage

The independent reviewer engine_cost_review checked listener order, subscriptions, delivery isolation and disconnect behaviour on the repaired build.

## Reports

### engine_cost_review

**F6 passes** at `cc50d8e60c1f3df98097f91bd54eb5ab7033d407..a296cecc21cca5175d80d036b5ac8407995f0808`. `src/world-tick.ts:213–220` preserves initial callback order and skips functions absent at their turn. `src/render-adapter.ts:147–150` prevents an outer connection from installing a stale listener.

Eight Node 24 scenarios delivered ticks 1–5 once each and none after disconnect. Additional checks passed for removal, resubscription, delayed registration and isolated diff copies. Reconnecting during projection still sends the new snapshot before the original in-flight tick. The replacement listener receives its first diff next tick.

`git diff --check` passed. Read-only review used the existing 2.15.8 build. No heavy gates.

## Findings and disposition

F6 confirmed fixed. The callback that started the tick can still finish its delivery. A newly registered callback waits for the following diff. No new findings.

## Verification

The reviewer exercised the built code. The coordinator reproduced three separate failures on the prior revision, then verified 564 affected tests, typecheck, lint and build on the fix.

## Round outcome

Accept the repair for the full engine gates.
