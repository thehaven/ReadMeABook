/**
 * Component: Download Client Timeout Constants
 * Documentation: documentation/phase3/download-clients.md
 *
 * Some indexers (e.g. YGGtorrent) enforce a ~30s wait before allowing
 * .torrent file downloads. Measured normal fetches complete in ~3s, but
 * transient upstream spikes exceeded the previous 60s ceiling; external
 * fetches get a longer budget than LAN control-plane calls.
 */

/** Timeout for local download client API calls and RSS fetches (ms) */
export const DOWNLOAD_CLIENT_TIMEOUT = 60000;

/**
 * Timeout for external Prowlarr .torrent fetches, including manual redirects (ms).
 *
 * Evidence: live Prowlarr download URLs from inside readmeabook completed in
 * 2.99-4.09s across six probes; two separate downloads still hit the old 60s
 * ceiling during transient indexer latency. 180s matches upstream's tuned
 * budget while leaving local RPC calls on the shorter timeout.
 */
export const PROWLARR_DOWNLOAD_TIMEOUT = 180000;

/**
 * Timeout for Prowlarr API search queries (ms).
 *
 * Evidence: a 20-minute post-deploy window at 120s produced 262 query
 * timeouts and 72 search failures with zero ECONNREFUSED. The 180s ceiling
 * matches upstream's tuned search budget without changing ranking or match
 * accuracy thresholds.
 */
export const PROWLARR_SEARCH_TIMEOUT = 180000;
