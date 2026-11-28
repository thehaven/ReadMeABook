/**
 * Component: Search Failure Classification Tests
 * Documentation: documentation/phase3/prowlarr.md
 *
 * Pins the transient/terminal boundary the search-indexers processor relies on.
 * Production evidence (2026-11-27): seven long-stale requests were marked
 * terminal 'failed' — a state no retry path ever revisits — because a single
 * 60-second download-client timeout escaped the processor's outer catch.
 * Every one of them was a dependency being briefly unreachable, i.e. exactly
 * the case that must stay `awaiting_search`.
 */

import { describe, expect, it } from 'vitest';
import {
  classifySearchFailure,
  isTransientSearchFailure,
  type SearchFailureKind,
} from '@/lib/utils/search-error-classification';

describe('search failure classification — transient (keep retrying)', () => {
  it('classifies the literal production message "timeout of 60000ms exceeded" as transient', () => {
    // Verbatim string from the 2026-11-27 incident (axios, DOWNLOAD_CLIENT_TIMEOUT=60000).
    const error = new Error('timeout of 60000ms exceeded');

    expect(isTransientSearchFailure(error)).toBe(true);
    expect(classifySearchFailure(error)).toBe('transient');
  });

  it.each([
    ['undici connect timeout', 'UND_ERR_CONNECT_TIMEOUT'],
    ['ETIMEDOUT message', 'Connect Timeout Error (attempted address: prowlarr.lan:9696, timeout: 60000ms)'],
    ['EAI_AGAIN DNS temporary failure', 'getaddrinfo EAI_AGAIN prowlarr.lan'],
    ['human timed out wording', 'Prowlarr request timed out after 120000ms'],
    ['socket hang up', 'socket hang up'],
    ['axios network error', 'Network Error'],
  ])('classifies %s as transient', (_label, message) => {
    expect(isTransientSearchFailure(new Error(message))).toBe(true);
  });

  it.each([
    ['ECONNREFUSED', 'connect ECONNREFUSED 127.0.0.1:9696'],
    ['ECONNRESET', 'read ECONNRESET'],
    ['EPIPE', 'write EPIPE'],
    ['EHOSTUNREACH', 'connect EHOSTUNREACH 10.0.0.1:9696'],
    ['ENETUNREACH', 'connect ENETUNREACH 10.0.0.1:9696'],
  ])('classifies %s as transient', (_label, message) => {
    expect(isTransientSearchFailure(new Error(message))).toBe(true);
  });

  it('classifies structured Node error codes even when the message carries no code', () => {
    const error = Object.assign(new Error('request to Prowlarr failed'), { code: 'ETIMEDOUT' });

    expect(isTransientSearchFailure(error)).toBe(true);
  });

  it.each([
    ['DNS lookup failure', 'getaddrinfo ENOTFOUND prowlarr.lan'],
    ['connect attempt to an unresolvable host', 'connect ENOTFOUND 10.11.12.13:9696'],
    ['ENOTFOUND carried as code with hostname in message', 'ENOTFOUND prowlarr.lan'],
  ])('classifies %s as transient', (_label, message) => {
    const error = Object.assign(new Error(message), { code: 'ENOTFOUND' });

    expect(isTransientSearchFailure(error)).toBe(true);
  });

  it('looks through the cause chain (undici/axios wrap the real failure)', () => {
    const root = new Error('connect ECONNREFUSED 127.0.0.1:9696');
    const wrapped = new Error('Failed to search Prowlarr', { cause: root });

    expect(isTransientSearchFailure(wrapped)).toBe(true);
  });

  it('classifies the service-boundary throw (all variations failed) as transient', () => {
    // searchWithVariations composes the first underlying reason into its message,
    // so a full outage still reads as the outage that caused it.
    const error = new Error('All 2 search queries failed: connect ECONNREFUSED 127.0.0.1:9696');

    expect(classifySearchFailure(error)).toBe('transient');
  });

  it('classifies upstream gateway statuses (502/503/504) as transient', () => {
    const error = Object.assign(new Error('Request failed with status code 503'), {
      response: { status: 503 },
    });

    expect(isTransientSearchFailure(error)).toBe(true);
  });
});

describe('search failure classification — terminal (mark the request failed)', () => {
  it.each([
    ['rejected credentials', 'Failed to search Prowlarr: Request failed with status code 401'],
    ['missing configuration', 'No indexers configured. Please configure indexers in settings.'],
    ['malformed indexer config', 'Unexpected token o in JSON at position 1'],
    ['an empty message', ''],
  ])('classifies %s as terminal', (_label, message) => {
    const error = new Error(message);

    expect(isTransientSearchFailure(error)).toBe(false);
    expect(classifySearchFailure(error)).toBe('terminal');
  });

  it.each([
    ['403 is an authorisation problem, not an outage', 403],
    ['404 is a routing problem, not an outage', 404],
  ])('does not treat %s as transient', (_label, status) => {
    const error = Object.assign(new Error(`Request failed with status code ${status}`), {
      response: { status },
    });

    expect(isTransientSearchFailure(error)).toBe(false);
  });

  it('treats a bare ENOTFOUND with no connect/DNS context as terminal', () => {
    // Judgement call, documented in the classifier: ENOTFOUND on a plain
    // getaddrinfo/connect path means "a host we could not reach right now".
    // An ENOTFOUND with no connect/DNS context at all cannot be attributed to
    // name resolution, so it must not keep a request retryable forever.
    expect(isTransientSearchFailure(new Error('ENOTFOUND'))).toBe(false);
    expect(classifySearchFailure({ code: 'ENOTFOUND' } as unknown as Error)).toBe('terminal');
  });

  it.each([
    ['a thrown string', 'boom'],
    ['null', null],
    ['undefined', undefined],
    ['a plain object', { thing: true }],
  ])('classifies %s as terminal rather than crashing', (_label, thrown) => {
    expect(isTransientSearchFailure(thrown)).toBe(false);
    expect(classifySearchFailure(thrown)).toBe('terminal');
  });

  it('stops walking the cause chain at the depth limit', () => {
    // Pathological deep chains must terminate; anything past the limit is not
    // inspected, so this wrapper is classified on its own (terminal) merits.
    let error: Error = new Error('Unexpected token o in JSON at position 1');
    for (let i = 0; i < 12; i++) {
      error = new Error(`wrapped ${i}`, { cause: error });
    }

    const kind: SearchFailureKind = classifySearchFailure(error);
    expect(kind).toBe('terminal');
  });
});
