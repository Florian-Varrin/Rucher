---
name: feature
kind: plan
mode: fork
---

How to work from the plan on:

- the plan does its own research: no research step before it;
- implement: cold;
- review: cold, in a loop with the implement, 3 rounds at most;
- when findings are still open after 3 rounds sent back, the reviewer is promoted to implement and finishes the fixes;
- the plan ends with a final verify step, written last, whose `deps` are all the other steps;
- the suites of the waves and the risky steps get their verify steps as the plan contract says.
