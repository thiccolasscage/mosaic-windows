# mosaic-windows: agent handoff

Mosaic Peek: a mosaic of mini windows for links, unfinished projects, to-dos, files and songs. Import lists or bookmarks, preview tiles full screen, add notes, and copy a hand-off brief into Claude. Inspired by forevercomponents.com's browse → describe → copy hand-off flow. One static `index.html`, no build step. GitHub Pages serves it from this repo's root.

## Source of truth
GitHub is canonical. The Drive folder `SFW/mosaic-windows` (id `1KQ_wT347uYBmPVQoKNQy5mJCcGmpI7Au`) only holds pickup copies and the seed tarball.

## Ownership
SFW lane (Grok Bot / App Ideas). Keep Theme Spin, NSFW, and Aisle 69 assets out of this repo.

## Run
Open `index.html` directly, or `python3 -m http.server 8080` from the repo root.

## Tests
`npm ci && npx playwright install chromium && npm test` (GitHub Actions runs the same on every PR). After any edit to the inline `<script>` in `index.html`, run `npm run csp` to refresh the Content-Security-Policy hash, or the page script is blocked and the tests fail.
In tests, load or reload pages with the `goto` / `reload` helpers from `tests/helpers.js`, not `page.goto` / `page.reload`: under CPU load Chromium sometimes leaves a just-loaded page disconnected from localStorage, and the helpers check for that and load again.

## Next
- Check the Pages URL is still healthy.
- Tiles are `kind: 'link'` (http(s), Microlink peek), `kind: 'note'` (text, optional non-web link) or `kind: 'file'` (bytes in IndexedDB `mosaicPeek.files`, tile holds `file:{id,name,type,size,...}`). Use `isWeb(t)` for "is a web link", never `!isNote(t)`. Keep old boards (no `kind`) loading.
- File tiles: every path that drops tiles must also free their stored files (`forgetFiles`, `fsDelBoard`); the orphan sweep has guards, read `sweepOrphans` before touching it. Uploaded files are never opened as a page in the app's origin (only PDFs, in the preview frame).
- Next: stage 2 of docs/superpowers/specs/2026-12-17-file-tiles-design.md (gallery view, arrange and select, slideshow).
- Link checker (issue #11): plan in docs/superpowers/specs/2026-12-18-link-checker-design.md. Stage 1 done: Microlink's top-level `statusCode` is kept as `t.check` (`cleanCheck` validates it on load), `ERRORS` holds the codes (keep in step with Kyle's Notion "Error code quick guide"), `problem(t)` drives the tile badge and the preview's `#pvCheck` box. Stage 2 built: the Worker is in `checker/` (deploy steps in `checker/README.md`; never export anything but the handler from `checker/src/index.js`, the runtime refuses it), and the header's "Fix these for me?" button (`runChecker`) sends 10 links a batch, since Cloudflare's free plan allows only 50 fetches per request, redirect hops included. Waiting on Kyle to deploy and send the Worker's address; then run `node tools/set-checker.js <address>` (sets `CHECKER` and the CSP's `connect-src`, refreshes the hash), never hand-edit those. New codes wait for Kyle's review before going into Notion or `ERRORS`.
- Saved previews: a thum.io screenshot is fetched once (only for tiles near the screen) and kept in IndexedDB `mosaicPeek.shots`, keyed by the link; tiles never put the thum.io URL in an `<img>`. Its "Image not authorized" stand-in is spotted as the same bytes for two different hosts (or a 401/402/403/429 / non-image answer): the sig goes in `mosaicPeek.badShots`, nothing is kept, tiles go `limited`, and Retry previews or the tile's ↻ refetch with `cache:'reload'`. `sweepShots` drops pictures no board uses. Plan: docs/superpowers/plans/2026-12-18-saved-previews.md
- Boards: several per device (`boards` index in `mosaicPeek.boards`, current id in `mosaicPeek.board`); board `main` keeps the original key `mosaicPeek.v1`, others use `mosaicPeek.b.<id>`.
- Installable app: `manifest.webmanifest`, `sw.js` (network-first offline copy, `?nosw` removes it), icons. Only wired up over http(s); file:// stays as before.
- Decided Oct 31, 2026: local-first storage with optional sign-in and sync; share-a-view links (snapshot first, server links with sync) after the Phase 0 safety fixes. See docs/LAUNCH_PLAN.md.
- Views: Mosaic (groups grid), Tree (outline), Wall (forever wall: the visible items packed once into a patch that repeats endlessly; only tiles near the viewport are in the DOM, see `layoutWall` / `drawWall`).
- Later: live/animated tiles on the wall, an audio player tile, Microlink API key tier, browser extension that reads open tabs, sync.
