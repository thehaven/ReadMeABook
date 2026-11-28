# Tasks: Fix Search Failure Classification and Retryability

- [x] 1. Add `src/lib/utils/search-error-classification.ts`: `classifySearchFailure`, `isTransientSearchFailure`, `SearchFailureKind`, with the `ENOTFOUND` resolution-context rule and `cause` traversal to depth 5 <!-- id: task-1-search-failure-classifier -->
- [x] 2. Add `src/lib/utils/error-message.ts`: `describeError` (never blank) and `joinErrorDetail` (never a dangling separator) <!-- id: task-2-error-message-util -->
- [x] 3. Route the `search-indexers` processor outer catch through the classifier: transient → `awaiting_search` + `WARN`, terminal → `failed`; guard every status write so it cannot mask the original error <!-- id: task-3-processor-transient-terminal -->
- [x] 4. Guard the success-path `errorMessage: null` housekeeping write so a database hiccup cannot discard an already-selected release <!-- id: task-4-guard-housekeeping-write -->
- [x] 5. Add `src/lib/services/grouped-search.service.ts`: `runGroupedSearch`, `classifySearchOutcome`, `describeSearchFailure`, `describeSearchDegradation` <!-- id: task-5-grouped-search-service -->
- [x] 6. Change `ProwlarrService.searchWithVariations` to return `VariationSearchOutcome { results, totalQueries, erroredQueries, queryErrors }`, retaining the all-failed throw <!-- id: task-6-variation-search-outcome -->
- [x] 7. Convert `POST /api/audiobooks/search-torrents` to `runGroupedSearch` with distinct clean / degraded / failed messages <!-- id: task-7-search-torrents-route -->
- [x] 8. Convert `POST /api/requests/[id]/interactive-search` to `runGroupedSearch`, removing its private indexer-grouping loop and its unconditional "No torrents/nzbs found" <!-- id: task-8-interactive-search-route -->
- [x] 9. Migrate every remaining test double of `searchWithVariations` to the `variations()` builder (`tests/helpers/prowlarr-outcome.ts`) and add clean / degraded / failed payload assertions for both routes <!-- id: task-9-migrate-route-tests -->
- [x] 10. Add unit tests for the classifier and processor transient/terminal/blank-message/guarded-write behaviour; record the local-port proxy assumption in the integration failures suite <!-- id: task-10-classifier-and-processor-tests -->
- [ ] 11. Deferred follow-up (not in this change): design admin-UI surfacing of `errorMessage` for retryable (`awaiting_search`) failures — `RecentRequestsTable.tsx:702` and `RequestCard.tsx:216` are deliberately not widened here <!-- id: task-11-deferred-admin-ui-retryable-failures -->
