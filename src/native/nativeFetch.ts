/* ── Capacitor Native HTTP Adapter (Drop-in replacement for server/fetch-polyfill.mjs on Android) ── */

import { Capacitor, CapacitorHttp } from '@capacitor/core';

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

export function base64ToUint8Array(base64: string): Uint8Array {
  const clean = base64.replace(/[\r\n\s]+/g, '');
  if (!clean) return new Uint8Array(0);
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
