// ── AceDeck Server — Input, URL, SSRF & Store Payload Validation ──
// Re-exports shared validation rules so frontend and backend stay strictly aligned.

export {
  FORBIDDEN_OBJECT_KEYS,
  hasOwn,
  isPlainObject,
  isForbiddenKey,
  buildEngineUrl,
  isAllowedEngineHost,
  isValidHttpUrl,
  isValidExternalHttpUrl,
  sanitizeHiddenChannels,
  sanitizeChannelsMap,
  validateStorePayload,
  isAllowedEngineUrl,
  isAllowedEngineOrigin,
  isSameOriginUrl,
} from '../shared/validation.mjs';
