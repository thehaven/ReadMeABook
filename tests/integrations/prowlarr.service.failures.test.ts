/**
 * Component: Prowlarr Integration Service — searchWithVariations failure classification
 * Documentation: documentation/phase3/prowlarr.md
 *
 * These tests pin the service boundary contract that the search-indexers processor
 * depends on: a failed query MUST throw, a query that simply found nothing MUST NOT.
 * Before this fix every per-query error was swallowed into `[]`, so an unreachable
 * Prowlarr (three-day ECONNREFUSED outage, 2026-11-24) looked identical to
 * "no such audiobook exists" all the way up to the request status.
 *
 * The first test drives the real class over real HTTP against a closed local port
 * (127.0.0.1:9) — no live network, no stubbed search method.
 */

import { describe, expect, it, vi } from 'vitest';
import { ProwlarrService } from '@/lib/integrations/prowlarr.service';

// Port 9 (discard) is never bound here: the connection is refused immediately,
// which is exactly the outage signature we need to classify.
const DEAD_BASE_URL = 'http://127.0.0.1:9';

const torrentResult = (guid: string) => ({
  guid,
  indexer: 'IndexerA',
  title: `Release ${guid}`,
  size: 50 * 1024 * 1024,
  seeders: 5,
  publishDate: new Date(),
  downloadUrl: `https://example.com/${guid}.torrent`,
  protocol: 'torrent',
});

describe('ProwlarrService.searchWithVariations failure classification', () => {
  it('throws when every query variation fails against an unreachable Prowlarr', async () => {
    const service = new ProwlarrService(DEAD_BASE_URL, 'test-api-key');

    // "Book" yields exactly two variations: "Book Author" and "Book".
    await expect(service.searchWithVariations('Book', 'Author')).rejects.toThrow(
      /All 2 search queries failed: .*ECONNREFUSED/
    );
  });

  it('resolves with an empty list when every query succeeds but returns nothing', async () => {
    // The distinguishing case: zero hits is NOT an infrastructure failure.
    const service = new ProwlarrService(DEAD_BASE_URL, 'test-api-key');
    const searchSpy = vi.spyOn(service, 'search').mockResolvedValue([]);

    const results = await service.searchWithVariations('Book', 'Author');

    expect(results).toEqual([]);
    expect(searchSpy).toHaveBeenCalledTimes(2);
  });

  it('tolerates partial failures and returns the results that succeeded', async () => {
    // Title with a colon produces three variations: "Book: Part Two Author",
    // "Book: Part Two" and the cleaned core title "Book".
    const service = new ProwlarrService(DEAD_BASE_URL, 'test-api-key');
    const searchSpy = vi
      .spyOn(service, 'search')
      .mockRejectedValueOnce(new Error('connect ECONNREFUSED 127.0.0.1:9'))
      .mockRejectedValueOnce(new Error('connect ECONNREFUSED 127.0.0.1:9'))
      .mockResolvedValueOnce([torrentResult('guid-a'), torrentResult('guid-a')]);

    const results = await service.searchWithVariations('Book: Part Two', 'Author');

    expect(searchSpy).toHaveBeenCalledTimes(3);
    expect(results).toHaveLength(1); // deduplicated by guid
  });

  it('reports "Unknown error" when every variation throws a non-Error value', async () => {
    const service = new ProwlarrService(DEAD_BASE_URL, 'test-api-key');
    vi.spyOn(service, 'search').mockRejectedValue('boom');

    await expect(service.searchWithVariations('Book', 'Author')).rejects.toThrow(
      'All 2 search queries failed: Unknown error'
    );
  });

  it('uses the first failing variation message when several fail with different errors', async () => {
    const service = new ProwlarrService(DEAD_BASE_URL, 'test-api-key');
    vi.spyOn(service, 'search')
      .mockRejectedValueOnce(new Error('connect ECONNREFUSED 127.0.0.1:9'))
      .mockRejectedValueOnce(new Error('Prowlarr request timed out after 120000ms'));

    const error = await service.searchWithVariations('Book', 'Author').catch((err: unknown) => err);

    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe(
      'All 2 search queries failed: connect ECONNREFUSED 127.0.0.1:9'
    );
  });
});
