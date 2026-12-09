/* ── Custom HLS.js Loader for Desktop Web (Routes Cross-Origin HLS Streams Through /api/hls-proxy to Bypass CORS) ── */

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

export const HLS_PROXY_PATH = '/api/hls-proxy';
export const HLS_FINAL_URL_HEADER = 'X-AceDeck-Final-Url';

const HTTP_URL_RE = /^https?:\/\//i;

function getDefaultPageOrigin(): string {
  try {
    if (typeof window !== 'undefined' && window.location?.origin) {
      return window.location.origin;
    }
  } catch {
    // Ignore environments without window.location
  }
  return '';
}

export function shouldProxyHlsUrl(url: string, pageOrigin?: string): boolean {
  if (typeof url !== 'string') return false;
  const trimmed = url.trim();
  if (!HTTP_URL_RE.test(trimmed)) return false;

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;

    const origin = pageOrigin !== undefined ? pageOrigin : getDefaultPageOrigin();
    if (origin && parsed.origin === origin) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export function buildHlsProxyUrl(url: string, proxyPath = HLS_PROXY_PATH): string {
  return `${proxyPath}?url=${encodeURIComponent(url.trim())}`;
}

function readNetworkHeader(networkDetails: unknown, name: string): string | null {
  if (!networkDetails || typeof networkDetails !== 'object') return null;
  const details = networkDetails as {
    getResponseHeader?: (headerName: string) => string | null;
    headers?: { get?: (headerName: string) => string | null };
  };
  try {
    if (typeof details.getResponseHeader === 'function') {
      return details.getResponseHeader(name);
    }
    if (typeof details.headers?.get === 'function') {
      return details.headers.get(name);
    }
  } catch {
    return null;
  }
  return null;
}

function resolveRestoredResponseUrl(
  networkDetails: unknown,
  fallbackUrl: string
): string {
  const headerVal = readNetworkHeader(networkDetails, HLS_FINAL_URL_HEADER);
  if (typeof headerVal === 'string') {
    const trimmed = headerVal.trim();
    if (HTTP_URL_RE.test(trimmed)) {
      try {
        const parsed = new URL(trimmed);
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
          return parsed.toString();
        }
      } catch {
        // Fall through to fallbackUrl
      }
    }
  }
  return fallbackUrl;
}

export interface WebProxyHlsLoaderOptions {
  proxyPath?: string;
  pageOrigin?: string;
}

export function createWebProxyHlsLoader(
  DefaultLoader: HlsConfig['loader'],
  options?: WebProxyHlsLoaderOptions
): HlsConfig['loader'] {
  const proxyPath = options?.proxyPath || HLS_PROXY_PATH;
  const configuredOrigin = options?.pageOrigin;

  class WebProxyHlsLoader implements Loader<LoaderContext> {
    private inner: Loader<LoaderContext>;
    public context: LoaderContext | null = null;
    public stats: LoaderStats;

    constructor(config: HlsConfig) {
      this.inner = new DefaultLoader(config);
      this.stats = this.inner.stats;
    }

    destroy(): void {
      this.context = null;
      this.inner.destroy();
    }

    abort(): void {
      this.inner.abort();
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

      if (!shouldProxyHlsUrl(context.url, configuredOrigin)) {
        this.inner.load(context, config, callbacks);
        this.stats = this.inner.stats;
        return;
      }

      const originalUrl = context.url;
      const proxiedContext: LoaderContext = {
        ...context,
        url: buildHlsProxyUrl(originalUrl, proxyPath),
      };

      const wrappedCallbacks: LoaderCallbacks<LoaderContext> = {
        onSuccess: (response: LoaderResponse, stats, _proxiedCtx, networkDetails) => {
          const restoredUrl = resolveRestoredResponseUrl(networkDetails, originalUrl);
          callbacks.onSuccess(
            {
              ...response,
              url: restoredUrl,
            },
            stats,
            context,
            networkDetails
          );
        },
        onError: (error, _proxiedCtx, networkDetails, stats) => {
          callbacks.onError(error, context, networkDetails, stats);
        },
        onTimeout: (stats, _proxiedCtx, networkDetails) => {
          callbacks.onTimeout(stats, context, networkDetails);
        },
        ...(callbacks.onAbort
          ? {
              onAbort: (stats, _proxiedCtx, networkDetails) => {
                callbacks.onAbort?.(stats, context, networkDetails);
              },
            }
          : {}),
        ...(callbacks.onProgress
          ? {
              onProgress: (stats, _proxiedCtx, data, networkDetails) => {
                callbacks.onProgress?.(stats, context, data, networkDetails);
              },
            }
          : {}),
      };

      this.inner.load(proxiedContext, config, wrappedCallbacks);
      this.stats = this.inner.stats;
    }
  }

  return WebProxyHlsLoader as unknown as typeof Hls.DefaultConfig.loader;
}
