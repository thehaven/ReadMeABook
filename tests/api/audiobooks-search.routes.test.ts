/**
 * Component: Audiobooks Search Torrents API Route Tests
 * Documentation: documentation/testing.md
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { NextRequest } from 'next/server';
import { variations } from '../helpers/prowlarr-outcome';

/**
 * Doubles for the pieces of the request contract these route tests drive
 * directly. Declared once, and typed, so no call site needs an `any`.
 */
interface AuthRequestDouble {
  user: { id: string; role: string } | null;
  json: ReturnType<typeof vi.fn>;
}

/** Route handlers take a NextRequest; this route reads nothing off it. */
const nextRequest = (): NextRequest => ({}) as unknown as NextRequest;

let authRequest: AuthRequestDouble;

const requireAuthMock = vi.hoisted(() => vi.fn());
const configServiceMock = vi.hoisted(() => ({
  get: vi.fn(),
  getAudibleRegion: vi.fn().mockResolvedValue('us'),
}));
const prowlarrMock = vi.hoisted(() => ({
  search: vi.fn(),
  searchWithVariations: vi.fn(),
}));
const rankTorrentsMock = vi.hoisted(() => vi.fn());
const groupIndexersMock = vi.hoisted(() => vi.fn());
const groupDescriptionMock = vi.hoisted(() => vi.fn(() => 'Group'));

vi.mock('@/lib/middleware/auth', () => ({
  requireAuth: requireAuthMock,
}));

vi.mock('@/lib/services/config.service', () => ({
  getConfigService: () => configServiceMock,
}));

vi.mock('@/lib/integrations/prowlarr.service', () => ({
  getProwlarrService: async () => prowlarrMock,
}));

vi.mock('@/lib/utils/ranking-algorithm', () => ({
  rankTorrents: rankTorrentsMock,
}));

vi.mock('@/lib/utils/indexer-grouping', () => ({
  groupIndexersByCategories: groupIndexersMock,
  getGroupDescription: groupDescriptionMock,
}));

describe('Audiobooks search torrents route', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    configServiceMock.getAudibleRegion.mockResolvedValue('us');
    authRequest = {
      user: { id: 'user-1', role: 'user' },
      json: vi.fn(),
    };
    requireAuthMock.mockImplementation(
      (_req: unknown, handler: (req: AuthRequestDouble) => Promise<Response>) => handler(authRequest)
    );
  });

  it('returns error when no indexers are configured', async () => {
    authRequest.json.mockResolvedValue({ title: 'Title', author: 'Author' });
    configServiceMock.get.mockResolvedValueOnce(null);

    const { POST } = await import('@/app/api/audiobooks/search-torrents/route');
    const response = await POST(nextRequest());
    const payload = await response.json();

    expect(response.status).toBe(400);
    expect(payload.error).toBe('ConfigError');
  });

  it('returns ranked results with rank order', async () => {
    authRequest.json.mockResolvedValue({ title: 'Title', author: 'Author' });
    configServiceMock.get
      .mockResolvedValueOnce(JSON.stringify([{ id: 1, name: 'Indexer', protocol: 'torrent', priority: 10 }]))
      .mockResolvedValueOnce(null);

    groupIndexersMock.mockReturnValue({ groups: [{ categories: [1], indexerIds: [1] }], skippedIndexers: [] });
    prowlarrMock.searchWithVariations.mockResolvedValue(
      variations([{ title: 'Result', size: 100, indexer: 'Indexer', indexerId: 1 }])
    );
    rankTorrentsMock.mockReturnValue([
      {
        title: 'Result',
        size: 100,
        indexer: 'Indexer',
        indexerId: 1,
        score: 50,
        breakdown: { matchScore: 50, formatScore: 0, sizeScore: 0, seederScore: 0, notes: [] },
        bonusPoints: 0,
        bonusModifiers: [],
        finalScore: 50,
      },
    ]);

    const { POST } = await import('@/app/api/audiobooks/search-torrents/route');
    const response = await POST(nextRequest());
    const payload = await response.json();

    expect(payload.success).toBe(true);
    expect(payload.results[0].rank).toBe(1);
    expect(rankTorrentsMock).toHaveBeenCalled();
  });

  /**
   * Search outcome classification (FIX-4).
   *
   * `runGroupedSearch` is what tells an admin whether "nothing found" means the
   * indexers had nothing or Prowlarr never answered, so each of the three states
   * must produce a distinct message from this route. Request/response pairs are
   * spelled out per test.
   */

  it('says "No torrents/nzbs found" for a clean zero-hit search', async () => {
    // Request:  POST /api/audiobooks/search-torrents
    //           { "title": "Title", "author": "Author" }
    // Response: { "success": true, "results": [], "message": "No torrents/nzbs found" }
    authRequest.json.mockResolvedValue({ title: 'Title', author: 'Author' });
    configServiceMock.get
      .mockResolvedValueOnce(JSON.stringify([{ id: 1, name: 'Indexer', protocol: 'torrent', priority: 10 }]))
      .mockResolvedValueOnce(null);
    groupIndexersMock.mockReturnValue({ groups: [{ categories: [1], indexerIds: [1] }], skippedIndexers: [] });
    // Every query variation answered; none failed.
    prowlarrMock.searchWithVariations.mockResolvedValue(variations([]));

    const { POST } = await import('@/app/api/audiobooks/search-torrents/route');
    const response = await POST(nextRequest());
    const payload = await response.json();

    expect(response.status).toBe(200);
    expect(payload).toEqual({ success: true, results: [], message: 'No torrents/nzbs found' });
  });

  it('names the failing query variation when a search is degraded but answered nothing', async () => {
    // Request:  POST /api/audiobooks/search-torrents
    //           { "title": "Title", "author": "Author" }
    // Response: { "success": true, "results": [],
    //             "message": "Prowlarr search degraded (1/2 query variations failed): timeout of 60000ms exceeded" }
    authRequest.json.mockResolvedValue({ title: 'Title', author: 'Author' });
    configServiceMock.get
      .mockResolvedValueOnce(JSON.stringify([{ id: 1, name: 'Indexer', protocol: 'torrent', priority: 10 }]))
      .mockResolvedValueOnce(null);
    groupIndexersMock.mockReturnValue({ groups: [{ categories: [1], indexerIds: [1] }], skippedIndexers: [] });
    prowlarrMock.searchWithVariations.mockResolvedValue(
      variations([], { totalQueries: 2, erroredQueries: 1, queryErrors: ['timeout of 60000ms exceeded'] })
    );

    const { POST } = await import('@/app/api/audiobooks/search-torrents/route');
    const response = await POST(nextRequest());
    const payload = await response.json();

    expect(payload.success).toBe(true);
    expect(payload.results).toEqual([]);
    expect(payload.message).toBe(
      'Prowlarr search degraded (1/2 query variations failed): timeout of 60000ms exceeded'
    );
    // A partial outage must never be reported as the clean zero-hit message.
    expect(payload.message).not.toBe('No torrents/nzbs found');
  });

  it('names the errored groups when every indexer group fails', async () => {
    // Request:  POST /api/audiobooks/search-torrents
    //           { "title": "Title", "author": "Author" }
    // Response: { "success": true, "results": [],
    //             "message": "Prowlarr search failed (2/2 groups errored): connect ECONNREFUSED 127.0.0.1:9696" }
    authRequest.json.mockResolvedValue({ title: 'Title', author: 'Author' });
    configServiceMock.get
      .mockResolvedValueOnce(
        JSON.stringify([
          { id: 1, name: 'IndexerA', protocol: 'torrent', priority: 10 },
          { id: 2, name: 'IndexerB', protocol: 'usenet', priority: 10 },
        ])
      )
      .mockResolvedValueOnce(null);
    groupIndexersMock.mockReturnValue({
      groups: [
        { categories: [1], indexerIds: [1] },
        { categories: [2], indexerIds: [2] },
      ],
      skippedIndexers: [],
    });
    prowlarrMock.searchWithVariations.mockRejectedValue(
      new Error('All 2 search queries failed: connect ECONNREFUSED 127.0.0.1:9696')
    );

    const { POST } = await import('@/app/api/audiobooks/search-torrents/route');
    const response = await POST(nextRequest());
    const payload = await response.json();

    expect(payload.success).toBe(true);
    expect(payload.results).toEqual([]);
    expect(payload.message).toBe(
      'Prowlarr search failed (2/2 groups errored): All 2 search queries failed: connect ECONNREFUSED 127.0.0.1:9696'
    );
    expect(prowlarrMock.searchWithVariations).toHaveBeenCalledTimes(2);
  });

  it('appends the degradation tally to a message that did return results', async () => {
    // Request:  POST /api/audiobooks/search-torrents
    //           { "title": "Title", "author": "Author" }
    // Response: { "success": true, "results": [ … 1 ranked result … ],
    //             "message": "Found 1 results (degraded: 1/2 groups errored)" }
    authRequest.json.mockResolvedValue({ title: 'Title', author: 'Author' });
    configServiceMock.get
      .mockResolvedValueOnce(
        JSON.stringify([
          { id: 1, name: 'IndexerA', protocol: 'torrent', priority: 10 },
          { id: 2, name: 'IndexerB', protocol: 'usenet', priority: 10 },
        ])
      )
      .mockResolvedValueOnce(null);
    groupIndexersMock.mockReturnValue({
      groups: [
        { categories: [1], indexerIds: [1] },
        { categories: [2], indexerIds: [2] },
      ],
      skippedIndexers: [],
    });
    prowlarrMock.searchWithVariations
      .mockResolvedValueOnce(variations([{ title: 'Result', size: 100, indexer: 'Indexer', indexerId: 1 }]))
      .mockRejectedValueOnce(new Error('connect ECONNREFUSED 127.0.0.1:9696'));
    rankTorrentsMock.mockReturnValue([
      {
        title: 'Result',
        size: 100,
        indexer: 'Indexer',
        indexerId: 1,
        score: 50,
        breakdown: { matchScore: 50, formatScore: 0, sizeScore: 0, seederScore: 0, notes: [] },
        bonusPoints: 0,
        bonusModifiers: [],
        finalScore: 50,
      },
    ]);

    const { POST } = await import('@/app/api/audiobooks/search-torrents/route');
    const response = await POST(nextRequest());
    const payload = await response.json();

    expect(payload.success).toBe(true);
    expect(payload.results).toHaveLength(1);
    expect(payload.message).toBe('Found 1 results (degraded: 1/2 groups errored)');
  });
});


