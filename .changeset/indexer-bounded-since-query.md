---
"@iln/indexer": patch
---

Avoid scanning full contract history in `ILNEventIndexer.getEventsSince`. When no cursor is supplied, query Horizon in descending order (`order=desc`) and stop paginating as soon as a page crosses the inclusive cutoff boundary, returning matching events in stable ascending order. Also add optional `GetEventsSinceOptions.cursor` to resume forward (`order=asc`) from a known paging token and validate timestamps before issuing requests.
