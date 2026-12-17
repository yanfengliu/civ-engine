# Review 5 — visibility cell indices

## Target

Check the two index queries in `07dfc221d1d0449945f84a9e99b8454e1e74d029` against the public position queries in 2.15.8. Preserve ordering, ownership of returned lists, metrics, state and the two distribution entry points.

## Reviewers and coverage

Codex `vision_read_review` ran an independent read-only comparison on both the Node and browser builds. The coordinator checked performance and documentation.

## Reports

The two builds agreed across 3,437 operations on sight sources, 10,000 comparisons of ordered lists and 60 reloads. Attempts to mutate outputs, source values and exported states did not alter later reads. The public member checks, metric counts and 2.16.0 version agreed.

## Findings and disposition

The reviewer identified two follow-ups. The README and guides omitted the new queries and the reference needed separate headings. The documentation fix covers both. The game's layered visibility map delegates to separate maps and must override both methods before it can rely on the new API. An inherited query would see empty base storage.

## Verification

Nine pairs of runs on each of two saved maps moved one sight source per update and read both lists for 400 iterations. Median time per iteration fell from 230.3 to 163.1 microseconds on the 60 by 36 map and from 272.1 to 135.2 on the 84 by 50 map. The hash covered the ordered indices, metrics and final state. These figures isolate the map operations. They do not measure whole simulation ticks.

## Round outcome

No engine blocker. The game needs a regression check of its override for ordinary players, building layers and other string keys.
