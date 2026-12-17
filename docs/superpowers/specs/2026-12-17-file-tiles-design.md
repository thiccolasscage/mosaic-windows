# File tiles and more link-file types: design

Status: draft for approval, Dec 17, 2026.

## Intent

Mosaic Peek is meant to hold links, unfinished projects, to-dos, files and songs. Today it only holds links and
text notes. This change lets real files sit on the board as tiles: single images, many files at once, or a whole
folder, with a folder becoming a group. It also widens the link import so more kinds of link lists can be loaded.

Success: you can drop a folder of screenshots, PDFs and clips on the board, see them as tiles in every view, open
them full screen, keep notes on them, copy a hand-off, and get them all back from one backup file.

## Goals

1. **File tiles** for any file. Real viewers for:
   - images (png, jpg, gif, webp, avif, bmp, svg shown only through `<img>`): the picture
   - PDFs: open in the full-screen preview
   - video (mp4, webm, mov where the browser can play it): poster frame on the tile, plays in the preview
   - list and text files kept as file tiles (`.csv .xlsx .json .txt .md .html .htm`): CSV and Excel open as a table
     (first sheet, first 500 rows), JSON, text and Markdown as readable text, HTML as its source text, never as a
     live page (builder's call, Dec 17: Kyle asked for a recommendation)
   - everything else (Word, audio, zip, ...): icon, file name, size, and a Download button
   - images open in a **photo viewer** (Kyle, Dec 17: "loads the image in a digital photobook/library"): the picture
     fits the screen, ←/→ keys and left/right swipe move to the previous/next photo in the same group (skipping
     non-image tiles), and the side list becomes a strip of thumbnails. Notes, title, favourite and hand-off stay
     available as for any tile.
2. **Upload paths**: "Upload files…" and "Upload folder…" in the + Add dialog; drag and drop of files and folders
   anywhere on the page (dropping on a group adds to that group, as today).
3. **Folders become groups.** Top folder name is the group; subfolders become groups named `Top / Sub`
   (`Top / Sub / Deeper` for deeper levels). Files at the top level of the folder go in `Top`.
4. **More link-file types** for "Load file…": `.xlsx` (first sheet), Windows `.url` and Mac `.webloc` shortcuts,
   on top of today's `.txt .md .csv .json .html`.
5. **List-type files ask each time when dropped.** Dropping a `.csv .xlsx .json .html .htm .txt .md .url .webloc`
   file shows a small choice: "Import the links inside" or "Keep as a file". One answer covers every list-type file
   in that drop. "Upload files/folder" never asks: everything becomes a file tile. "Load file…" never asks: it
   imports links (today's behaviour). A dropped **folder** never asks: everything inside it becomes file tiles, so
   a project folder's `package.json` or `README.md` doesn't scatter notes across the new groups (builder's call).
6. **One-file backup.** "Export board" saves one `.zip` holding `board.json` plus every file. "Restore board"
   accepts that `.zip` and still accepts old `.json` backups.

## Non-goals

- Audio player tile (audio files get the plain tile with Download; picked out of scope Dec 17).
- Syncing files between devices, or including them in future share-a-view links (they show as placeholders there).
- Moving boards themselves to IndexedDB (launch plan step 2.2 stays a separate change).
- Editing files, or PDF first-page thumbnails (would need pdf.js).

## Anti-goals (would make it a failure even if it works)

- An uploaded file can run script in the app's origin (HTML, SVG or anything else opened as a document).
- Existing boards change, slow down or lose data when they hold no files.
- Removing a tile, undoing an import, clearing or deleting a board, or replacing it by restore leaves the stored
  file behind forever (silent storage leak), or removes a file another tile still uses.
- The page gains a build step or a large third-party library.
- A backup that looks complete but silently leaves files out.

## Constraints (checked Dec 17, 2026)

- Boards live in `localStorage` (about 5 MB per site for all boards): `save()`/`load()` in `index.html`. File
  bytes cannot go there.
- Content-Security-Policy (`index.html` line 7) allows `img-src blob:` but `default-src 'self'` blocks `blob:`
  media and frames, and `object-src 'none'`. Video needs `media-src blob:`; PDFs need `frame-src blob:`. After any
  inline-script edit, `npm run csp` refreshes the script hash.
- `sanitize()` turns any tile whose `kind` isn't `note` into `link`. It must learn `kind: 'file'`.
- Many places use `!isNote(t)` to mean "is a web link" (peeks queue, favicons, private toggle, tree grouping by
  site, re-capture button, wall captions). File tiles must be excluded from all of those.
- Tests run the app from `file://` in Chromium with the network blocked. Probed Dec 17 on `file://` in the bundled
  Chromium: IndexedDB read/write, `crypto.subtle`, `DecompressionStream('deflate-raw')` and
  `navigator.storage.estimate` all work. Firefox and Safari on `file://`: not checked.
- Must work on **PC browsers and iPhone** (Kyle, Dec 17). Folder picking (`<input webkitdirectory>`) works on
  desktop browsers; as far as known, not on iPhone, where "Upload files…" opens the photo library / Files picker
  with multi-select instead. Not checked on a device.
- iPhone specifics the build must handle: video posters need `muted playsinline` to grab a frame; Safari may show
  only page 1 of a PDF in a frame (fallback below); Safari may clear site data for sites not opened in about 7 days
  unless the app is on the Home Screen (not checked). When storage isn't persistent on iPhone, a lasting warning
  says files may be cleared and suggests "Add to Home Screen" and Export.
- Files stay on the device only; nothing is uploaded to any server.
- The app is a single `index.html` with no build step (CLAUDE.md).

## Approaches considered

| | A. Files-only store (picked) | B. Move whole board first | C. Embed files in the board |
|---|---|---|---|
| How | Bytes in IndexedDB; the tile keeps a pointer | Do launch-plan step 2.2, then files | Files as base64 inside the board JSON |
| Risk to existing boards | None | Migration of every board | None |
| Capacity | Browser quota (large) | Browser quota | About 5 MB total |
| Cost | Medium | About 2x | Small |

Picked **A** (Dec 17): adds files without touching how existing boards save. B stays its own later step. C fills up
after a handful of photos.

Backup format: picked **one .zip** over two separate downloads or no file backup (Dec 17).

## Design

### Data

Tile shape (new kind; old boards without `kind` keep loading as before):

```
{ id, kind:'file', title, note, fav, done, added, batch,
  file:{ id, name, type, size, modified, crc, hasThumb, w, h } }
```

- `url` is `''` and `peek` is `'na'` for file tiles. `title` defaults to the file name without extension.
- `file.id` is a `SAFE_ID` key into the file store. `file.type` is the browser's MIME type, re-derived from the
  extension on restore (never trusted from a zip).
- Dedupe key: `f:` + lower-case name + size + modified time, so re-uploading the same folder skips duplicates.

File store: one IndexedDB database `mosaicPeek.files`, object store `files` keyed by `file.id`, value
`{ boardId, blob, thumb }`. `thumb` is a small JPEG/WebP blob (longest side 480 px) made at upload for images and
video; `null` otherwise.

### Upload pipeline

1. Collect `File`s with their relative folder path: from `<input multiple>`, from `<input webkitdirectory>`
   (`webkitRelativePath`), or from a drop via `DataTransferItem.webkitGetAsEntry()` walked recursively (entries
   must be grabbed synchronously inside the `drop` handler).
2. Skip junk: names starting with `.`, `Thumbs.db`, `desktop.ini`, `__MACOSX/`.
3. Per file: write blob to IndexedDB, compute CRC-32 (needed for the zip; done once here), make a thumbnail for
   images (canvas downscale; SVG drawn via `<img>` then canvas) and video (seek to 1 s or 10% and grab a frame).
   Thumbnail failure leaves `hasThumb:false` and the tile shows the type icon.
4. Add tiles through the same path as `addItems` so the import is one batch: "Undo last import" removes it, the
   toast counts files, and new folder groups are listed in `lastImport.groups`.
5. Show progress for large drops ("Adding 37 of 120…"); keep the page responsive (process a few at a time).

Storage full (`QuotaExceededError`): stop, keep what was added, toast how many were added and skipped, and point to
Export. `askPersist()` is called after the first file upload, as it is after link imports.

### Rendering

- A small cache maps `file.id` to an object URL for its thumbnail, filled on demand when a tile renders; revoked
  when the tile is removed or the board switches. Tiles render a placeholder first and fill in when the thumb loads
  (same approach as `refreshTile`).
- Mosaic and Wall: image/video tiles show the thumb (video with a ▶ badge); others show a coloured card with a type
  icon, file name, and size (like `noteCard`).
- Tree: file rows use a type icon and show the file name and size; never grouped by site.
- Preview (full screen): image = full-size picture; video = `<video controls>`; PDF = `<iframe>` of the PDF blob;
  everything else = big icon, name, size, type. PDF fallback when the frame shows nothing (no built-in viewer, or
  a browser that only shows page 1): an "Open in new tab" button that opens the same `application/pdf` blob, plus
  Download. This is allowed because the blob is only ever typed PDF, never HTML (builder's call). The "Open" button becomes "Download" for file tiles. Private toggle
  hidden. The Link field hidden for file tiles.
- Hand-off: `## Title`, `- File: name (type, size)`, notes. The file itself is not copied.

### Safety

- Never open an uploaded file as a document in the app's origin, except PDF in the preview frame. HTML, SVG, XML
  and any unknown type are only ever shown via `<img>` (images) or offered as a download.
- Downloads use a blob re-typed as `application/octet-stream` with the `download` attribute, so the browser saves
  rather than renders.
- The PDF frame uses a blob typed `application/pdf` only when the file's extension is `.pdf`.
- `sanitize()` accepts `kind:'file'` only with a `SAFE_ID` `file.id`, string name (cut to 200 chars, path parts
  stripped), numeric size, and a MIME type re-derived from the extension. A file tile whose blob is missing renders
  as "File missing on this device" with Remove, and is never treated as a link.
- CSP adds exactly `media-src 'self' blob:` and `frame-src blob:`. Nothing else is loosened.

### Removal and cleanup

Every path that drops tiles also deletes their stored files: `removeTile`, preview Remove, Undo last import, Clear
board, Delete board, and Restore (replace). Because two boards never share a `file.id`, deleting by id is safe.
On board load, an orphan sweep deletes store entries for this board whose id no tile uses (covers crashes between
the board save and the store write). The sweep never runs when:
- the board's saved data couldn't be read (`load()` fell back to an empty board), or saving is paused;
- the reload came from another tab (the `storage` event handler), or an upload is in progress;
- an entry is younger than 10 minutes (it may belong to an upload whose tiles aren't saved yet).

Deletes check the stored `boardId` as well as the id, because a plain `.json` restore keeps the board's old tile ids.

The tile's ✕ removes without a confirm today. For file tiles, the stored bytes are deleted only after a 10-second
"Removed · Undo" toast, so one stray click isn't permanent.

Folder names win over the group a folder was dropped on (same rule as bookmark folders in `addItems`).

### Export and restore (.zip)

- Export writes a zip with no compression (images and video are already compressed): `board.json` (same content as
  today's export, plus file metadata) and `files/<file.id>/<safe name>`. Built as a `Blob` from header bytes plus the
  stored file blobs, so large videos aren't copied into memory. Zip64 records when the total passes 4 GB. CRCs come
  from the stored `crc`.
- A board with no file tiles still exports plain `.json`, as today, so nothing changes for link-only boards.
- Restore accepts `.zip` (ours, or any zip holding a `board.json` in our shape) and `.json` (as today). Zip entries
  may be stored or deflated (`DecompressionStream`). Files are written to the store under fresh ids and tiles
  re-pointed; entries not referenced by `board.json` are ignored.
- The weekly backup reminder and "last export" date work the same for both formats.

### Link-file types

- `.xlsx`: unzip, read `xl/sharedStrings.xml` and the first sheet in `xl/workbook.xml` order; rows become the same
  records as CSV (header row with `url`/`title`/`note`/`group` used when present, otherwise any cell that looks like
  a link). Hyperlink cells (`xl/worksheets/_rels`) count as links.
- `.url`: the `URL=` line. `.webloc`: the `<string>` after `<key>URL</key>`. Title is the file name.
- These go through `itemsFromFile` and the existing `normalize`/`JUNK_LINK` checks.

### Status line and storage

The stats line adds file count and stored size (`12 files · 340 MB`). If `navigator.storage.estimate()` reports
over 80% used, a lasting warning suggests Export and removing large files.

## Hands-on gallery (Kyle, Dec 17: "a hands on gallery view not just a photobook")

Kyle picked all of: a Gallery view tab, zoom and pan, arrange and select, slideshow, plus "tagging, edit, etc".
This grows the work past one change, so it is split into stages, each its own pull request on top of the file
tiles. Order approved by Kyle Dec 17, one stage per session:

1. **File tiles core** (this document above): upload, folders, viewers, photo viewer with **zoom and pan** (pinch or
   scroll to zoom, drag to pan, double-tap or double-click to fit), zip backup, link-file types.
2. **Gallery view**: a 4th view beside Mosaic, Tree and Wall showing only photos and videos in a tight grid (rows of
   even height, photos keep their shape), a group filter, and **arrange and select**: drag to reorder; click-select,
   Shift-click range, Ctrl/Cmd-click add, long-press on iPhone; with a selection: move to group, favourite, mark done,
   remove (with undo), copy hand-off. **Slideshow**: full screen, 5 seconds per photo, pause, ←/→, Esc; videos play
   through.
3. **Tags**: any tile (link, note or file) can carry tags; tags show as chips, are typed in the preview, can be
   added to a whole selection, and filter every view; search also matches tags. Tags export with the board.
4. **Photo editing and details** (Kyle, Dec 17), all non-destructive: the original file is never changed; edits
   are saved as settings on the tile and can be reverted, and "Save edited copy" downloads the result. The zip backup
   keeps the original plus the edit settings.
   - rotate, flip, crop, brightness/contrast
   - one-tap filters (for example black-and-white, warm, cool)
   - draw or annotate on top: arrows, circles, freehand, text, kept as a separate layer
   - rename and details: file name (used for downloads), date taken (read from the photo when present, editable),
     caption

Builder's calls in this section: tags on every tile kind (not photos only); edits non-destructive, since nothing on
the board is ever deleted without a clear undo; the stage order above.

## Testing

Playwright tests (existing harness, `file://`, network blocked) for: upload single image, multi-file, folder with
subfolders → groups, drop of a list file shows the choice and both answers work, dedupe on re-upload, each removal
path frees the stored file, zip export then restore round-trips names/notes/groups/bytes, old `.json` restore still
works, `.xlsx`/`.url`/`.webloc` parsing, a hostile `board.json` inside a zip (bad ids, `kind:'file'` with a
`javascript:` name, HTML file typed `text/html`) can't run script, CSP refuses nothing during the tests, photo viewer steps only through images, text/table views of kept list files.
Kyle checks on his iPhone: pick several photos, open the viewer and swipe, play a video, open a PDF, export a zip.

## Decided by Kyle (Dec 17, 2026)

- File types with real viewers: images, PDFs and documents, video. Link imports: `.csv .html .json .xlsx`.
- Storage approach A. Backup as one `.zip`. Dropped list files ask each time.
- Must work on PC browsers and iPhone. Images open in a photobook-style viewer.
- Hands-on gallery in 4 stages, in the order listed above, one per session; editing adds filters, annotation, and
  rename and details.

## Builder's calls (listed so they can be checked)

- Folder → group naming with ` / ` for subfolders; junk-file skip list.
- Plain `.json` export kept for boards with no files.
- Thumbnail size 480 px; video poster at 1 s or 10%.
- No per-file size cap; storage-full handling instead.
- Audio files: plain tile with Download.
- Dropped folders never ask; only loose list files dropped on their own ask.
- PDF fallback: Open in new tab plus Download.
- Orphan-sweep guards, `boardId` check on delete, 10-second undo before file bytes are deleted.
- Ships as one release: file tiles and zip export merge together, so no live version exports a board that silently
  leaves files out. The link-file types (`.xlsx .url .webloc`) may go first in a smaller PR.

## Left to the builder

Exact icons and colours, progress UI wording, code layout inside `index.html`, test file split.
