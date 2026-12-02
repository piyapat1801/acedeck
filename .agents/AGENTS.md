# Project Memory: AceDeck

## Stack & Conventions
- **Frontend**: React 18.3, TypeScript 5.5 (`strict`, `noUnusedLocals`, `noUnusedParameters`, `@/* -> ./src/*`), Vite 4.5, Tailwind CSS 3.4 + shadcn/ui (`new-york`, Zinc dark-only, tokens in `src/index.css`, fonts `IBM Plex Sans Thai` / `Inter` / `JetBrains Mono` in `tailwind.config.js`), Radix UI, `lucide-react`, `hls.js` 1.5 (lazy-loaded).
- **Backend**: Node.js 16+ ESM (`"type": "module"`), Express 4.21 on `127.0.0.1:3069` (`ACEDECK_PORT`), JSON persistence at `data/store.json` (`ACEDECK_DATA_DIR`, v2 schema with atomic temp-rename save and auto-migration).
- **Shared Rules**: `shared/channel-rules.mjs` (+ `shared/channel-rules.d.mts`) is the single source of truth for normalization, key generation, 11-category classification, junk filtering, and curation tiers (`S`/`A`/`B`/`junk`).
- **Locale & UI**: Thai + English bilingual UI (`body` `line-height: 1.55`); schedule times always formatted in ICT (`Asia/Bangkok`, GMT+7) via `src/components/schedule/timeFormat.ts` and `src/utils/parser.ts`.

## Verified Commands
- **Dev & Build**: `npm run dev` (Express `:3069` + Vite `:5173` proxying `/api`), `npm run typecheck`, `npm run build` (`tsc --noEmit && vite build`), `npm start`
- **Unit Tests**: `npm run test:unit` (`node tests/unit-logic.mjs` — 26 checks via Node + esbuild, no browser)
- **Backend E2E**: `npm run test:e2e:api` (100 checks against isolated `127.0.0.1` mocks + `data/.e2e-temp`; run `npm run build` first so `dist/index.html` exists)
- **UI E2E**: `npm run test:e2e:ui` (106 Playwright headless Chrome/Edge checks across 14 journeys against `dist/`; prefer letting the user run this manually rather than repeated agent launches)
- **Live Smoke**: `npm run test:e2e:live` (read-only live network diagnostic for presets, 12-league schedules, and Discover; never touches `data/store.json`)

## Architecture Boundaries & Key Decisions
- **Frontend State**: Single `useReducer(storeReducer, defaultState)` in `src/App.tsx`; pass memoized callbacks (`useCallback`) down to preserve `React.memo` on `ChannelCard`.
- **Frontend Layers**: HTTP calls go through `src/api/acedeckApi.ts`; side-effectful workflows live in `src/hooks/*`; pure channel import/query helpers live in `src/utils/channelImport.ts` and `src/utils/channelQuery.ts`; large UI modules are split under `src/components/{layout,channel-card,schedule,sources}/` with entry files kept at `src/components/{ChannelCard,SchedulePanel,SourcesModal}.tsx`.
- **Backend Layers**: `server/index.mjs` wires `server/middleware/security.mjs`, `server/routes/{store,engine,sources,schedule,discover}.mjs`, and static `dist/` serving, and re-exports core helpers from `server/{validation,store,channel-merge}.mjs` to keep `tests/unit-logic.mjs` imports intact. External feed URLs support E2E mock overrides (`ACEDECK_DISCOVER_API_URL`, `ACEDECK_ESPN_BASE_URL`, `ACEDECK_JOLPI_F1_URL`).
- **Security Invariants**: Localhost-only CORS and `Origin` + `Content-Type: application/json` CSRF guard on mutating POSTs (`server/middleware/security.mjs`); SSRF/cloud-metadata block (`169.254.*`, metadata hosts) and loopback/RFC1918 `engineHost` allowlist (`server/validation.mjs`).

## Project Gotchas (Sharp Edges)
- **esbuild Unit Test Imports**: `tests/unit-logic.mjs` bundles TS files via `loadTsModule()` without Vite's `@/*` alias — keep imports inside `src/utils/*`, `src/state/*`, and `src/components/schedule/timeFormat.ts` relative (`../types`, `./curator`).
- **Hydration & Flush Race**: `src/hooks/useStorePersistence.ts` relies on `isHydrated` + `skipNextSaveRef` to avoid overwriting disk on initial load or server-origin syncs while still persisting the first user edit if initial load failed. Always call `flushStoreNow()` before server-side sync endpoints.
- **Startup Log Contract**: `server/index.mjs` skips `app.listen()` when imported (`isDirectRun`), and E2E harnesses wait for stdout containing `AceDeck Server running` — do not alter that startup log string.
- **Playwright Selector Contracts**: `tests/e2e-ui.mjs` targets specific `aria-label`s, Thai labels, and classes (e.g., `div.px-4.py-3`, `button[aria-label="เพิ่มรายการแข่ง"]`, `select[aria-label="เรียงลำดับช่อง"]`) — preserve them on behavior-preserving UI refactors.
- **Playwright Locale Sorting**: Compute expected `localeCompare` order inside `page.evaluate()` in `tests/e2e-ui.mjs` so assertions match Chromium's locale rather than Node's Windows OS locale (`th-TH` vs `en-US`).

## Learned Rules
- Always keep `HlsPlayerDialog` lazy-loaded (`React.lazy`) so `hls.js` (~400 kB) stays code-split from the main bundle.
- Keep all `server/*.mjs` code Node 16+ ESM compatible — use `server/fetch-polyfill.mjs` instead of assuming Node 18+ global `fetch`.
- Guard `channels[key]` lookups with `Object.prototype.hasOwnProperty.call` because channel keys come from external stream names.
- Never commit `data/store.json`, `data/store.json.*`, or `dist/` (all gitignored).
