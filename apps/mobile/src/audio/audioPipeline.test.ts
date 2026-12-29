import type { DbExecutor } from '@mora/core/db';
import { describe, expect, it, vi } from 'vitest';
import {
  computeTtsCacheKey,
  DEFAULT_EXTERNAL_TTS_CONFIG,
  runAudioPlaybackPipeline,
  validateExternalTtsInput,
} from './audioPipeline.ts';

function fakeWordsDb(row: { pack_id: string; offset: number; length: number } | null): DbExecutor {
  return {
    kind: 'expo-sqlite',
    target: 'words',
    query: vi.fn(async () => []),
    queryOne: vi.fn(async () => row as never),
    execute: vi.fn(async () => ({ changes: 0, lastInsertRowId: 0 })),
    batch: vi.fn(async () => []),
    atomicBatch: vi.fn(async () => []),
    writeTransaction: vi.fn(async () => {
      throw new Error('unused');
    }),
    transaction: vi.fn(async () => {
      throw new Error('unused');
    }),
    getDataVersion: vi.fn(async () => 0),
    close: vi.fn(async () => undefined),
  };
}

describe('Mobile 4-tier audio playback pipeline', () => {
  it('prefers offline mpack slice first', async () => {
    const playClip = vi.fn(async () => true);
    const speakFallback = vi.fn();
    const tier = await runAudioPlaybackPipeline(
      {
        text: 'deposit',
        accent: 'us',
        wordsDb: fakeWordsDb({ pack_id: 'ky-cet6-v1', offset: 1024, length: 4096 }),
        targetType: 'word',
        targetId: 42,
      },
      {
        isNativeAvailable: true,
        playClip,
        speakFallback,
        getCachedUri: () => null,
        writeCacheBytes: () => null,
        loadTtsConfig: async () => ({ config: DEFAULT_EXTERNAL_TTS_CONFIG, apiKey: '' }),
      },
    );
    expect(tier).toBe('mpack');
    expect(playClip).toHaveBeenCalledWith('mpack://ky-cet6-v1/1024/4096');
    expect(speakFallback).not.toHaveBeenCalled();
  });

  it('hits permanent tts-cache on second call after LAN Kokoro synthesis', async () => {
    const cache = new Map<string, string>();
    const playClip = vi.fn(async () => true);
    const speakFallback = vi.fn();
    const fakeOgg = new Uint8Array(256).fill(0x4f);
    const fetchMock = vi.fn(async () => new Response(fakeOgg, { status: 200 }));

    const config = {
      ...DEFAULT_EXTERNAL_TTS_CONFIG,
      provider: 'lan_kokoro' as const,
      lanBaseUrl: 'http://192.168.1.8:8880',
    };

    const adapters = {
      isNativeAvailable: true,
      playClip,
      speakFallback,
      getCachedUri: (k: string) => cache.get(k) ?? null,
      writeCacheBytes: (k: string, bytes: Uint8Array) => {
        expect(bytes.byteLength).toBe(256);
        const uri = `file:///doc/tts-cache/${k}.ogg`;
        cache.set(k, uri);
        return uri;
      },
      loadTtsConfig: async () => ({ config, apiKey: 'lan-secret' }),
      fetchImpl: fetchMock as unknown as typeof fetch,
    };

    // First call: synthesizes via LAN Kokoro and caches permanently
    const tier1 = await runAudioPlaybackPipeline({ text: 'ubiquitous', accent: 'us' }, adapters);
    expect(tier1).toBe('remote_tts');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // Second call: hits permanent cache with zero network requests
    const tier2 = await runAudioPlaybackPipeline({ text: 'ubiquitous', accent: 'us' }, adapters);
    expect(tier2).toBe('cache');
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const expectedKey = computeTtsCacheKey({
      provider: 'kokoro',
      voice: 'af_heart',
      speed: 1,
      text: 'ubiquitous',
    });
    expect(cache.has(expectedKey)).toBe(true);
  });

  it('escapes XML safely for Azure SSML and falls back to speech when remote fails', async () => {
    const speakFallback = vi.fn();
    let capturedBody = '';
    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      capturedBody = String(init?.body ?? '');
      return new Response(null, { status: 503 });
    });

    const tier = await runAudioPlaybackPipeline(
      { text: 'R&D <test>', accent: 'uk' },
      {
        isNativeAvailable: true,
        playClip: async () => true,
        speakFallback,
        getCachedUri: () => null,
        writeCacheBytes: () => null,
        loadTtsConfig: async () => ({
          config: {
            ...DEFAULT_EXTERNAL_TTS_CONFIG,
            provider: 'azure',
            azureRegion: 'eastasia',
          },
          apiKey: 'az-key',
        }),
        fetchImpl: fetchMock as unknown as typeof fetch,
      },
    );

    expect(tier).toBe('speech');
    expect(capturedBody).toContain('R&amp;D &lt;test&gt;');
    expect(speakFallback).toHaveBeenCalledWith('R&D <test>', 'uk');
  });

  it('validates LAN URL and Azure region inputs', () => {
    expect(
      validateExternalTtsInput({
        provider: 'lan_kokoro',
        lanBaseUrl: 'ftp://bad',
        azureRegion: '',
      }),
    ).not.toBeNull();
    expect(
      validateExternalTtsInput({
        provider: 'lan_kokoro',
        lanBaseUrl: 'http://192.168.1.5:8880',
        azureRegion: '',
      }),
    ).toBeNull();
    expect(
      validateExternalTtsInput({ provider: 'azure', lanBaseUrl: '', azureRegion: 'east asia!' }),
    ).not.toBeNull();
    expect(
      validateExternalTtsInput({ provider: 'azure', lanBaseUrl: '', azureRegion: 'eastasia' }),
    ).toBeNull();
  });
});
