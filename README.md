# AceDeck

**AceDeck** คือศูนย์รวมจัดการและสตรีมช่องรายการสด (Live TV & Sports Broadcast Control Room) ที่รองรับทั้ง **HLS (`.m3u8`)** และ **Ace Stream P2P** พร้อมระบบคัดกรองคุณภาพอัตโนมัติ ตารางแข่งกีฬาสด 12 ลีก เครื่องเล่น HLS ในตัว และรองรับทั้ง **Desktop Web (Express + React)** และ **Android Standalone Tablet/Mobile (Capacitor 7)**

---

## Features / ความสามารถหลัก

- **11 Curated Content Categories**: จัดหมวดหมู่ช่องอัตโนมัติ 11 หมวด (`ทั้งหมด`, `รายการโปรด`, `ฟุตบอล`, `beIN SPORTS`, `มวย / Combat`, `F1 & มอเตอร์สปอร์ต`, `กีฬาอื่นๆ`, `ช่องไทย`, `หนัง & บันเทิง`, `สารคดี & ข่าว`, `ต่างประเทศ`) พร้อมระบบจัดระดับคุณภาพ (Tier S / A / B), การจัดอันดับ 4K/UHD/HDR/60fps และกรองช่องขยะอัตโนมัติ
- **Multi-Layer Live Discover & Backup Finder**: ค้นหาช่องสดแบบเรียลไทม์จาก Ace Stream API, `search-ace.stream`, Local Engine Search API และคลังช่องในระบบ พร้อมระบบค้นหาลิงก์สำรองเพิ่มรายช่อง (`Find More Backups`)
- **12-League Live Sports Schedule**: ตารางการแข่งขันกีฬาสดอัตโนมัติครอบคลุม 12 ลีกหลัก (EPL, UCL, LaLiga, Bundesliga, Serie A, UEL, UFC, F1, NBA, NFL, Tennis, Golf) พร้อมจับคู่ช่องถ่ายทอดสดอัตโนมัติ (Event-titled + ESPN Hints + League Fallback)
- **Built-in `hls.js` Web & Android Player**: เล่นสตรีม HLS ได้ทันทีผ่าน local CORS proxy (`/api/hls-proxy` + `webProxyHlsLoader.ts`) บน Desktop Web หรือ `capacitorHlsLoader.ts` (XHR + native `CapacitorHttp` fallback) บน Android พร้อมเลือกความละเอียด, แสดงบัฟเฟอร์, ปุ่มกลับไปสด, คีย์ลัด (`Space`/`k`/`m`/`f`/`n`/`r`), Autoplay-blocked CTA และ stall/audio-only auto-failover
- **Ace Stream Auto-Failover & Prober**: ทดสอบความเสถียรของแต่ละ Stream ID (TTFB, ความเร็ว, peers, Range fallback, MPEG-TS audio-only detection) ให้คะแนนอัตโนมัติ และสลับไปยังลิงก์สำรอง (Auto-Failover / Auto-Promote) เมื่อช่องหลักมีปัญหา
- **Android Standalone Mode (Capacitor 7)**: รันครบทุกฟีเจอร์ในแอป Android โดยไม่ต้องพึ่ง Node server ภายนอก (เก็บข้อมูลใน IndexedDB + `localStorage` fallback พร้อม FIFO lock, ดึงข้อมูลผ่าน `CapacitorHttp`, และเปิดสตรีมผ่าน `AceDeckPlayerPlugin.java` ไปยัง VLC / Ace Stream)
- **Dynamic Local Sources (`config/sources.local.json`)**: รองรับแหล่งสตรีมส่วนตัวแบบ CSS Selector / Regex / JSON / M3U โดยไม่ฮาร์ดโค้ด URL ในซอร์สโค้ด
- **Hardened Security**: ป้องกัน SSRF & DNS rebinding, บล็อก cloud metadata และ Ace Stream Engine control paths ใน `/api/hls-proxy`, localhost-only CORS, `Host`/`Origin`/`Sec-Fetch-Site` + `Content-Type` CSRF guard และ prototype-pollution sanitization

---

## Requirements / สิ่งที่ต้องมี

- **Node.js 16+** (รองรับ Node 16+ ESM ผ่าน `server/fetch-polyfill.mjs`, แนะนำ Node 20/22+)
- **Ace Stream Engine (Optional)**: สำหรับเล่นสตรีม P2P (`acestream://`) ต้องรัน Ace Stream Engine ภายในเครื่องที่ `127.0.0.1:6878` หรือเครื่อง PC ใน LAN เดียวกัน (ตั้งค่า Host/Port ได้ในหน้า Settings)
  - หมายเหตุ: สตรีมแบบ **HLS (`.m3u8`)** สามารถรับชมได้ทันทีในตัวเล่นของ AceDeck โดยไม่ต้องติดตั้ง Ace Stream Engine

---

## Quick Start / เริ่มต้นใช้งาน

### 1. ติดตั้ง Dependencies

```bash
npm install
```

### 2. โหมดพัฒนา (Development)

รันทั้ง Express Backend (port `3069`) และ Vite Frontend Dev Server (port `5173`) พร้อมกัน:

```bash
npm run dev
```

จากนั้นเปิดเบราว์เซอร์ไปที่ `http://localhost:5173`

### 3. โหมด Production (Desktop Web)

Build ฝั่ง Frontend แล้วรัน Backend เพื่อให้บริการทั้ง API และ Static Assets:

```bash
npm run build && npm start
```

จากนั้นเปิดเบราว์เซอร์ไปที่ `http://localhost:3069`

### 4. Android Standalone APK (Capacitor 7)

ซิงค์เว็บแอปเข้าโปรเจกต์ Android หรือสั่ง Build APK (ต้องติดตั้ง JDK 21 และ Android SDK หรือใช้ GitHub Actions workflow `.github/workflows/android-apk.yml`):

```bash
npm run android:sync
npm run android:apk
```

---

## Available Scripts / คำสั่งทั้งหมด

| Script | คำอธิบาย |
| --- | --- |
| `npm run dev` | รัน Backend (`server/index.mjs`) และ Vite Dev Server พร้อมกัน |
| `npm run build` | ตรวจสอบ TypeScript (`tsc --noEmit`) และ Build ไฟล์ Production ไปยัง `dist/` |
| `npm run preview` | พรีวิวไฟล์ Production ที่ Build แล้วผ่าน `vite preview` |
| `npm start` | รันเซิร์ฟเวอร์ Backend (`node server/index.mjs`) |
| `npm run typecheck` | ตรวจสอบ TypeScript ทั้งโปรเจกต์โดยไม่สร้างไฟล์ |
| `npm run test:unit` | รัน Unit Tests (78 ชุดตรวจสอบตรรกะ shared rules, validation, SSRF, HLS proxy/loader, prober, schedule linker, reducer และ hooks helpers) |
| `npm run test:e2e:api` | รัน Backend E2E API Tests (153 checks) กับ Mock Source, Mock Schedule & Mock Ace Stream Engine (ต้องรัน `npm run build` ก่อน) |
| `npm run test:e2e:ui` | รัน Browser UI & Responsive E2E Tests (Playwright journeys; ต้องรัน `npm run build` ก่อน) |
| `npm run test:e2e:live` | รัน Live Internet Smoke Suite แบบ Read-Only ตรวจสอบ Presets, ตารางแข่ง 12 ลีก และ Discover จริง |
| `npm test` | รันชุดตรวจสอบทั้งหมด (`typecheck` + `test:unit` + `test:e2e:api` + `test:e2e:ui`) |
| `npm run android:sync` | Build เว็บแอปและซิงค์เข้าโปรเจกต์ Capacitor Android (`npx cap sync android`) |
| `npm run android:apk` | รันสคริปต์ Build Android APK (`scripts/build-android-apk.mjs`) |

---

## Architecture Overview / โครงสร้างโปรเจกต์

```text
acedeck/
├── shared/                     # Single source of truth ใช้ร่วมกันทั้ง Backend, Desktop Web และ Android Standalone
│   ├── channel-rules.mjs       # Normalization, Categorization, Quality/4K/Region Tags, Junk Filter, Curation & Ranking
│   ├── validation.mjs          # SSRF/IP/Metadata blocklist, engine host/callback validation, settings & store sanitization
│   ├── discover-helpers.mjs    # Shared Live Discover ranking & per-channel backup candidate matching
│   └── *.d.mts                 # TypeScript declarations สำหรับ shared modules
├── server/                     # Node.js 16+ / Express Backend API (127.0.0.1:3069)
│   ├── index.mjs               # Express entry point, route wiring, static dist/ serving & re-exports
│   ├── middleware/             # Localhost CORS, Host/Origin/Sec-Fetch-Site/Content-Type CSRF guard & error handler
│   ├── routes/                 # REST routers (store, engine, sources, schedule, discover, hls-proxy)
│   ├── store.mjs               # Store persistence (data/store.json, v4 schema, atomic write, FIFO lock & cache)
│   ├── channel-merge.mjs       # Deduplication, favorite-safe dead-stream pruning, v3/v4 reconciliation & logo cross-pollination
│   ├── aggregator.mjs          # Bounded-concurrency fetcher (M3U/HLS/manifest.m3u8, HTML, JSON, Ace Stream API, Local Engine Search)
│   ├── local-sources.mjs       # Pattern-driven loader สำหรับ config/sources.local.json (CSS Selector / Regex / JSON / M3U)
│   ├── prober.mjs              # HD Ace Stream telemetry prober & HLS Range/TS segment prober
│   ├── schedule-fetcher.mjs    # 12-league ESPN + Jolpi F1 schedule fetcher & smart channel auto-linker
│   ├── fetch-polyfill.mjs      # Node 16+ fetch polyfill พร้อม DNS-resolved SSRF guard, body timeout & byte caps
│   ├── validation.mjs          # Re-exports จาก shared/validation.mjs
│   └── verified-presets.json   # รายการแหล่งสตรีมแนะนำเริ่มต้น
├── src/                        # React 18 + TypeScript + Vite + Tailwind CSS Frontend
│   ├── App.tsx                 # Main application orchestration shell
│   ├── types.ts                # Core TypeScript interfaces และ Demo Data generator
│   ├── api/acedeckApi.ts       # Dual-mode API client (Express REST บน Desktop / standaloneBackend บน Android)
│   ├── state/storeReducer.ts   # Pure state reducer สำหรับ store และตัวกรอง UI
│   ├── hooks/                  # Custom hooks (persistence, engine polling, sync, local sources, auto-sync, probe queue, playback, filter, shortcuts, Android back, toast)
│   ├── utils/                  # M3U builder, parser, curation, webProxyHlsLoader, playbackHelpers, channelReconcile, import/query helpers
│   ├── native/                 # Capacitor Android Standalone layer (standaloneBackend, storeStorage, nativeFetch, capacitorHlsLoader, platform, saveFile)
│   └── components/             # UI Components (layout, channel-card, schedule, sources, ui, lazy HlsPlayerDialog, DiscoverDialog, SettingsDialog)
├── android/                    # Capacitor 7 Android project + AceDeckPlayerPlugin.java (VLC/Ace Stream intents & MediaStore exports)
├── .github/workflows/          # CI workflow (android-apk.yml: typecheck, unit tests, build, backend E2E, APK build)
└── tests/                      # Unit tests (unit-logic.mjs), E2E backend (e2e-backend.mjs), UI Playwright (e2e-ui.mjs) & live smoke (e2e-live.mjs)
```
