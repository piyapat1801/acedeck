export const FORBIDDEN_OBJECT_KEYS: Set<string>;
export function hasOwn(obj: unknown, k: string): boolean;
export function isPlainObject(v: unknown): v is Record<string, unknown>;
export function isReservedPrototypeKey(key: unknown): boolean;
export function isForbiddenKey(k: unknown): boolean;
export function isIpLiteral(rawHost: unknown): boolean;
export function isBlockedIpAddress(rawIp: unknown): boolean;
export function sanitizeSettings<T extends object>(raw: unknown, defaults: T): T;
export function buildEngineUrl(engineHost: string, enginePort: number): string;
export function isAllowedEngineHost(host: unknown): boolean;
export function isValidHttpUrl(urlStr: string): boolean;
export function isValidExternalHttpUrl(urlStr: string): boolean;
export function sanitizeHiddenChannels(raw: unknown): Record<string, string>;
export function sanitizeChannelsMap<T extends Record<string, unknown>>(raw: unknown): T;
export function validateStorePayload(body: unknown): { ok: true } | { ok: false; error: string };
export function isAllowedEngineUrl(urlStr: string, configuredHost?: string): boolean;
export function isAllowedEngineOrigin(
  urlStr: string,
  configuredHost?: string,
  configuredPort?: number
): boolean;
export function isSameOriginUrl(urlStr: string, baseUrl: string): boolean;
export function resolveEngineCallbackUrl(
  rawUrl: string | null | undefined,
  engineUrl: string
): string | null;
