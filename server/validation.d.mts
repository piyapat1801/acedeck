export function hasOwn(obj: unknown, key: string): boolean;
export function isPlainObject(v: unknown): v is Record<string, unknown>;
export function buildEngineUrl(host: string, port: number): string;
export function isAllowedEngineUrl(urlStr: string, configuredHost?: string): boolean;
export function isValidExternalHttpUrl(urlStr: string): boolean;
export function validateStorePayload(body: unknown): { ok: boolean; error?: string };
