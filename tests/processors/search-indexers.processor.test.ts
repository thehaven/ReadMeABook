/**
 * Component: Search Indexers Processor Tests
 * Documentation: documentation/backend/services/jobs.md
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPrismaMock } from '../helpers/prisma';
import { createJobQueueMock } from '../helpers/job-queue';
import { variations } from '../helpers/prowlarr-outcome';

const prismaMock = createPrismaMock();
const configMock = vi.hoisted(() => ({
  get: vi.fn(),
  getAudibleRegion: vi.fn().mockResolvedValue('us'),
  getPreferredLanguage: vi.fn().mockResolvedValue('en'),
  getLanguagePenaltyScore: vi.fn().mockResolvedValue(0),
}));
const jobQueueMock = createJobQueueMock();
const prowlarrMock = vi.hoisted(() => ({ search: vi.fn(), searchWithVariations: vi.fn() }));
// Escape hatch so a test can hand the processor a REAL ProwlarrService instance
// (pointed at a dead port) instead of a stubbed method. That is what proves the
// 'Prowlarr search failed (N/M groups errored)' branch is reachable in production:
// the processor only ever catches what the real service actually throws.
const prowlarrRef = vi.hoisted(() => ({ current: null as unknown }));

vi.mock('@/lib/db', () => ({
  prisma: prismaMock,
}));

vi.mock('@/lib/services/config.service', () => ({
  getConfigService: () => configMock,
}));

vi.mock('@/lib/services/job-queue.service', () => ({
  getJobQueueService: () => jobQueueMock,
}));

vi.mock('@/lib/integrations/prowlarr.service', () => ({
  getProwlarrService: async () => prowlarrRef.current ?? prowlarrMock,
}));

vi.mock('@/lib/integrations/audible.service', () => ({
  getAudibleService: () => ({ getRuntime: vi.fn().mockResolvedValue(null) }),
}));

describe('processSearchIndexers', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    prowlarrRef.current = null;
    configMock.getAudibleRegion.mockResolvedValue('us');
    // Default to empty blocklist so the filter is a no-op unless a test overrides.
    prismaMock.blockedRelease.findMany.mockResolvedValue([]);
  });

  it('marks request awaiting_search when no results found', async () => {
    configMock.get.mockImplementation(async (key: string) => {
      if (key === 'prowlarr_indexers') {
        return JSON.stringify([{ id: 1, name: 'Indexer', protocol: 'torrent', priority: 10, categories: [3030] }]);
      }
      return null;
    });
    prowlarrMock.searchWithVariations.mockResolvedValue(variations([]));
    prismaMock.request.update.mockResolvedValue({});

    const { processSearchIndexers } = await import('@/lib/processors/search-indexers.processor');
    const result = await processSearchIndexers({
      requestId: 'req-1',
      audiobook: { id: 'a1', title: 'Book', author: 'Author' },
      jobId: 'job-1',
    });

    expect(result.success).toBe(false);
    expect(prismaMock.request.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'awaiting_search' }),
      })
    );
  });

  it('queues download job when results are ranked', async () => {
    configMock.get.mockImplementation(async (key: string) => {
      if (key === 'prowlarr_indexers') {
        return JSON.stringify([{ id: 1, name: 'Indexer', protocol: 'torrent', priority: 10, categories: [3030] }]);
      }
      if (key === 'indexer_flag_config') {
        return JSON.stringify([]);
      }
      return null;
    });

    prowlarrMock.searchWithVariations.mockResolvedValue(
      variations([
        {
          indexer: 'Indexer',
          indexerId: 1,
          title: 'Book - Author',
          size: 50 * 1024 * 1024,
          seeders: 10,
          publishDate: new Date(),
          downloadUrl: 'magnet:?xt=urn:btih:abc',
          guid: 'guid-1',
          format: 'M4B',
        },
      ])
    );

    prismaMock.request.update.mockResolvedValue({});

    const { processSearchIndexers } = await import('@/lib/processors/search-indexers.processor');
    const result = await processSearchIndexers({
      requestId: 'req-2',
      audiobook: { id: 'a2', title: 'Book', author: 'Author' },
      jobId: 'job-2',
    });

    expect(result.success).toBe(true);
    expect(jobQueueMock.addDownloadJob).toHaveBeenCalledWith(
      'req-2',
      { id: 'a2', title: 'Book', author: 'Author' },
      expect.objectContaining({ title: 'Book - Author' })
    );
  });

  it('fails when no indexers are configured', async () => {
    configMock.get.mockResolvedValue(null);
    prismaMock.request.update.mockResolvedValue({});

    const { processSearchIndexers } = await import('@/lib/processors/search-indexers.processor');
    await expect(
      processSearchIndexers({
        requestId: 'req-3',
        audiobook: { id: 'a3', title: 'Book', author: 'Author' },
        jobId: 'job-3',
      })
    ).rejects.toThrow('No indexers configured');

    expect(prismaMock.request.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'failed' }),
      })
    );
  });

  it('filters out blocklisted releases by name (case-insensitive) before ranking', async () => {
    configMock.get.mockImplementation(async (key: string) => {
      if (key === 'prowlarr_indexers') {
        return JSON.stringify([{ id: 1, name: 'Indexer', protocol: 'torrent', priority: 10, categories: [3030] }]);
      }
      if (key === 'indexer_flag_config') return JSON.stringify([]);
      return null;
    });

    prowlarrMock.searchWithVariations.mockResolvedValue(variations([
      {
        indexer: 'Indexer',
        indexerId: 1,
        title: 'BAD Release - Author',
        size: 50 * 1024 * 1024,
        seeders: 10,
        publishDate: new Date(),
        downloadUrl: 'magnet:?xt=urn:btih:bad',
        guid: 'guid-bad',
        format: 'M4B',
      },
      {
        indexer: 'Indexer',
        indexerId: 1,
        title: 'Good Release - Author',
        size: 50 * 1024 * 1024,
        seeders: 20,
        publishDate: new Date(),
        downloadUrl: 'magnet:?xt=urn:btih:good',
        guid: 'guid-good',
        format: 'M4B',
      },
    ]));

    // Blocklist contains the bad release with lowercased key — must match case-insensitively.
    prismaMock.blockedRelease.findMany.mockResolvedValue([
      { id: 'b1', releaseKey: 'bad release - author', releaseHash: null },
    ]);
    prismaMock.request.update.mockResolvedValue({});

    const { processSearchIndexers } = await import('@/lib/processors/search-indexers.processor');
    const result = await processSearchIndexers({
      requestId: 'req-filter-name',
      audiobook: { id: 'a-filter', title: 'Good Release', author: 'Author' },
      jobId: 'job-filter-name',
    });

    expect(result.success).toBe(true);
    expect(jobQueueMock.addDownloadJob).toHaveBeenCalledTimes(1);
    expect(jobQueueMock.addDownloadJob).toHaveBeenCalledWith(
      'req-filter-name',
      expect.objectContaining({ id: 'a-filter' }),
      expect.objectContaining({ title: 'Good Release - Author' })
    );
  });

  it('filters out blocklisted releases by infoHash even when title differs', async () => {
    configMock.get.mockImplementation(async (key: string) => {
      if (key === 'prowlarr_indexers') {
        return JSON.stringify([{ id: 1, name: 'Indexer', protocol: 'torrent', priority: 10, categories: [3030] }]);
      }
      if (key === 'indexer_flag_config') return JSON.stringify([]);
      return null;
    });

    prowlarrMock.searchWithVariations.mockResolvedValue(variations([
      {
        indexer: 'Indexer',
        indexerId: 1,
        title: 'Some Other Title - Author',
        size: 50 * 1024 * 1024,
        seeders: 10,
        publishDate: new Date(),
        downloadUrl: 'magnet:?xt=urn:btih:abc',
        guid: 'guid-hash-bad',
        infoHash: 'abc123',
        format: 'M4B',
      },
      {
        indexer: 'Indexer',
        indexerId: 1,
        title: 'Good Release - Author',
        size: 50 * 1024 * 1024,
        seeders: 20,
        publishDate: new Date(),
        downloadUrl: 'magnet:?xt=urn:btih:def',
        guid: 'guid-hash-good',
        infoHash: 'def456',
        format: 'M4B',
      },
    ]));

    prismaMock.blockedRelease.findMany.mockResolvedValue([
      { id: 'b2', releaseKey: 'unrelated key', releaseHash: 'abc123' },
    ]);
    prismaMock.request.update.mockResolvedValue({});

    const { processSearchIndexers } = await import('@/lib/processors/search-indexers.processor');
    const result = await processSearchIndexers({
      requestId: 'req-filter-hash',
      audiobook: { id: 'a-filter-hash', title: 'Good Release', author: 'Author' },
      jobId: 'job-filter-hash',
    });

    expect(result.success).toBe(true);
    expect(jobQueueMock.addDownloadJob).toHaveBeenCalledWith(
      'req-filter-hash',
      expect.anything(),
      expect.objectContaining({ title: 'Good Release - Author' })
    );
  });

  it('uses blocklist-exhaustion message when every candidate is blocked', async () => {
    configMock.get.mockImplementation(async (key: string) => {
      if (key === 'prowlarr_indexers') {
        return JSON.stringify([{ id: 1, name: 'Indexer', protocol: 'torrent', priority: 10, categories: [3030] }]);
      }
      if (key === 'indexer_flag_config') return JSON.stringify([]);
      return null;
    });

    prowlarrMock.searchWithVariations.mockResolvedValue(variations([
      {
        indexer: 'Indexer',
        indexerId: 1,
        title: 'Bad Release One',
        size: 50 * 1024 * 1024,
        seeders: 10,
        publishDate: new Date(),
        downloadUrl: 'magnet:?xt=urn:btih:1',
        guid: 'g1',
        format: 'M4B',
      },
      {
        indexer: 'Indexer',
        indexerId: 1,
        title: 'Bad Release Two',
        size: 50 * 1024 * 1024,
        seeders: 5,
        publishDate: new Date(),
        downloadUrl: 'magnet:?xt=urn:btih:2',
        guid: 'g2',
        format: 'M4B',
      },
    ]));

    prismaMock.blockedRelease.findMany.mockResolvedValue([
      { id: 'b1', releaseKey: 'bad release one', releaseHash: null },
      { id: 'b2', releaseKey: 'bad release two', releaseHash: null },
    ]);
    prismaMock.request.update.mockResolvedValue({});

    const { processSearchIndexers } = await import('@/lib/processors/search-indexers.processor');
    const result = await processSearchIndexers({
      requestId: 'req-exhausted',
      audiobook: { id: 'a-exhausted', title: 'Bad Release', author: 'Author' },
      jobId: 'job-exhausted',
    });

    expect(result.success).toBe(false);
    expect(result.message).toMatch(/No usable releases — 2 candidates tried, all blocked/);
    expect(prismaMock.request.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'awaiting_search',
          errorMessage: 'No usable releases — 2 candidates tried, all blocked',
        }),
      })
    );
    expect(jobQueueMock.addDownloadJob).not.toHaveBeenCalled();
  });

  it('distinguishes an unreachable Prowlarr from a genuine zero-hit search', async () => {
    // Two indexer category sets => two search groups, both of which fail with a
    // connection error (the 3-day outage scenario this fix addresses).
    configMock.get.mockImplementation(async (key: string) => {
      if (key === 'prowlarr_indexers') {
        return JSON.stringify([
          { id: 1, name: 'Indexer One', protocol: 'torrent', priority: 10, audiobookCategories: [3030] },
          { id: 2, name: 'Indexer Two', protocol: 'usenet', priority: 10, audiobookCategories: [3030, 3010] },
        ]);
      }
      if (key === 'indexer_flag_config') return JSON.stringify([]);
      return null;
    });

    prowlarrMock.searchWithVariations.mockRejectedValue(new Error('connect ECONNREFUSED 127.0.0.1:9696'));
    prismaMock.request.update.mockResolvedValue({});

    const { processSearchIndexers } = await import('@/lib/processors/search-indexers.processor');
    const result = await processSearchIndexers({
      requestId: 'req-backend-down',
      audiobook: { id: 'a-down', title: 'Book', author: 'Author' },
      jobId: 'job-down',
    });

    // Retry scheduling is unaffected: still awaiting_search + success:false.
    expect(result.success).toBe(false);
    expect(result.requestId).toBe('req-backend-down');
    expect(result.message).toContain('Prowlarr search failed');
    expect(result.message).not.toContain('No torrents/nzbs found');

    expect(prismaMock.request.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'awaiting_search',
          errorMessage:
            'Prowlarr search failed (2/2 groups errored): connect ECONNREFUSED 127.0.0.1:9696. Will retry automatically.',
        }),
      })
    );
    expect(jobQueueMock.addDownloadJob).not.toHaveBeenCalled();
  });

  it('keeps the "No torrents/nzbs found" message when searches succeed but return nothing', async () => {
    configMock.get.mockImplementation(async (key: string) => {
      if (key === 'prowlarr_indexers') {
        return JSON.stringify([{ id: 1, name: 'Indexer', protocol: 'torrent', priority: 10, categories: [3030] }]);
      }
      return null;
    });
    prowlarrMock.searchWithVariations.mockResolvedValue(variations([]));
    prismaMock.request.update.mockResolvedValue({});

    const { processSearchIndexers } = await import('@/lib/processors/search-indexers.processor');
    const result = await processSearchIndexers({
      requestId: 'req-zero-hits',
      audiobook: { id: 'a-zero', title: 'Book', author: 'Author' },
      jobId: 'job-zero',
    });

    expect(result.success).toBe(false);
    expect(result.message).toBe('No torrents/nzbs found, queued for re-search');
    expect(prismaMock.request.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'awaiting_search',
          errorMessage: 'No torrents/nzbs found. Will retry automatically.',
        }),
      })
    );
  });

  it('keeps blocklist-exhaustion message precedence when a group also errors', async () => {
    configMock.get.mockImplementation(async (key: string) => {
      if (key === 'prowlarr_indexers') {
        return JSON.stringify([
          { id: 1, name: 'Indexer One', protocol: 'torrent', priority: 10, audiobookCategories: [3030] },
          { id: 2, name: 'Indexer Two', protocol: 'usenet', priority: 10, audiobookCategories: [3030, 3010] },
        ]);
      }
      if (key === 'indexer_flag_config') return JSON.stringify([]);
      return null;
    });

    // First group returns a single candidate that is blocklisted; second group errors.
    prowlarrMock.searchWithVariations
      .mockResolvedValueOnce(variations([
        {
          indexer: 'Indexer One',
          indexerId: 1,
          title: 'Bad Release One',
          size: 50 * 1024 * 1024,
          seeders: 10,
          publishDate: new Date(),
          downloadUrl: 'magnet:?xt=urn:btih:1',
          guid: 'g1',
          format: 'M4B',
        },
      ]))
      .mockRejectedValueOnce(new Error('connect ECONNREFUSED 127.0.0.1:9696'));

    prismaMock.blockedRelease.findMany.mockResolvedValue([
      { id: 'b1', releaseKey: 'bad release one', releaseHash: null },
    ]);
    prismaMock.request.update.mockResolvedValue({});

    const { processSearchIndexers } = await import('@/lib/processors/search-indexers.processor');
    const result = await processSearchIndexers({
      requestId: 'req-blocked-and-errored',
      audiobook: { id: 'a-blocked-errored', title: 'Bad Release', author: 'Author' },
      jobId: 'job-blocked-errored',
    });

    expect(result.success).toBe(false);
    // Blocklist branch keeps precedence, but the outage counts are appended so a
    // partial infrastructure failure is never lost behind the blocklist message.
    expect(result.message).toBe(
      'No usable releases — 1 candidates tried, all blocked (1/2 groups also errored: connect ECONNREFUSED 127.0.0.1:9696)'
    );
    expect(result.message).not.toContain('Prowlarr search failed');
  });

  it('still selects a result when only some groups error (retry path unaffected)', async () => {
    configMock.get.mockImplementation(async (key: string) => {
      if (key === 'prowlarr_indexers') {
        return JSON.stringify([
          { id: 1, name: 'Indexer One', protocol: 'torrent', priority: 10, audiobookCategories: [3030] },
          { id: 2, name: 'Indexer Two', protocol: 'usenet', priority: 10, audiobookCategories: [3030, 3010] },
        ]);
      }
      if (key === 'indexer_flag_config') return JSON.stringify([]);
      return null;
    });

    prowlarrMock.searchWithVariations
      .mockRejectedValueOnce(new Error('connect ECONNREFUSED 127.0.0.1:9696'))
      .mockResolvedValueOnce(variations([
        {
          indexer: 'Indexer Two',
          indexerId: 2,
          title: 'Book - Author',
          size: 50 * 1024 * 1024,
          seeders: 10,
          publishDate: new Date(),
          downloadUrl: 'magnet:?xt=urn:btih:abc',
          guid: 'guid-partial',
          format: 'M4B',
        },
      ]));

    prismaMock.request.update.mockResolvedValue({});

    const { processSearchIndexers } = await import('@/lib/processors/search-indexers.processor');
    const result = await processSearchIndexers({
      requestId: 'req-partial-failure',
      audiobook: { id: 'a-partial', title: 'Book', author: 'Author' },
      jobId: 'job-partial',
    });

    expect(result.success).toBe(true);
    expect(jobQueueMock.addDownloadJob).toHaveBeenCalledWith(
      'req-partial-failure',
      expect.objectContaining({ id: 'a-partial' }),
      expect.objectContaining({ title: 'Book - Author' })
    );
    // FIX-4: a search that had to give up a whole group still succeeds, but the
    // message says so — admins must not read it as a clean, complete search.
    expect(result.message).toBe(
      'Found 1 quality matches, selected best torrent (degraded: 1/2 groups errored)'
    );
    // Success clears the stale error state left by the errored group / earlier passes.
    expect(prismaMock.request.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: { id: 'req-partial-failure' },
        data: expect.objectContaining({ errorMessage: null }),
      })
    );
  });

  it('reports "Unknown error" when a group throws a non-Error value', async () => {
    configMock.get.mockImplementation(async (key: string) => {
      if (key === 'prowlarr_indexers') {
        return JSON.stringify([{ id: 1, name: 'Indexer', protocol: 'torrent', priority: 10, categories: [3030] }]);
      }
      return null;
    });
    // A thrown non-Error (string) must not produce a blank or "[object Object]" message.
    prowlarrMock.searchWithVariations.mockRejectedValue('connect ECONNREFUSED 127.0.0.1:9696');
    prismaMock.request.update.mockResolvedValue({});

    const { processSearchIndexers } = await import('@/lib/processors/search-indexers.processor');
    const result = await processSearchIndexers({
      requestId: 'req-non-error',
      audiobook: { id: 'a-non-error', title: 'Book', author: 'Author' },
      jobId: 'job-non-error',
    });

    expect(result.success).toBe(false);
    expect(result.message).toBe(
      'Prowlarr search failed (1/1 groups errored): Unknown error. Will retry automatically.'
    );
  });

  it('reports the first group error and the full errored/total count', async () => {
    configMock.get.mockImplementation(async (key: string) => {
      if (key === 'prowlarr_indexers') {
        return JSON.stringify([
          { id: 1, name: 'Indexer One', protocol: 'torrent', priority: 10, audiobookCategories: [3030] },
          { id: 2, name: 'Indexer Two', protocol: 'usenet', priority: 10, audiobookCategories: [3030, 3010] },
        ]);
      }
      return null;
    });
    prowlarrMock.searchWithVariations
      .mockRejectedValueOnce(new Error('connect ECONNREFUSED 127.0.0.1:9696'))
      .mockRejectedValueOnce(new Error('Prowlarr request timed out after 120000ms'));
    prismaMock.request.update.mockResolvedValue({});

    const { processSearchIndexers } = await import('@/lib/processors/search-indexers.processor');
    const result = await processSearchIndexers({
      requestId: 'req-first-error',
      audiobook: { id: 'a-first-error', title: 'Book', author: 'Author' },
      jobId: 'job-first-error',
    });

    expect(result.success).toBe(false);
    expect(result.message).toBe(
      'Prowlarr search failed (2/2 groups errored): connect ECONNREFUSED 127.0.0.1:9696. Will retry automatically.'
    );
  });

  it('surfaces a dead Prowlarr end-to-end through the real ProwlarrService', async () => {
    // Contract test: no stubbed search method. The processor receives a REAL
    // ProwlarrService pointed at a closed local port, so the outage path below is
    // the same code path production takes when Prowlarr is unreachable.
    const prowlarrModule = await vi.importActual<typeof import('@/lib/integrations/prowlarr.service')>(
      '@/lib/integrations/prowlarr.service'
    );
    prowlarrRef.current = new prowlarrModule.ProwlarrService('http://127.0.0.1:9', 'test-api-key');

    configMock.get.mockImplementation(async (key: string) => {
      if (key === 'prowlarr_indexers') {
        return JSON.stringify([{ id: 1, name: 'Indexer', protocol: 'torrent', priority: 10, categories: [3030] }]);
      }
      return null;
    });
    prismaMock.request.update.mockResolvedValue({});

    const { processSearchIndexers } = await import('@/lib/processors/search-indexers.processor');
    const result = await processSearchIndexers({
      requestId: 'req-e2e-dead-prowlarr',
      audiobook: { id: 'a-e2e', title: 'Book', author: 'Author' },
      jobId: 'job-e2e',
    });

    expect(result.success).toBe(false);
    expect(result.message).toContain('Prowlarr search failed (1/1 groups errored)');
    expect(result.message).toContain('All 2 search queries failed');
    expect(result.message).toContain('ECONNREFUSED');
    expect(result.message).not.toContain('No torrents/nzbs found');

    expect(prismaMock.request.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'awaiting_search',
          errorMessage: expect.stringContaining('Prowlarr search failed (1/1 groups errored)'),
        }),
      })
    );
    expect(jobQueueMock.addDownloadJob).not.toHaveBeenCalled();
  });

  it('reports a degraded zero-result search as degraded, not as clean zero-hits', async () => {
    // FIX-4: every group answered, but one query variation inside a group
    // failed. Zero results is NOT then evidence that nothing exists.
    configMock.get.mockImplementation(async (key: string) => {
      if (key === 'prowlarr_indexers') {
        return JSON.stringify([{ id: 1, name: 'Indexer', protocol: 'torrent', priority: 10, categories: [3030] }]);
      }
      return null;
    });
    prowlarrMock.searchWithVariations.mockResolvedValue(
      variations([], { totalQueries: 3, erroredQueries: 1, queryErrors: ['timeout of 60000ms exceeded'] })
    );
    prismaMock.request.update.mockResolvedValue({});

    const { processSearchIndexers } = await import('@/lib/processors/search-indexers.processor');
    const result = await processSearchIndexers({
      requestId: 'req-degraded-zero',
      audiobook: { id: 'a-degraded-zero', title: 'Book', author: 'Author' },
      jobId: 'job-degraded-zero',
    });

    expect(result.success).toBe(false);
    expect(result.message).toBe(
      'Prowlarr search degraded (1/3 query variations failed): timeout of 60000ms exceeded. Will retry automatically.'
    );
    expect(result.message).not.toBe('No torrents/nzbs found, queued for re-search');
    expect(prismaMock.request.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'awaiting_search',
          errorMessage:
            'Prowlarr search degraded (1/3 query variations failed): timeout of 60000ms exceeded. Will retry automatically.',
        }),
      })
    );
  });

  it('keeps the separator in a degraded no-quality-match message', async () => {
    configMock.get.mockImplementation(async (key: string) => {
      if (key === 'prowlarr_indexers') {
        return JSON.stringify([{ id: 1, name: 'Indexer', protocol: 'torrent', priority: 10, categories: [3030] }]);
      }
      if (key === 'indexer_flag_config') return JSON.stringify([]);
      return null;
    });
    prowlarrMock.searchWithVariations.mockResolvedValue(
      variations(
        [
          {
            indexer: 'Indexer',
            indexerId: 1,
            title: 'Unrelated release',
            size: 50 * 1024 * 1024,
            seeders: 0,
            publishDate: new Date(),
            downloadUrl: 'magnet:?xt=urn:btih:unrelated',
            guid: 'guid-unrelated',
            format: 'OTHER',
          },
        ],
        { totalQueries: 3, erroredQueries: 1, queryErrors: ['timeout of 60000ms exceeded'] }
      )
    );
    prismaMock.request.update.mockResolvedValue({});

    const { processSearchIndexers } = await import('@/lib/processors/search-indexers.processor');
    const result = await processSearchIndexers({
      requestId: 'req-degraded-no-quality',
      audiobook: { id: 'a-degraded-no-quality', title: 'Book', author: 'Author' },
      jobId: 'job-degraded-no-quality',
    });

    expect(result.success).toBe(false);
    expect(result.message).toBe(
      'No quality matches found (degraded: 1/3 query variations failed), queued for re-search'
    );
    expect(result.message).not.toContain('found(degraded:');
    expect(prismaMock.request.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'awaiting_search',
          errorMessage: 'No quality matches found (degraded: 1/3 query variations failed). Will retry automatically.',
        }),
      })
    );
  });

  it('keeps a transient escaped failure retryable instead of marking it failed', async () => {
    // FIX-3. The 2026-11-27 incident: seven long-stale requests were each killed
    // by one 'timeout of 60000ms exceeded'. `failed` is terminal — nothing ever
    // retries it — so a dependency timeout must leave the request in the
    // retryable awaiting_search state, with the reason recorded.
    configMock.get.mockImplementation(async (key: string) => {
      if (key === 'prowlarr_indexers') {
        return JSON.stringify([{ id: 1, name: 'Indexer', protocol: 'torrent', priority: 10, categories: [3030] }]);
      }
      return null;
    });
    prismaMock.request.findUnique.mockRejectedValue(new Error('timeout of 60000ms exceeded'));
    prismaMock.request.update.mockResolvedValue({});

    const { processSearchIndexers } = await import('@/lib/processors/search-indexers.processor');

    // The original error still propagates: the queue owns its own retry accounting.
    await expect(
      processSearchIndexers({
        requestId: 'req-transient-escape',
        audiobook: { id: 'a-transient', title: 'Book', author: 'Author' },
        jobId: 'job-transient',
      })
    ).rejects.toThrow('timeout of 60000ms exceeded');

    expect(prismaMock.request.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: { id: 'req-transient-escape' },
        data: expect.objectContaining({
          status: 'awaiting_search',
          errorMessage: 'timeout of 60000ms exceeded',
        }),
      })
    );
    expect(
      prismaMock.request.update.mock.calls.some(
        ([args]: [{ data?: { status?: string } }]) => args?.data?.status === 'failed'
      )
    ).toBe(false);
  });

  it('still marks a terminal escaped failure as failed', async () => {
    // A condition that will never resolve on its own (bad configuration, a code
    // bug) must stay terminal, otherwise a permanently broken request sits in the
    // retry queue forever and the admin never sees it flagged.
    configMock.get.mockImplementation(async (key: string) => {
      if (key === 'prowlarr_indexers') {
        return JSON.stringify([{ id: 1, name: 'Indexer', protocol: 'torrent', priority: 10, categories: [3030] }]);
      }
      return null;
    });
    prismaMock.request.findUnique.mockRejectedValue(
      new Error('Cannot read properties of undefined (reading \'categories\')')
    );
    prismaMock.request.update.mockResolvedValue({});

    const { processSearchIndexers } = await import('@/lib/processors/search-indexers.processor');

    await expect(
      processSearchIndexers({
        requestId: 'req-terminal-escape',
        audiobook: { id: 'a-terminal', title: 'Book', author: 'Author' },
        jobId: 'job-terminal',
      })
    ).rejects.toThrow(/Cannot read properties of undefined/);

    expect(prismaMock.request.update).toHaveBeenLastCalledWith(
      expect.objectContaining({
        where: { id: 'req-terminal-escape' },
        data: expect.objectContaining({ status: 'failed' }),
      })
    );
  });

  it('never persists a blank errorMessage for a message-less error', async () => {
    configMock.get.mockImplementation(async (key: string) => {
      if (key === 'prowlarr_indexers') {
        return JSON.stringify([{ id: 1, name: 'Indexer', protocol: 'torrent', priority: 10, categories: [3030] }]);
      }
      return null;
    });
    prismaMock.request.findUnique.mockRejectedValue(new Error(''));
    prismaMock.request.update.mockResolvedValue({});

    const { processSearchIndexers } = await import('@/lib/processors/search-indexers.processor');

    await expect(
      processSearchIndexers({
        requestId: 'req-blank-message',
        audiobook: { id: 'a-blank', title: 'Book', author: 'Author' },
        jobId: 'job-blank',
      })
    ).rejects.toThrow();

    const lastUpdate = prismaMock.request.update.mock.calls.at(-1)?.[0] as { data: { errorMessage: string } };
    expect(lastUpdate.data.errorMessage).toBe('Unknown error');
    expect(lastUpdate.data.errorMessage).not.toBe('');
  });

  it('still enqueues the download when the errorMessage-clearing write fails', async () => {
    // The clearing write is housekeeping. A DB hiccup inside it must not throw,
    // escalate to the outer catch, and take a good selected release down.
    configMock.get.mockImplementation(async (key: string) => {
      if (key === 'prowlarr_indexers') {
        return JSON.stringify([{ id: 1, name: 'Indexer', protocol: 'torrent', priority: 10, categories: [3030] }]);
      }
      if (key === 'indexer_flag_config') return JSON.stringify([]);
      return null;
    });
    prowlarrMock.searchWithVariations.mockResolvedValue(
      variations([
        {
          indexer: 'Indexer',
          indexerId: 1,
          title: 'Book - Author',
          size: 50 * 1024 * 1024,
          seeders: 10,
          publishDate: new Date(),
          downloadUrl: 'magnet:?xt=urn:btih:clear',
          guid: 'guid-clear',
          format: 'M4B',
        },
      ])
    );
    prismaMock.request.update.mockImplementation(
      async (args: { data?: { errorMessage?: unknown } }) => {
        if (args?.data && args.data.errorMessage === null) {
          throw new Error('connect ECONNREFUSED 127.0.0.1:5432');
        }
        return {};
      }
    );

    const { processSearchIndexers } = await import('@/lib/processors/search-indexers.processor');
    const result = await processSearchIndexers({
      requestId: 'req-clear-fails',
      audiobook: { id: 'a-clear', title: 'Book', author: 'Author' },
      jobId: 'job-clear',
    });

    expect(result.success).toBe(true);
    expect(jobQueueMock.addDownloadJob).toHaveBeenCalledTimes(1);
    expect(
      prismaMock.request.update.mock.calls.some(
        ([args]: [{ data?: { status?: string } }]) => args?.data?.status === 'failed'
      )
    ).toBe(false);
  });
});


