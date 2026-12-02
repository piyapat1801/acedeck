# AceDeck

**AceDeck** คือศูนย์รวมจัดการและสตรีมช่องรายการสด (Live TV & Sports Aggregator) ที่รองรับทั้ง **HLS (`.m3u8`)** และ **Ace Stream P2P** พร้อมระบบคัดกรองคุณภาพอัตโนมัติ ตารางแข่งกีฬาสด และเครื่องเล่นวิดีโอในตัว

---

## Features / ความสามารถหลัก

- **11 Curated Content Categories**: จัดหมวดหมู่ช่องอัตโนมัติ 11 หมวด (`ทั้งหมด`, `รายการโปรด`, `ฟุตบอล`, `beIN SPORTS`, `มวย / Combat`, `F1 & มอเตอร์สปอร์ต`, `กีฬาอื่นๆ`, `ช่องไทย`, `หนัง & บันเทิง`, `สารคดี & ข่าว`, `ต่างประเทศ`) พร้อมระบบจัดระดับคุณภาพ (Tier S / A / B) และกรองช่องขยะอัตโนมัติ
- **Live Discover**: ค้นหาช่องสดแบบเรียลไทม์ทั้งจากคลังช่องในระบบและ Ace Stream Search API พร้อมเพิ่มเข้าคลังหรือเปิดดูได้ทันที
- **12-League Live Sports Schedule**: ตารางการแข่งขันกีฬาสดอัตโนมัติครอบคลุม 12 ลีกหลัก (EPL, UCL, LaLiga, Bundesliga, Serie A, UEL, UFC, F1, NBA, NFL, Tennis, Golf) พร้อมจับคู่ช่องถ่ายทอดสดอัตโนมัติ
- **Built-in `hls.js` Web Player**: เล่นสตรีม HLS ได้โดยตรงบนเบราว์เซอร์ทันทีโดยไม่ต้องติดตั้งโปรแกรมเสริม พร้อมปรับระดับความคมชัดและสถานะบัฟเฟอร์
- **Ace Stream Auto-Failover & Prober**: ทดสอบความเสถียรของแต่ละ Stream ID (ความเร็ว, peers, startup latency) ให้คะแนนอัตโนมัติ และสลับไปยังสำรอง (Auto-Failover / Auto-Promote) เมื่อช่องหลักมีปัญหา
- **Flexible Control Room Workspace**: สลับมุมมองระหว่างการ์ด (Card Grid) และรายการกะทัดรัด (Compact List), แสดงแถบ `LIVE` บนช่องที่มีแมตช์กำลังแข่ง, แก้ไขหมวดหมู่/โลโก้รายช่อง และซ่อนช่องถาวรพร้อมระบบกู้คืนในหน้าตั้งค่า
- **shadcn/ui Zinc Dark UI**: อินเทอร์เฟซโทนมืดแบบโมเดิร์น ออกแบบด้วย React, Tailwind CSS และ Radix UI เน้นความคมชัดและใช้งานง่ายทั้งบนเดสก์ท็อปและหน้าจอขนาดเล็ก

---

## Requirements / สิ่งที่ต้องมี

- **Node.js 16+** (แนะนำ Node.js 16.20+ หรือใหม่กว่า)
- **Ace Stream Engine (Optional)**: สำหรับเล่นสตรีม P2P (`acestream://`) ต้องรัน Ace Stream Engine ภายในเครื่องที่ `127.0.0.1:6878` (สามารถปรับแก้ Host/Port ได้ในหน้า Settings)
  - หมายเหตุ: สตรีมแบบ **HLS (`.m3u8`)** สามารถรับชมได้ทันทีในเบราว์เซอร์โดยไม่ต้องติดตั้ง Ace Stream Engine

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

### 3. โหมด Production

Build ฝั่ง Frontend แล้วรัน Backend เพื่อให้บริการทั้ง API และ Static Assets:

```bash
npm run build && npm start
```

จากนั้นเปิดเบราว์เซอร์ไปที่ `http://localhost:3069`

---

## Available Scripts / คำสั่งทั้งหมด

| Script | คำอธิบาย |
| --- | --- |
| `npm run dev` | รัน Backend (`server/index.mjs`) และ Vite Dev Server พร้อมกัน |
| `npm run build` | ตรวจสอบ TypeScript (`tsc --noEmit`) และ Build ไฟล์ Production ไปยัง `dist/` |
| `npm run preview` | พรีวิวไฟล์ Production ที่ Build แล้วผ่าน `vite preview` |
| `npm start` | รันเซิร์ฟเวอร์ Backend (`node server/index.mjs`) |
| `npm run typecheck` | ตรวจสอบ TypeScript ทั้งโปรเจกต์โดยไม่สร้างไฟล์ |
| `npm run test:unit` | รัน Unit Tests (26 ชุดตรวจสอบตรรกะจัดหมวดหมู่, จัดเกรด, reducer และ time helpers) |
| `npm run test:e2e:api` | รัน Backend E2E API Tests (100 checks) กับ Mock Source, Mock Schedule & Mock Ace Stream Engine |
| `npm run test:e2e:ui` | รัน Browser UI & Responsive E2E Tests (Playwright 14 journeys, 106 checks; ต้องรัน `npm run build` ก่อน) |
| `npm run test:e2e:live` | รัน Live Internet Smoke Suite แบบ Read-Only ตรวจสอบ Presets, ตารางแข่ง 12 ลีก และ Discover จริง |
| `npm test` | รันชุดตรวจสอบทั้งหมด (`typecheck` + `test:unit` + `test:e2e:api` + `test:e2e:ui`) |

---

## Architecture Overview / โครงสร้างโปรเจกต์

```text
acedeck/
├── shared/                     # กฎการจัดการช่องที่ใช้ร่วมกันระหว่าง Backend และ Frontend
│   ├── channel-rules.mjs       # Normalization, Categorization, Quality Tags, Junk Filter, Curation Tier
│   └── channel-rules.d.mts     # TypeScript type definitions สำหรับ shared rules
├── server/                     # Node.js / Express Backend API (port 3069)
│   ├── index.mjs               # Express entry point, route wiring, static dist/ serving & re-exports
│   ├── middleware/             # CORS, Origin/Content-Type CSRF guard, asyncHandler & error handler
│   ├── routes/                 # REST API routers (store, engine, sources, schedule, discover)
│   ├── validation.mjs          # SSRF/metadata guard, engine host/URL allowlist & store payload validation
│   ├── store.mjs               # Store persistence (data/store.json), presets & v2 auto-migration
│   ├── channel-merge.mjs       # รวมช่องจากหลายแหล่ง (Deduplication) และจับคู่โลโก้อัตโนมัติ
│   ├── aggregator.mjs          # ดึงและรวมแหล่งสตรีม (M3U, HTML, JSON, Ace Stream API)
│   ├── prober.mjs              # ทดสอบความเสถียรของ HLS และ Ace Stream (TTFB, speed, peers, auto-stop)
│   ├── schedule-fetcher.mjs    # ดึงตารางการแข่งขัน 12 ลีกและจับคู่กับช่องในคลัง
│   ├── fetch-polyfill.mjs      # Fetch helper ที่รองรับ Node 16+ พร้อม timeout
│   └── verified-presets.json   # รายการแหล่งสตรีมแนะนำเริ่มต้น
├── src/                        # React 18 + TypeScript + Vite + Tailwind CSS Frontend
│   ├── App.tsx                 # Main application orchestration shell
│   ├── types.ts                # Core TypeScript interfaces และ Demo Data generator
│   ├── api/                    # Typed REST API client (acedeckApi.ts)
│   ├── state/storeReducer.ts   # Pure state reducer สำหรับจัดการ store และตัวกรอง UI
│   ├── hooks/                  # Custom hooks (persistence, engine polling, sync, probe queue, playback, filter, shortcuts, toast)
│   ├── utils/                  # M3U builder, parser, curation, channel import & filter/sort selectors
│   └── components/             # UI Components
│       ├── layout/             # App shell (SidebarNav, TopHeader, WorkspaceHeader, ChannelFilterToolbar, ChannelGrid, ToastBanner)
│       ├── channel-card/       # Sub-components, ChannelListRow & stream action hook สำหรับ ChannelCard.tsx
│       ├── schedule/           # Sub-components & ICT time helpers สำหรับ SchedulePanel.tsx
│       ├── sources/            # Tab components สำหรับ SourcesModal.tsx
│       ├── ui/                 # shadcn/ui + Radix UI primitives
│       └── *.tsx               # Entry components (ChannelCard, SchedulePanel, SourcesModal, DiscoverDialog, HlsPlayerDialog, SettingsDialog)
└── tests/                      # Unit tests (unit-logic.mjs), E2E backend/UI/live suites และ UI mock harness
```
