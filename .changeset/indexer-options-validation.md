---
"@iln/indexer": patch
---

Validate `pageSize` (positive integer `>= 1`) and `timeoutMs` (positive finite number `> 0`) in `HorizonClient` and `EventIndexer` constructors before building Horizon URLs or abort timers, preventing malformed queries or silent infinite waits.
