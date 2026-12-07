export function hasOwn(obj: unknown, key: string): boolean;
export function isReservedPrototypeKey(key: unknown): boolean;
export function isPlainObject(v: unknown): v is Record<string, unknown>;
export function buildEngineUrl(host: string, port: number): string;
export function isAllowedEngineHost(host: unknown): boolean;
export function isAllowedEngineUrl(urlStr: string, configuredHost?: string): boolean;
export function resolveEngineCallbackUrl(rawUrl: string | null | undefined, engineUrl: string): string | null;
export function isValidExternalHttpUrl(urlStr: string): boolean;
export function validateStorePayload(body: unknown): { ok: boolean; error?: string };
