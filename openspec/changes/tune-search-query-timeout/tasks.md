# Tasks

## 1. Tune the Prowlarr query timeout

- [x] 1.1 Add `PROWLARR_SEARCH_TIMEOUT = 180000` to `src/lib/constants/download-timeouts.ts` with JSDoc recording the post-deploy evidence and upstream 180s alignment. Verification: fresh diff shows the new constant while `DOWNLOAD_CLIENT_TIMEOUT` and `PROWLARR_DOWNLOAD_TIMEOUT` remain unchanged.
- [x] 1.2 Remove the local `PROWLARR_TIMEOUT = 120000` constant from `src/lib/integrations/prowlarr.service.ts` and configure the Prowlarr axios client with `timeout: PROWLARR_SEARCH_TIMEOUT`. Verification: fresh diff shows the import change, local constant deletion, and client config update.

## 2. Pin the behaviour and verify the change

- [x] 2.1 Add the regression test `uses the tuned search timeout for Prowlarr API queries` in `tests/integrations/prowlarr.service.test.ts`. Verification: RED run before the source change failed with received `timeout: 120000` versus expected `180000`.
- [x] 2.2 Run the post-change gates on the modified files. Verification: targeted vitest reports 21/21 passing; `tsc --noEmit` exits 0; eslint comparison against HEAD shows zero new findings.

## Workflow follow-up

- Commit the change on `bugfix/search-query-timeout` after gates pass.
- Fast-forward merge into `fix/stability-and-scale` and push to origin under the existing explicit approval.
- Deploy via the Authority-mode `start.sh` after a fresh database snapshot and old image tag, then verify runtime health and timeout counts.
