# File tiles, stage 1: Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Real files sit on the board as tiles (upload, folder upload, drag and drop), open in proper viewers, are stored in IndexedDB, and come back from one `.zip` backup; `.xlsx`, `.url` and `.webloc` join the link imports.

**Architecture:** File bytes live in one IndexedDB database; the board (still in `localStorage`) holds a `kind:'file'` tile with a pointer and metadata. Everything stays inside the single inline `<script>` of `index.html`, in new sections next to the code they extend. The zip reader and writer are small hand-written functions (stored entries out, stored or deflated in via `DecompressionStream`).

**Tech Stack:** Plain JS in `index.html`, IndexedDB, `DecompressionStream('deflate-raw')`, Playwright 1.63 + `node:test`.

**Spec:** `docs/superpowers/specs/2026-12-17-file-tiles-design.md` (stage 1 = everything above "Hands-on gallery", plus zoom and pan from stage 1 of that section).

## Global Constraints

- One `index.html`, no build step, no third-party library.
- CSP adds exactly `media-src 'self' blob:` and `frame-src blob:`; nothing else loosened. Run `npm run csp` after every script edit.
- Boards with no file tiles save, load and export exactly as today (plain `.json` export).
- Never open an uploaded file as a document in the app's origin, except a `.pdf` in the preview frame typed `application/pdf`. Downloads use a blob typed `application/octet-stream`.
- `file.type` is always re-derived from the extension, never trusted from input.
- Every path that drops tiles also deletes their stored files, checked by `boardId` + `file.id`.
- Thumbnail longest side 480 px; video poster at 1 s or 10% of duration, whichever is smaller.
- Table views: first sheet, first 500 rows.
- Junk skipped on upload: names starting with `.`, `Thumbs.db`, `desktop.ini`, anything under `__MACOSX/`.
- Folder groups: `Top`, `Top / Sub`, `Top / Sub / Deeper`.
- Tests wait on conditions, never fixed sleeps for app async work (lesson from PR 12's CI failures).
- PC browsers and iPhone: video `muted playsinline` for posters; folder picking hidden where `webkitdirectory` is unsupported.

## Review Focus

1. A file tile reaching any "is a web link" path (peeks queue, favicon, private toggle, site grouping, Open all) – expect it skipped. Test: file tiles cause zero outside requests (Task 3).
2. Remove a file tile, then Undo within 10 s – expect the file still opens. Test in Task 5.
3. Re-uploading the same files – expect duplicates skipped and no orphan bytes left. Test in Task 2 checks store count.
4. Restoring an old `.json` that still names `kind:'file'` tiles whose bytes are absent on this device – expect "File missing on this device" tiles, no crash. Test in Task 6.
5. Reload during/after upload – orphan sweep must not delete files of tiles that exist. Test in Task 5 reloads and reopens.

---

### Task 1: Foundations – CSP, file helpers, file store, sanitize

**Files:** Modify `index.html`; Create `tests/fixtures.js`; Test `tests/files.test.js`

**Interfaces – Produces (all inside the app script):**
- `isFile(t) -> bool`, `isWeb(t) -> bool` (`kind==='link'`); every former `!isNote(t)` meaning "web link" uses `isWeb`.
- `fileKind(name) -> 'image'|'video'|'pdf'|'table'|'text'|'other'`; `mimeOf(name) -> string`.
- `fsPut(id, rec)`, `fsGet(id) -> rec|undefined`, `fsDel(ids:string[], board:string)`, `fsKeys(board) -> [{id, at}]`, `fsDelBoard(board)`; rec = `{ boardId, blob, thumb, at }`.
- `crc32(bytes:Uint8Array, crc=0) -> number`.
- Test fixtures: `png(w,h)`, `zip(entries:[{name, data, deflate?}]) -> Buffer`, `xlsx(rows:string[][], links?) -> Buffer`, `fileDrop(page, selector, files)`.

- [ ] Write `tests/files.test.js` "a file tile from a crafted board is sanitized": restore `{kind:'file', file:{id:'bad id!', name:'../x.html', type:'text/html', size:'5'}}` → tile id safe, `file.name === 'x.html'`, `file.type === 'text/html'` re-derived from `.html` but tile renders as plain card, a tile with no valid `file.id` becomes a note.
- [ ] Implement; run `npm run csp && npm test`; commit.

### Task 2: Upload paths, folders → groups, list-file choice

**Interfaces – Consumes:** Task 1. **Produces:** `addFiles(entries:[{file, path}], groupId, opts) -> Promise`, `entriesFromDrop(dt) -> Promise<entries>`, `#btnUpFiles`, `#btnUpFolder`, `#fileUp`, `#dirUp`, `#dlgDrop` (buttons `#dropLinks`, `#dropKeep`).

Tests (files.test.js):
- upload one image → one `kind:'file'` tile, `file.hasThumb === true`, title = name without extension, IndexedDB holds 1 entry.
- upload several (png, pdf, txt, zip) → 4 tiles; toast counts files.
- folder upload (`setInputFiles('#dirUp', dir)`) with `Shots/a.png`, `Shots/Sub/b.png`, `Shots/.DS_Store` → groups `Shots`, `Shots / Sub`; junk skipped; Undo last import removes tiles and both groups.
- re-upload same files → `duplicate` in toast, store count unchanged.
- storage full: stub `fsPut` to throw `QuotaExceededError` on the 2nd file → 1 tile kept, toast says added 1 and skipped the rest, points to Export.
- drop a `.csv` file → `#dlgDrop` shows; "Import the links inside" makes link tiles; drop again + "Keep as a file" makes a file tile.

- [ ] Write tests, see them fail, implement, `npm run csp && npm test`, commit.

### Task 3: Rendering in Mosaic, Tree, Wall; stats line

**Produces:** `fileCard(t)`, `thumbUrl(t) -> Promise<string|null>` (cache `thumbUrls: Map`), `fmtSize(n)`.

Tests: image tile shows `<img>` from `blob:`; video tile carries ▶ badge; tree row shows name and size; wall renders file tiles; stats text matches `/\d+ files? · /`; no outside request is made for a board of only file tiles; a tile whose blob is missing shows "File missing on this device".

- [ ] Write tests, implement, run, commit.

### Task 4: Preview viewers

**Produces:** `fileView(t) -> Promise<void>` filling `#pvBig`; `zoomable(el)`; `tableRows(blob, name) -> Promise<string[][]>`.

Tests: image preview shows `img.photo`, ←/→ step only through image tiles of the group (skips the pdf), side list gets class `strip`; wheel zooms (`transform` scale > 1), double-click resets; pdf shows `iframe[src^="blob:"]` plus `#pvPdfTab` and Download; csv and xlsx kept as files show a `<table>` with header cells; json/md/txt/html show text in `<pre>` (HTML not rendered: no `iframe`, `__pwned` unset); other file shows Download, which saves bytes equal to the upload; `#pvPriv` and `#pvUrl` hidden; hand-off contains `- File: name (type, size)`.

- [ ] Write tests, implement, run, commit.

### Task 5: Removal and cleanup

**Produces:** `forgetFiles(tiles, {delay})`, `sweepOrphans()`; guards: `unreadable`, `savePaused`, storage-event reload flag, `uploading > 0`, entry younger than 10 min.

Tests: ✕ then Undo within the toast keeps bytes; ✕ then waiting past the delay frees bytes (test sets `window.__mpUndoMs = 200`); preview Remove, Undo last import, Clear board, Delete board, Restore (replace) each free bytes; reload keeps files of live tiles; an old orphan (`at` 11 min ago) is swept on load, a fresh one is not.

- [ ] Write tests, implement, run, commit.

### Task 6: Zip export and restore

**Produces:** `zipBlob(entries:[{name, blob, crc}]) -> Blob` (zip64 when > 4 GB or offsets overflow), `unzip(blob) -> Promise<Map<name, () => Promise<Blob>>>`; `exportBoard()` → `.zip` when any file tile, else `.json`; `restoreFile(file)` accepts `.zip` or `.json`.

Tests: export a board with files → zip download; clear; restore → same titles, notes, groups, and identical bytes (compare by download); link-only board still exports `.json`; old `.json` restore still works; restored `.json` naming absent files shows missing tiles; hostile zip (`board.json` with bad ids, `kind:'file'` named `javascript:alert(1)`, an HTML file in `files/`) runs no script, makes no navigation; deflated zip entries restore.

- [ ] Write tests, implement, run, commit.

### Task 7: Link-file types .xlsx .url .webloc

**Produces:** `fromXlsx(buf) -> items`, `fromUrlFile(text, name)`, `fromWebloc(text, name)`; `importFile` reads xlsx as bytes.

Tests: xlsx with header `title,url,group` → links in groups; xlsx with hyperlink cells; `.url` and `.webloc` → one link each titled with the file name; `#fileAny` accept list includes `.xlsx,.url,.webloc`.

- [ ] Write tests, implement, run, commit.

### Task 8: Storage warnings, docs, final checks

Stats line `N files · size`; `navigator.storage.estimate()` over 80% → `setWarn('space', …)`; iPhone non-persistent → `setWarn('persist', …)` once after the first upload. Update README and CLAUDE.md "Next" lines; write the iPhone check list into the PR body.

Tests: stub `navigator.storage.estimate` → warning shows; CSP refuses nothing across the suite (`errors` empty in every file test).

- [ ] Write tests, implement, `npm test` twice plus `MP_WAIT=40 npm test`, commit, push, draft PR, CI green.
