# Saved previews (fix "Image not authorized") Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** Each link's thum.io screenshot is downloaded once, kept on the device, and tiles that got thum.io's "Image not authorized" picture are flagged and can be retried.

**Architecture:** thum.io tiles stop putting the thum.io URL in an `<img>`. A loader fetches the picture (thum.io sends `access-control-allow-origin: *`), keeps it in a new IndexedDB database keyed by the link, and shows it as a `blob:` URL. Pictures are only fetched when the tile is near the screen. A picture whose bytes match one already kept for a different site is thum.io's stand-in picture, not a screenshot: it is thrown away and the tiles go to the existing `limited` state, which **↻ Retry previews** and the tile's ↻ already retry.

**Tech Stack:** one static `index.html` (no build), IndexedDB, IntersectionObserver, Playwright + `node:test`.

**Spec:** Kyle's brief in the task (Dec 18, 2026): save each preview on the device the first time, like file thumbnails, so each link uses thum.io once; give tiles stuck on the bad picture a retry; check the preview's top buttons on iPhone.

## What we know about thum.io (checked Dec 18, 2026)

- A normal answer: `200`, `image/png`, `access-control-allow-origin: *`, `cache-control: max-age=86400` (curl, `image.thum.io/get/width/800/crop/600/https://example.com/`).
- A bad key: `403`, `text/html`, body "Key value does not match.", still with `access-control-allow-origin: *`.
- The over-limit "Image not authorized" picture could not be triggered from here and is not described in thum.io's docs (thum.io home and `/documentation/api/url` read; `/pricing` is 404). So it is recognised by behaviour, not by a known size: the same bytes for two different sites, or any non-OK or non-image answer.

## Global Constraints

- No build step; after any edit to the inline `<script>`, run `npm run csp`.
- CSP `connect-src` gains `https://image.thum.io` and nothing else.
- Tests load pages with `goto` / `reload` from `tests/helpers.js`, never `page.goto` / `page.reload`.
- Use `isWeb(t)` for "is a web link". Old boards (thum tiles with `t.shot` = a thum.io URL) keep loading and need no migration.
- Private tiles are never fetched.
- The file store (`mosaicPeek.files`, `sweepOrphans`) is not touched.

## Review Focus

1. A board of 329 tiles must not fetch all 329 pictures at load: only tiles near the screen. Test: 30 tiles in a short window fetch fewer than 30.
2. Two pages of the same site can look identical (a shared login page); that must not be read as the bad picture. Rule: the match must be across different hosts.
3. A stale "Image not authorized" picture held in the browser's 1-day cache must not come back on retry: retries fetch with `cache: 'reload'`. Test records the `cache` setting each thum.io fetch is given (Playwright's request hooks don't show the headers it adds).
4. Removing a tile or a board must not leave its picture forever: a startup sweep drops pictures no board uses, only when every board could be read, and only pictures older than 10 minutes.
5. Offline or thum.io unreachable: the tile goes to `fail` ("no preview"), as an `<img>` error did before, and Retry previews brings it back.

---

### Task 1: Saved-picture store and loader

**Files:**
- Modify: `index.html` (CSP meta; new section `// ---------- saved previews (thum.io) ----------` after the file store; `peekInner`; the `error` listener; tile ↻; `queuePeeks`; CSS)
- Test: `tests/shots.test.js` (new); update mocks in `tests/peeks.test.js`, `tests/linkcheck.test.js` so each thum.io URL answers with different bytes (real screenshots differ; one shared 1x1 PNG would now read as the stand-in picture)

**Interfaces:**
- Produces: `SDB = 'mosaicPeek.shots'` (store `shots`, key = tile URL, record `{ blob, sig, host, at }`, index `sig`); `BAD_SHOTS = 'mosaicPeek.badShots'` (localStorage JSON array of sigs, last 20); `thumShot(t)` → `Promise<string|null>` (a `blob:` URL, or null after it has set the tile to `limited`/`fail`); `forgetShot(url)`; `freshShots` (Set of URLs whose next fetch uses `cache:'reload'`); `sweepShots()`.
- Sig = `crc32 hex + ':' + size` of the downloaded bytes (reuse `crcOf`; `crypto.subtle` is missing on file://).

- [x] **Step 1: Write failing tests in `tests/shots.test.js`**
  - `a thum.io preview is downloaded once and kept on the device`: Microlink answers 429; add `https://a.example`, `https://b.example`; wait for 2 `img.shot[src^="blob:"]`; thum.io requests == 2; `reload`; wait for 2 blob images again; thum.io requests still 2.
  - `the same picture for two sites is the stand-in picture: tiles are flagged and nothing is kept`: thum.io answers the same bytes for every URL; both tiles end `peek === 'limited'`; the `shots` store is empty; `.tile .st` reads `free previews used up · ↻ to retry`.
  - `Retry previews fetches a flagged tile fresh`: after the test above, thum.io answers distinct bytes; click `#btnPeeks`; both tiles show blob images; the retried thum.io requests carry `cache-control: no-cache`.
  - `a 403 or non-image answer flags the tile`: thum.io answers `403 text/html`; tile ends `limited`, store empty.
  - `only tiles near the screen are fetched`: viewport 800x500, 30 links; after `networkidle`, thum.io requests < 30.
  - `the tile's ↻ forgets its saved picture and fetches it again`.
- [x] **Step 2: Run** `node --test tests/shots.test.js` — expect FAIL (no blob images; thum.io URL used as `src`).
- [x] **Step 3: Implement** the store (copy the `fdb`/`idb` pattern, own database, version 1), the loader (concurrency 3, IntersectionObserver `rootMargin:'600px'` on the `.ph` card next to each `img.shot[data-thum]` (the hidden img itself never intersects), found by a MutationObserver pass), and rendering: a thum tile with `peek:'ok'` renders `<img class="shot" data-thum="<id>" alt="">` with no `src` followed by the usual `.ph` card reading `loading preview…`; CSS hides the img until it has a `src` and hides the `.ph` after it. Loader outcomes: kept or downloaded picture → set `src`; non-OK / non-image / known bad sig / same sig as another host's record (memory or store) → add sig to `BAD_SHOTS`, delete that host's record, set every tile on this board with those URLs to `limited` (`t.shot = ''`), one toast per page load: `thum.io's free previews are used up for now. Saved previews still show; try ↻ Retry previews later.`; network error → `fail`. Tile ↻ and `queuePeeks(true)` call `forgetShot` / add to `freshShots` for the tiles they retry. The `error` listener ignores `data-thum` images except to mark `fail` and forget the record. `limited` label becomes `free previews used up · ↻ to retry`.
- [x] **Step 4: Run** `npm run csp && node --test tests/shots.test.js` — expect PASS.
- [x] **Step 5: Commit** `Keep thum.io previews on the device and flag its stand-in picture`.

### Task 2: Sweep pictures no board uses

**Files:** Modify `index.html` (`sweepShots`, called once ~5 s after start); Test `tests/shots.test.js`.

**Interfaces:** Consumes `SDB` store and `boards` / `boardKey(id)`.

- [x] **Step 1: Failing test** `pictures no board uses are cleared, recent ones and other boards' are kept`: seed the store with an old record for an unused URL, a new one for an unused URL, an old one for a URL on a second board; reload; after the sweep only the first is gone.
- [x] **Step 2: Run** — expect FAIL.
- [x] **Step 3: Implement** `sweepShots()`: return if `unreadable != null || savePaused`; read every board's saved JSON; if any is missing or can't be parsed, return; delete records whose key isn't any tile's URL and `at < Date.now() - 600000`.
- [x] **Step 4: Run** — expect PASS.
- [x] **Step 5: Commit** `Clear saved previews that no board uses`.

### Task 3: iPhone preview bar guard

**Files:** Test `tests/shots.test.js` (or `tests/app.test.js`).

- [x] **Step 1: Test** `the preview's top buttons stay on screen on a phone`: for widths 320, 375, 393, 430 (`isMobile`, `hasTouch`), open a link tile's preview; every visible `#pv .bar` child has `right <= clientWidth` and `left >= 0`; `scrollWidth === clientWidth`.
- [x] **Step 2: Run** — expected PASS today (measured Dec 18 in Chromium emulation: iPhone SE 320 px, 15 at 393 px, 15 Pro Max at 430 px all wrap inside). If it fails, fix the CSS in the same task.
- [x] **Step 3: Commit** `Test that the preview buttons stay on screen on phones`.

### Task 4: Docs, full suite, PR

- [x] Update `CLAUDE.md` "Next" with one line on saved previews (`mosaicPeek.shots`, `sweepShots`, sig rule).
- [x] `npm test` — all pass.
- [x] Push `cl/eager-darwin-8ld72l`, open a draft PR, watch CI, write the iPhone check steps for Kyle.
