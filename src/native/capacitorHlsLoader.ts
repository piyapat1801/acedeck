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
import { base64ToUint8Array } from './nativeFetch';

const utf8Decoder = new TextDecoder('utf-8');
const corsFallbackHosts = new Set<string>();

function getHostKey(url: string): string {
  try {
    return new URL(url).host.toLowerCase();
  } catch {
    return '';
  }
}

export function createCapacitorHlsLoader(
  DefaultLoader: HlsConfig['loader']
): HlsConfig['loader'] {
  class CapacitorFallbackLoader implements Loader<LoaderContext> {
    private inner: Loader<LoaderContext>;
    private aborted = false;
    private destroyed = false;
    private usingNative = false;
    public context: LoaderContext | null = null;
    public stats: LoaderStats;

    constructor(config: HlsConfig) {
      this.inner = new DefaultLoader(config);
      this.stats = this.inner.stats;
    }

    destroy(): void {
      this.destroyed = true;
      this.aborted = true;
      this.inner.destroy();
    }

    abort(): void {
      this.aborted = true;
      if (!this.usingNative) {
        this.inner.abort();
      }
    }

    getCacheAge(): number | null {
      return this.inner.getCacheAge ? this.inner.getCacheAge() : null;
    }

    getResponseHeader(name: string): string | null {
      return this.inner.getResponseHeader ? this.inner.getResponseHeader(name) : null;
    }

    load(
      context: LoaderContext,
      config: LoaderConfiguration,
      callbacks: LoaderCallbacks<LoaderContext>
    ): void {
      this.context = context;
      this.aborted = false;
      this.usingNative = false;

      const hostKey = getHostKey(context.url);
      if (hostKey && corsFallbackHosts.has(hostKey)) {
        void this.loadViaCapacitorHttp(context, config, callbacks);
        return;
      }

      const wrappedCallbacks: LoaderCallbacks<LoaderContext> = {
        ...callbacks,
        onError: (response, errContext, networkDetails, stats) => {
          // Status 0 in Android WebView XHR typically indicates a CORS block on an otherwise live IPTV stream
          if (response.code === 0 && !this.aborted && !this.destroyed) {
            if (hostKey) corsFallbackHosts.add(hostKey);
            void this.loadViaCapacitorHttp(errContext, config, callbacks);
            return;
          }
          callbacks.onError(response, errContext, networkDetails, stats);
        },
      };

      this.inner.load(context, config, wrappedCallbacks);
      this.stats = this.inner.stats;
    }

    private async loadViaCapacitorHttp(
      context: LoaderContext,
      config: LoaderConfiguration,
      callbacks: LoaderCallbacks<LoaderContext>
    ): Promise<void> {
      this.usingNative = true;
      const now = performance.now();
      const stats: LoaderStats = {
        aborted: false,
        loaded: 0,
        retry: 0,
        total: 0,
        chunkCount: 0,
        bwEstimate: 0,
        loading: { start: now, first: now, end: now },
        parsing: { start: 0, end: 0 },
        buffering: { start: 0, first: 0, end: 0 },
      };
      this.stats = stats;

      const headers: Record<string, string> = { ...(context.headers || {}) };
      if (typeof context.rangeStart === 'number' && typeof context.rangeEnd === 'number') {
        headers.Range = `bytes=${context.rangeStart}-${context.rangeEnd - 1}`;
      }

      const timeoutMs = Math.max(
        5000,
        Math.min(30000, config.loadPolicy?.maxLoadTimeMs || 15000)
      );

      try {
        const res = await CapacitorHttp.request({
          url: context.url,
          method: 'GET',
          headers,
          responseType: 'arraybuffer',
          connectTimeout: timeoutMs,
          readTimeout: timeoutMs,
        });

        if (this.aborted || this.destroyed) {
          stats.aborted = true;
          callbacks.onAbort?.(stats, context, null);
          return;
        }

        const end = performance.now();
        stats.loading.first = end;
        stats.loading.end = end;

        const status = typeof res.status === 'number' ? res.status : 0;
        if (status < 200 || status >= 300) {
          callbacks.onError({ code: status, text: `HTTP ${status}` }, context, null, stats);
          return;
        }

        const bytes =
          typeof res.data === 'string'
            ? base64ToUint8Array(res.data)
            : res.data instanceof ArrayBuffer
              ? new Uint8Array(res.data)
              : new Uint8Array(0);

        stats.loaded = bytes.byteLength;
        stats.total = bytes.byteLength;

        const isBinary = context.responseType === 'arraybuffer';
        const data: string | ArrayBuffer = isBinary
          ? (bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer)
          : utf8Decoder.decode(bytes);

        const loaderResponse: LoaderResponse = {
          url: res.url || context.url,
          data,
        };
        callbacks.onSuccess(loaderResponse, stats, context, null);
      } catch (err) {
        if (this.aborted || this.destroyed) {
          stats.aborted = true;
          callbacks.onAbort?.(stats, context, null);
          return;
        }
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
