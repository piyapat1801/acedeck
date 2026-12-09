/* ── Capacitor Native HTTP Adapter (Drop-in replacement for server/fetch-polyfill.mjs on Android) ── */

import { Capacitor, CapacitorHttp } from '@capacitor/core';
import { isValidExternalHttpUrl } from '../../shared/validation.mjs';

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

const utf8Decoder = new TextDecoder('utf-8');
const utf8Encoder = new TextEncoder();

class SimpleHeaders {
  private readonly map = new Map<string, string>();

  constructor(raw?: Record<string, string | string[]>) {
    if (!raw || typeof raw !== 'object') return;
    for (const [k, v] of Object.entries(raw)) {
      const value = Array.isArray(v) ? v.join(', ') : String(v ?? '');
      this.map.set(k.toLowerCase(), value);
    }
  }

  get(name: string): string | null {
    return this.map.get(String(name).toLowerCase()) ?? null;
  }

  has(name: string): boolean {
    return this.map.has(String(name).toLowerCase());
  }

  entries(): IterableIterator<[string, string]> {
    return this.map.entries();
  }
}

const STRICT_BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

export function base64ToUint8Array(base64: string): Uint8Array {
  const clean = base64.replace(/[\r\n\s]+/g, '');
  if (!clean) return new Uint8Array(0);
  if (clean.length % 4 !== 0 || !STRICT_BASE64_RE.test(clean)) {
    throw new Error('Invalid Base64 payload');
  }
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function decodeResponseBytes(data: unknown): Uint8Array {
  if (data === null || data === undefined) return new Uint8Array(0);
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (typeof data === 'string') {
    try {
      return base64ToUint8Array(data);
    } catch {
      return utf8Encoder.encode(data);
    }
  }
  try {
    return utf8Encoder.encode(JSON.stringify(data));
  } catch {
    return new Uint8Array(0);
  }
}

function normalizeHeaders(input?: HeadersInit): Record<string, string> {
  const out: Record<string, string> = {};
  if (!input) return out;
  if (input instanceof Headers) {
    input.forEach((v, k) => {
      out[k] = v;
    });
    return out;
  }
  if (Array.isArray(input)) {
    for (const [k, v] of input) {
      out[k] = v;
    }
    return out;
  }
  for (const [k, v] of Object.entries(input)) {
    if (v !== undefined && v !== null) {
      out[k] = String(v);
    }
  }
  return out;
}

function createAbortError(): Error {
  const err = new Error('The operation was aborted');
  err.name = 'AbortError';
  return err;
}

export interface NativeFetchResponse {
  ok: boolean;
  status: number;
  statusText: string;
  url: string;
  headers: SimpleHeaders;
  body: null;
  arrayBuffer(): Promise<ArrayBuffer>;
  text(): Promise<string>;
  json(): Promise<unknown>;
}

async function nativeRequest(
  url: string,
  options: RequestInit = {},
  timeoutMs = 15000
): Promise<NativeFetchResponse> {
  if (options.signal?.aborted) {
    throw createAbortError();
  }

  const method = String(options.method || 'GET').toUpperCase();
  const headers = normalizeHeaders(options.headers);
  const disableRedirects = options.redirect === 'manual';

  let data: unknown = undefined;
  if (typeof options.body === 'string') {
    data = options.body;
  }

  const reqPromise = CapacitorHttp.request({
    url: String(url),
    method,
    headers,
    ...(data !== undefined ? { data } : {}),
    disableRedirects,
    responseType: 'arraybuffer',
    connectTimeout: timeoutMs,
    readTimeout: timeoutMs,
  });

  const res = await new Promise<Awaited<typeof reqPromise>>((resolve, reject) => {
    let settled = false;
    const onAbort = () => {
      if (settled) return;
      settled = true;
      reject(createAbortError());
    };

    if (options.signal) {
      if (options.signal.aborted) {
        onAbort();
        return;
      }
      options.signal.addEventListener('abort', onAbort, { once: true });
    }

    reqPromise.then(
      value => {
        if (settled) return;
        settled = true;
        options.signal?.removeEventListener('abort', onAbort);
        resolve(value);
      },
      err => {
        if (settled) return;
        settled = true;
        options.signal?.removeEventListener('abort', onAbort);
        reject(err);
      }
    );
  });

  const status = typeof res.status === 'number' ? res.status : 0;
  const bytes = decodeResponseBytes(res.data);
  const respHeaders = new SimpleHeaders(res.headers as Record<string, string | string[]>);

  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: '',
    url: res.url || String(url),
    headers: respHeaders,
    body: null,
    async arrayBuffer(): Promise<ArrayBuffer> {
      return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
    },
    async text(): Promise<string> {
      return utf8Decoder.decode(bytes);
    },
    async json(): Promise<unknown> {
      return JSON.parse(utf8Decoder.decode(bytes));
    },
  };
}

export async function fetch(url: string, options: RequestInit = {}): Promise<NativeFetchResponse | Response> {
  if (Capacitor.isNativePlatform()) {
    return nativeRequest(url, options, 15000);
  }
  return globalThis.fetch(url, options);
}

export async function fetchWithTimeout(
  url: string,
  options: RequestInit = {},
  timeoutMs = 10000
): Promise<NativeFetchResponse | Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  const onParentAbort = () => controller.abort();
  if (options.signal) {
    if (options.signal.aborted) {
      clearTimeout(timer);
      controller.abort();
      throw createAbortError();
    } else {
      options.signal.addEventListener('abort', onParentAbort, { once: true });
    }
  }

  try {
    if (Capacitor.isNativePlatform()) {
      return await nativeRequest(url, { ...options, signal: controller.signal }, timeoutMs);
    }
    return await globalThis.fetch(url, { ...options, signal: controller.signal });
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', onParentAbort);
  }
}

export function releaseResponse(res: NativeFetchResponse | Response | null | undefined): void {
  if (!res) return;
  try {
    const body = (res as Response).body;
    if (body && !(res as Response).bodyUsed && typeof body.cancel === 'function') {
      body.cancel().catch(() => {});
    }
  } catch {}
}

function makeBlockedUrlError(targetUrl: string): Error & { code: string } {
  const err = new Error(`Blocked external URL: ${targetUrl}`) as Error & { code: string };
  err.code = 'ERR_BLOCKED_URL';
  return err;
}

export const defaultLookupHost: ((hostname: string) => Promise<Array<{ address: string }>>) | null = null;

export async function assertSafeResolvedHost(
  urlStr: string,
  _lookupHost?: unknown,
  signal: AbortSignal | null = null
): Promise<void> {
  if (signal?.aborted) {
    throw createAbortError();
  }
  if (!isValidExternalHttpUrl(urlStr)) {
    throw makeBlockedUrlError(urlStr);
  }
}

function makeBodyTooLargeError(maxBytes: number): Error & { code: string } {
  const err = new Error(`Response body exceeds limit of ${maxBytes} bytes`) as Error & { code: string };
  err.code = 'ERR_BODY_TOO_LARGE';
  return err;
}

function stripSensitiveHeaders(headers: HeadersInit | undefined): Record<string, string> {
  const normalized = normalizeHeaders(headers);
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(normalized)) {
    if (!/^(authorization|proxy-authorization|cookie)$/i.test(k)) {
      out[k] = v;
    }
  }
  return out;
}

export async function readResponseTextWithLimit(
  res: NativeFetchResponse | Response,
  maxBytes: number,
  { truncate = false }: { truncate?: boolean } = {}
): Promise<string> {
  try {
    const clHeader = res?.headers?.get?.('content-length');
    const contentLength =
      clHeader !== null && clHeader !== undefined && clHeader !== '' ? Number(clHeader) : NaN;
    if (!truncate && Number.isFinite(contentLength) && contentLength > maxBytes) {
      throw makeBodyTooLargeError(maxBytes);
    }

    const body = (res as Response).body;
    if (body && typeof body.getReader === 'function') {
      const reader = body.getReader();
      const chunks: Uint8Array[] = [];
      let total = 0;
      let capped = false;
      let overflowed = false;
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          const buf = value instanceof Uint8Array ? value : new Uint8Array(value);
          const remaining = maxBytes - total;
          if (buf.byteLength > remaining) {
            if (truncate) {
              if (remaining > 0) {
                chunks.push(buf.subarray(0, remaining));
                total += remaining;
              }
              capped = true;
              break;
            }
            overflowed = true;
            break;
          }
          chunks.push(buf);
          total += buf.byteLength;
          if (truncate && total >= maxBytes) {
            capped = true;
            break;
          }
        }
      } catch (readErr) {
        if (!capped && !overflowed) throw readErr;
      } finally {
        if (capped || overflowed) {
          await reader.cancel().catch(() => {});
        }
      }

      if (overflowed) throw makeBodyTooLargeError(maxBytes);
      const merged = new Uint8Array(total);
      let offset = 0;
      for (const c of chunks) {
        merged.set(c, offset);
        offset += c.byteLength;
      }
      return utf8Decoder.decode(merged);
    }

    const ab = await res.arrayBuffer();
    const bytes = new Uint8Array(ab);
    if (bytes.byteLength > maxBytes) {
      if (truncate) return utf8Decoder.decode(bytes.subarray(0, maxBytes));
      throw makeBodyTooLargeError(maxBytes);
    }
    return utf8Decoder.decode(bytes);
  } finally {
    releaseResponse(res);
  }
}

export async function readResponseJsonWithLimit(
  res: NativeFetchResponse | Response,
  maxBytes: number
): Promise<unknown> {
  const text = await readResponseTextWithLimit(res, maxBytes, { truncate: false });
  return JSON.parse(text);
}

export async function safeFetchExternal(
  url: string,
  options: RequestInit = {},
  timeoutMs = 10000,
  maxRedirects = 5
): Promise<NativeFetchResponse | Response> {
  if (!isValidExternalHttpUrl(url)) {
    throw makeBlockedUrlError(url);
  }

  let currentUrl = String(url).trim();
  let currentOptions: RequestInit = { ...options };
  const deadline = Date.now() + timeoutMs;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    if (options.signal?.aborted) throw createAbortError();
    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) throw createAbortError();

    const res = await fetchWithTimeout(
      currentUrl,
      { ...currentOptions, redirect: 'manual' },
      remainingMs
    );

    if (!REDIRECT_STATUSES.has(res.status)) {
      return res;
    }

    const location = res.headers?.get?.('location');
    if (!location) return res;

    releaseResponse(res);

    if (hop >= maxRedirects) {
      const err = new Error(`Too many redirects (max ${maxRedirects})`) as Error & { code: string };
      err.code = 'ERR_TOO_MANY_REDIRECTS';
      throw err;
    }

    let nextUrl: string;
    try {
      nextUrl = new URL(location, currentUrl).toString();
    } catch {
      throw makeBlockedUrlError(location);
    }

    if (!isValidExternalHttpUrl(nextUrl)) {
      throw makeBlockedUrlError(nextUrl);
    }

    const prevOrigin = new URL(currentUrl).origin;
    const nextOrigin = new URL(nextUrl).origin;
    if (prevOrigin !== nextOrigin && currentOptions.headers) {
      currentOptions = {
        ...currentOptions,
        headers: stripSensitiveHeaders(currentOptions.headers),
      };
    }

    const method = String(currentOptions.method || 'GET').toUpperCase();
    if (res.status === 303 || ((res.status === 301 || res.status === 302) && method !== 'GET' && method !== 'HEAD')) {
      const { body: _ignoredBody, ...rest } = currentOptions;
      currentOptions = { ...rest, method: 'GET' };
    }

    currentUrl = nextUrl;
  }

  const err = new Error(`Too many redirects (max ${maxRedirects})`) as Error & { code: string };
  err.code = 'ERR_TOO_MANY_REDIRECTS';
  throw err;
}
