/* ── Custom HLS.js Loader for Android Capacitor (Fast XHR with Native CapacitorHttp CORS Fallback) ── */

import { CapacitorHttp } from '@capacitor/core';
import type Hls from 'hls.js';
import type {
  HlsConfig,
  Loader,
  LoaderCallbacks,
  LoaderConfiguration,
  LoaderContext,
  LoaderResponse,
  LoaderStats,
} from 'hls.js';
import { isValidExternalHttpUrl } from '../../shared/validation.mjs';
import { base64ToUint8Array } from './nativeFetch';

const utf8Decoder = new TextDecoder('utf-8');
const utf8Encoder = new TextEncoder();
const BROWSER_UA =
  'Mozilla/5.0 (Linux; Android 13; Tablet) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const MAX_CORS_FALLBACK_HOSTS = 64;
const CORS_FALLBACK_TTL_MS = 15 * 60 * 1000;

const defaultCorsFallbackHosts = new Map<string, number>();

export interface CapacitorHttpLike {
  request(options: {
    url: string;
    method: string;
    headers?: Record<string, string>;
    responseType?: 'arraybuffer' | 'text' | 'json' | 'blob' | 'document';
    connectTimeout?: number;
    readTimeout?: number;
  }): Promise<{
    status: number;
    data: unknown;
    url?: string;
    headers?: Record<string, string>;
  }>;
}

export interface CapacitorHlsLoaderOptions {
  httpClient?: CapacitorHttpLike;
  fallbackHosts?: Map<string, number>;
  now?: () => number;
  perfNow?: () => number;
  maxFallbackHosts?: number;
  fallbackTtlMs?: number;
}

function getHostKey(url: string): string {
  try {
    return new URL(url).host.toLowerCase();
  } catch {
    return '';
  }
}

function hasHeaderCaseInsensitive(headers: Record<string, string>, target: string): boolean {
  const lower = target.toLowerCase();
  return Object.keys(headers).some(k => k.toLowerCase() === lower);
}

function hasValidFallbackHost(
  cache: Map<string, number>,
  hostKey: string,
  nowMs: number,
  ttlMs: number
): boolean {
  if (!hostKey) return false;
  const expiresAt = cache.get(hostKey);
  if (expiresAt === undefined) return false;
  if (expiresAt <= nowMs) {
    cache.delete(hostKey);
    return false;
  }
  // Refresh LRU order on hit
  cache.delete(hostKey);
  cache.set(hostKey, nowMs + ttlMs);
  return true;
}

function recordFallbackHost(
  cache: Map<string, number>,
  hostKey: string,
  nowMs: number,
  ttlMs: number,
  maxSize: number
): void {
  if (!hostKey) return;
  for (const [k, exp] of cache.entries()) {
    if (exp <= nowMs) cache.delete(k);
  }
  cache.delete(hostKey);
  while (cache.size >= maxSize) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
  cache.set(hostKey, nowMs + ttlMs);
}

export function createCapacitorHlsLoader(
  DefaultLoader: HlsConfig['loader'],
  options: CapacitorHlsLoaderOptions = {}
): HlsConfig['loader'] {
  const httpClient: CapacitorHttpLike = options.httpClient || CapacitorHttp;
  const fallbackHosts = options.fallbackHosts || defaultCorsFallbackHosts;
  const now = options.now || (() => Date.now());
  const perfNow = options.perfNow || (() => (typeof performance !== 'undefined' ? performance.now() : Date.now()));
  const maxFallbackHosts = options.maxFallbackHosts ?? MAX_CORS_FALLBACK_HOSTS;
  const fallbackTtlMs = options.fallbackTtlMs ?? CORS_FALLBACK_TTL_MS;

  class CapacitorFallbackLoader implements Loader<LoaderContext> {
    private inner: Loader<LoaderContext>;
    private aborted = false;
    private destroyed = false;
    private usingNative = false;
    private loadSeq = 0;
    private nativeHeaders = new Map<string, string>();
    private activeNativeAbort: (() => void) | null = null;
    public context: LoaderContext | null = null;
    public stats: LoaderStats;

    constructor(config: HlsConfig) {
      this.inner = new DefaultLoader(config);
      this.stats = this.inner.stats;
    }

    destroy(): void {
      this.destroyed = true;
      this.aborted = true;
      this.loadSeq += 1;
      this.activeNativeAbort = null;
      this.nativeHeaders.clear();
      this.inner.destroy();
    }

    abort(): void {
      this.aborted = true;
      this.loadSeq += 1;
      if (this.usingNative) {
        const notifyAbort = this.activeNativeAbort;
        this.activeNativeAbort = null;
        notifyAbort?.();
      } else {
        this.inner.abort();
      }
    }

    getCacheAge(): number | null {
      if (this.usingNative) {
        const ageRaw = this.nativeHeaders.get('age');
        if (ageRaw !== undefined) {
          const parsed = Number.parseFloat(ageRaw);
          return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
        }
        return null;
      }
      return this.inner.getCacheAge ? this.inner.getCacheAge() : null;
    }

    getResponseHeader(name: string): string | null {
      if (this.usingNative) {
        return this.nativeHeaders.get(String(name || '').toLowerCase()) ?? null;
      }
      return this.inner.getResponseHeader ? this.inner.getResponseHeader(name) : null;
    }

    load(
      context: LoaderContext,
      config: LoaderConfiguration,
      callbacks: LoaderCallbacks<LoaderContext>
    ): void {
      const seq = ++this.loadSeq;
      this.context = context;
      this.aborted = false;
      this.usingNative = false;
      this.activeNativeAbort = null;
      this.nativeHeaders.clear();

      if (!isValidExternalHttpUrl(context.url)) {
        const t = perfNow();
        const errStats: LoaderStats = {
          aborted: false,
          loaded: 0,
          retry: 0,
          total: 0,
          chunkCount: 0,
          bwEstimate: 0,
          loading: { start: t, first: t, end: t },
          parsing: { start: 0, end: 0 },
          buffering: { start: 0, first: 0, end: 0 },
        };
        this.stats = errStats;
        callbacks.onError({ code: 400, text: 'Blocked or invalid stream URL' }, context, null, errStats);
        return;
      }

      const hostKey = getHostKey(context.url);
      if (hasValidFallbackHost(fallbackHosts, hostKey, now(), fallbackTtlMs)) {
        void this.loadViaCapacitorHttp(context, config, callbacks, seq, hostKey);
        return;
      }

      const wrappedCallbacks: LoaderCallbacks<LoaderContext> = {
        ...callbacks,
        onSuccess: (response, stats, ctx, networkDetails) => {
          if (seq !== this.loadSeq || this.aborted || this.destroyed) return;
          callbacks.onSuccess(response, stats, ctx, networkDetails);
        },
        onError: (response, errContext, networkDetails, stats) => {
          if (seq !== this.loadSeq || this.aborted || this.destroyed) return;
          // Status 0 in Android WebView XHR typically indicates a CORS block on an otherwise live IPTV stream
          if (response.code === 0) {
            void this.loadViaCapacitorHttp(errContext, config, callbacks, seq, hostKey);
            return;
          }
          callbacks.onError(response, errContext, networkDetails, stats);
        },
        onTimeout: (stats, ctx, networkDetails) => {
          if (seq !== this.loadSeq || this.aborted || this.destroyed) return;
          callbacks.onTimeout(stats, ctx, networkDetails);
        },
      };

      this.inner.load(context, config, wrappedCallbacks);
      this.stats = this.inner.stats;
    }

    private async loadViaCapacitorHttp(
      context: LoaderContext,
      config: LoaderConfiguration,
      callbacks: LoaderCallbacks<LoaderContext>,
      seq: number,
      hostKey: string
    ): Promise<void> {
      this.usingNative = true;
      this.nativeHeaders.clear();
      const start = perfNow();
      const stats: LoaderStats = {
        aborted: false,
        loaded: 0,
        retry: 0,
        total: 0,
        chunkCount: 0,
        bwEstimate: 0,
        loading: { start, first: start, end: start },
        parsing: { start: 0, end: 0 },
        buffering: { start: 0, first: 0, end: 0 },
      };
      this.stats = stats;
      this.activeNativeAbort = () => {
        stats.aborted = true;
        callbacks.onAbort?.(stats, context, null);
      };

      if (!isValidExternalHttpUrl(context.url)) {
        this.activeNativeAbort = null;
        callbacks.onError({ code: 400, text: 'Blocked or invalid stream URL' }, context, null, stats);
        return;
      }

      const headers: Record<string, string> = { ...(context.headers || {}) };
      if (!hasHeaderCaseInsensitive(headers, 'user-agent')) {
        headers['User-Agent'] = BROWSER_UA;
      }
      if (typeof context.rangeStart === 'number' && typeof context.rangeEnd === 'number') {
        headers.Range = `bytes=${context.rangeStart}-${context.rangeEnd - 1}`;
      }

      const timeoutMs = Math.max(
        5000,
        Math.min(30000, config.loadPolicy?.maxLoadTimeMs || 15000)
      );

      try {
        const res = await httpClient.request({
          url: context.url,
          method: 'GET',
          headers,
          responseType: 'arraybuffer',
          connectTimeout: timeoutMs,
          readTimeout: timeoutMs,
        });

        if (seq !== this.loadSeq || this.aborted || this.destroyed) {
          return;
        }
        this.activeNativeAbort = null;

        const rawEnd = perfNow();
        const end = Math.max(rawEnd, start + 1);
        const elapsed = end - start;
        stats.loading.first = start + Math.max(0.5, elapsed * 0.4);
        stats.loading.end = end;

        if (res.headers && typeof res.headers === 'object') {
          for (const [k, v] of Object.entries(res.headers)) {
            if (typeof v === 'string') {
              this.nativeHeaders.set(k.toLowerCase(), v);
            }
          }
        }

        if (typeof res.url === 'string' && res.url.trim() && !isValidExternalHttpUrl(res.url)) {
          callbacks.onError({ code: 400, text: 'Blocked redirect target' }, context, null, stats);
          return;
        }

        const status = typeof res.status === 'number' ? res.status : 0;
        if (status < 200 || status >= 300) {
          callbacks.onError({ code: status, text: `HTTP ${status}` }, context, null, stats);
          return;
        }

        // Only cache host for native CORS fallback after a confirmed 2xx response
        recordFallbackHost(fallbackHosts, hostKey, now(), fallbackTtlMs, maxFallbackHosts);

        let bytes: Uint8Array;
        if (typeof res.data === 'string') {
          try {
            bytes = base64ToUint8Array(res.data);
          } catch {
            bytes = utf8Encoder.encode(res.data);
          }
        } else if (res.data instanceof ArrayBuffer) {
          bytes = new Uint8Array(res.data);
        } else if (res.data instanceof Uint8Array) {
          bytes = res.data;
        } else {
          bytes = new Uint8Array(0);
        }

        stats.loaded = bytes.byteLength;
        stats.total = bytes.byteLength;
        stats.chunkCount = bytes.byteLength > 0 ? 1 : 0;
        const transferMs = Math.max(1, stats.loading.end - stats.loading.first);
        if (bytes.byteLength > 0) {
          stats.bwEstimate = Math.round((bytes.byteLength * 8 * 1000) / transferMs);
        }

        const isBinary = context.responseType === 'arraybuffer';
        const data: string | ArrayBuffer = isBinary
          ? (bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer)
          : utf8Decoder.decode(bytes);

        const safeResponseUrl =
          typeof res.url === 'string' && res.url.trim() ? res.url : context.url;
        const loaderResponse: LoaderResponse = {
          url: safeResponseUrl,
          data,
        };
        callbacks.onSuccess(loaderResponse, stats, context, null);
      } catch (err) {
        if (seq !== this.loadSeq || this.aborted || this.destroyed) {
          return;
        }
        this.activeNativeAbort = null;
        callbacks.onError(
          { code: 0, text: String((err as Error)?.message || err || 'Native HTTP error') },
          context,
          null,
          stats
        );
      }
    }
  }

  return CapacitorFallbackLoader as unknown as typeof Hls.DefaultConfig.loader;
}
