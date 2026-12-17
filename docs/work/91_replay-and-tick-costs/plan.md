# Make recorded match checks reliable and reduce per-tick work

Status: active
Owner: Codex
Created: 2026-12-17
Updated: 2026-12-17

## Problem and outcome

A short recording on civ-engine 2.13.1 could return the wrong world for an invalid seek. A conflicting second row at the same tick and a change in whether a command was accepted both escaped verification. The game had to compare recorded submissions itself. Developers need to be able to distinguish invalid evidence, incomplete coverage and an actual simulation change.

## Scope

Codex owns the engine and game integration. Restore the failing CI prerequisite, improve replay checks and profile normal play. Preserve valid recordings, the persistent format and the distinction between a command being accepted and executing later. Keep the game rules in the consumer.

## Approach

Use small failing recordings to check the public APIs and run the same real game recording on the old and new engine. Verify acceptance decisions on the ordinary check. Make the more expensive check of every published diff optional because a redundant write can change the diff without changing a state checkpoint. Compare performance with identical saved inputs, including ordered results and callback behaviour.

## Acceptance criteria

- [x] Resolve the audit and documentation failures without weakening their controls.
- [x] Reject invalid seeks and conflicting evidence and report divergences at the relevant tick.
- [x] Demonstrate replay coverage and the difference between an extra write and a state mismatch on a real match.
- [x] Retain measured cost improvements with regression tests for mutation, callbacks and entity lifetimes.
- [ ] Review the integrated changes and verify the engine distribution and its downstream use.

## Implementation steps

- [x] Check the existing game pin, replay a recorded match and reproduce missed failures.
- [x] Fix the blockers and add replay diagnostics with Node and browser coverage.
- [x] Compare optimizations on the saved two- and four-player inputs.
- [ ] Run the engine gates, inspect the published distribution and verify the game against it.

## Outcome

The base was `a83fae645f4b59d97262f1547960d4f0b45c6a85`. The candidate through `d172cd99e96ddc4274592374f69f5b323c2c9b99` passed all eleven gates. The match covers 36,099 ticks, with 311 accepted commands and 13 rejections. With its original game logic the recorded execution and checkpoint evidence matched. Comparing every published diff also found three redundant writes to the empty human command queue. With newer scouting logic the first changed movement is at tick one.

The [independent replay review](reviews/0_implementation.md) found five gaps. The [repair check](reviews/1_implementation.md) confirmed them resolved through `de0c1a36bdc5deb22d8259640af6a78623ff80ea`, including validator-only rejections, old live tails and a scenario that ends at its initial tick.

The state scans and their JSON work accounted for 26.4% of non-idle, non-GC samples with 84 units and two players and 23.2% with 110 units and four players. The render adapter copied both full entity maps while processing small updates. The adapter now collects the previous identity of just the affected entities before projection starts. JSON validation compares a short list of ancestors until depth 16. It retains the deep path check for cycles and the two state scans for in-place mutation.

Five pairs of runs loaded the same two saves under engine 2.15.5 and 2.15.7, alternating which version ran first. The game was at `38b7e721c6210f82787be512ad5e87a8b722f9e9`. Each run advanced 300 ticks before timing 1,500 ticks. The two-player median fell from 5.14 to 4.79 ms per tick and the four-player median from 7.16 to 6.26. The final save hashes agreed across all runs of each map. The four-player version was slower in one pair. These local timings include the simulation and projection.

The [performance review](reviews/2_implementation.md) exposed a pre-existing duplicate delivery during reconnect. The [follow-up](reviews/3_implementation.md) confirmed the order and cleanup fix at `a296cecc21cca5175d80d036b5ac8407995f0808`. The [prerequisite review](reviews/4_implementation.md) confirmed the scope of the dependency repair and the four documentation controls.
