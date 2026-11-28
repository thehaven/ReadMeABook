# Tasks

## 1. Timeout policy

- [x] 1.1 Add `PROWLARR_DOWNLOAD_TIMEOUT = 180000` to `src/lib/constants/download-timeouts.ts` with a comment recording the measured ~3–4s normal fetch and transient >60s spikes; verify the constant is exported and `DOWNLOAD_CLIENT_TIMEOUT` remains 60000. <!-- id: task-1-add-external-timeout -->

## 2. Download client integrations

- [x] 2.1 Update Transmission's initial Prowlarr fetch and redirect fetch to use the external timeout, adding sanitized stage/elapsed diagnostics; verify the existing Transmission integration tests pass. <!-- id: task-2-transmission -->
- [x] 2.2 Update qBittorrent's initial Prowlarr fetch and redirect fetch to use the external timeout, adding sanitized stage/elapsed diagnostics; verify the existing qBittorrent integration tests pass. <!-- id: task-2-qbittorrent -->
- [x] 2.3 Update Deluge's initial Prowlarr fetch and redirect fetch to use the external timeout, adding sanitized stage/elapsed diagnostics; verify the existing Deluge integration tests pass. <!-- id: task-2-deluge -->

## 3. Contract coverage and gates

- [x] 3.1 Add or extend integration tests for all three clients asserting that both external fetch legs use `PROWLARR_DOWNLOAD_TIMEOUT` and that LAN client configuration remains at `DOWNLOAD_CLIENT_TIMEOUT`; verify with targeted vitest. <!-- id: task-3-timeout-contract-tests -->
- [x] 3.2 Run eslint on all touched source and test files, `tsc --noEmit` repo-wide, and `openspec validate tune-torrent-download-timeout --strict`; verify zero errors and valid status. <!-- id: task-3-static-gates -->

## Workflow follow-up

- Commit the change on `bugfix/download-timeout-tuning` after all gates are green.
- Merge and deploy only after explicit approval; take a verified `pg_dump` snapshot and tag the current image before any deployment.
