# "Fix these for me?" link checker: plan (issue #11)

Status: all 4 decisions made Dec 18, 2026. Stage 1 built (PR #17). Stage 2 built (Worker code, deploy steps, button), waiting on Kyle's deploy; stages 3 to 5 to do.

**Next action for Kyle:** deploy the Worker by following [checker/README.md](../../../checker/README.md) steps 1 to 7, then send Claude its address and the step 6 test table. Claude then runs `node tools/set-checker.js <address>`, which adds it to `connect-src`. Also still open: review the proposed new codes (table under "Starting error list").

## What issue #11 asks for

1. Find link tiles that are broken or return an error.
2. Use Kyle's Notion table of error codes ("Error code quick guide", Start here / Reference, Nov 7, 2026) to say what each code means.
3. On a broken tile, either suggest a fix or ask Kyle for a description.
4. Keep growing the list of error codes over time.
5. Clear up the errors you hit when uploading and loading files.

## The hard part: a static page can't see another site's error code

Mosaic Peek is one static `index.html` on GitHub Pages, so it has no server of its own. Browsers stop a page on `*.github.io` from reading the response of a request to another site unless that site allows it (CORS). Most sites don't allow it. A `no-cors` request returns an opaque response with status 0, so it can't tell a 200 from a 404. The page's Content-Security-Policy also allows `connect-src` only to `'self'` and `https://api.microlink.io`.

The real status code has to come from a service that fetches the link for us and allows the app to read the answer.

## Three ways to check links

I checked the figures below on Dec 18, 2026. I could reach Microlink's docs and its API directly. `developers.cloudflare.com`, `vercel.com` and `archive.org` were blocked by this session's network, so their figures come from search summaries and are marked **unverified**. Check those pages before building on them.

### Option A: Microlink's reported page status (no backend)

- **How it works.** The app already calls `api.microlink.io/?url=…&screenshot=true` for every peek. A live test against a missing page returned `"status": "success"` (the API worked) and a top-level **`"statusCode": 404`**, which is the target page's status. "success" therefore doesn't mean "the link works": you have to read `statusCode`.
- **Caveat.** `statusCode` isn't on Microlink's overview docs page ([overview](https://microlink.io/docs/api/getting-started/overview)). I only saw it in a live response, so treat it as undocumented and fail safe if it's missing.
- **Free limits** ([rate limit docs](https://microlink.io/docs/api/basics/rate-limit), [pricing](https://microlink.io/pricing)):
  - Without a key: **5 requests a day**. In my test the quota was counted per network (IP).
  - With a free key: 25 a day.
  - When the quota runs out, the API returns 429 with code `ERATE`.
  - The responses expose `x-rate-limit-remaining` and `x-rate-limit-reset`.
  - CORS is `*`, so the app can call it directly.
- **Paid.** Pro is **$49/month for 46,000 requests a month** (up to 420K on higher Pro tiers). A key can't be hidden in a static page, so a paid key would need a proxy anyway.
- **Fit.**
  - Good: it gives a status for free on every peek the app already makes.
  - Bad: it can't check a whole board, because 5 a day is shared with screenshots.
  - Bad: tiles that fell back to thum.io get no status.

### Option B: a small checker service (Cloudflare Worker) — recommended

- **How it works.**
  - A tiny Worker takes up to about 40 URLs.
  - For each one it sends a `HEAD` request, then falls back to `GET` when the site rejects `HEAD` (405/501) or returns nothing useful.
  - It follows redirects and returns `{url, status, finalUrl, error}`.
  - It sends `Access-Control-Allow-Origin` only for the Pages origin.
  - The app adds the Worker's origin to `connect-src`.
- **Free limits** (checked Dec 18, 2026 against the docs' source on GitHub, `cloudflare/cloudflare-docs`: [Workers limits](https://developers.cloudflare.com/workers/platform/limits/), [Feb 2026 subrequest change](https://developers.cloudflare.com/changelog/2026-02-11-subrequests-limit/)):
  - **100,000 requests a day**, reset at midnight UTC.
  - **10 ms CPU** per request. Time spent waiting on `fetch()` doesn't count.
  - **50 outside subrequests per request, and each redirect hop counts.** The Feb 2026 change lifted the limit only on paid plans; the free plan stays at 50.
  - **6 connections waiting for headers at once**; more are queued.
  - Because one link can take several fetches (HEAD, then GET, then redirects), 40 links don't fit in 50. Stage 2 sends **10 links a batch**. The Worker reserves 2 fetches per link, keeps a budget of 45, and answers `later` for links it had no room for; the app sends those again.
  - The paid plan is widely quoted at **$5/month** (unverified).
  - A personal board of a few hundred links fits easily in the free plan.
- **Safety rules the Worker must follow.** An open URL fetcher can be abused, so the Worker must:
  - accept only `http(s)` URLs;
  - refuse localhost, private and link-local addresses;
  - allow only the Pages origin;
  - cap batch size and redirects (5 or fewer);
  - time out each fetch at about 8 s;
  - never log URLs.
- **Fit.**
  - It checks the whole board for free.
  - It reports network failures (DNS, TLS, timeout) as well as HTTP codes.
  - It works under any key-less setup.
  - Cost: one Cloudflare account, plus a second small codebase (`checker/` folder in this repo, deployed with `wrangler`).
- **Alternative host.** Deno Deploy's free tier is quoted at 1M requests a month (unverified). One summary says Deno Deploy is due to be **sunset in April 2027** (unverified), so don't build on it. I couldn't read Vercel's Hobby limits, and Hobby is non-commercial only, which clashes with Gate B.

### Option C: browser-only signals (free, coarse)

- **How it works.**
  - A `fetch(url, {mode:'no-cors'})` that **rejects** means the site couldn't be reached: DNS failure, refused connection, bad certificate, or mixed content.
  - A fetch that resolves means "something answered", but the code is unknown.
  - An `http://` link that fails can then be retried as `https://`.
- **Costs.**
  - It needs `connect-src https:` in the CSP. That widens what a compromised script could contact, which works against the Phase 0 safety work.
  - It catches dead domains, but it can't see 404s, 403s or 5xx at all.
- **Fit.** Only worth it as a fallback when A and B are unavailable. I'd skip it.

### Comparison

| | A: Microlink status | B: Worker checker | C: Browser-only |
|---|---|---|---|
| Sees the real code (404, 403, 5xx) | Yes | Yes | No |
| Sees DNS / TLS / timeout | Partly (as a fail) | Yes | Yes |
| Free volume | 5/day (25 with free key), shared with screenshots | ~100K/day (unverified) | Unlimited |
| Paid step | $49/mo | ~$5/mo (unverified) | — |
| New infrastructure | None | One Worker + Cloudflare account | None |
| CSP change | None | Add Worker origin | Widen to `https:` |
| Privacy | URL goes to Microlink (already does for peeks) | URL goes to your own Worker | Browser contacts the site directly |

**Recommendation:** build both A and B.

- **A** costs nothing. It records the `statusCode` already present on every Microlink peek.
- **B** checks the whole board on demand.
- Leave C out.

## Starting error list (from Notion, Nov 7)

The app's list starts as Kyle's table. "Retry helps" comes from the guide's habit 1: retrying fixes 429 and 5xx, never 401, 403 or 404.

| Code | Meaning | What to do | Retry helps | Tile verdict |
|---|---|---|---|---|
| 400 | Bad request | Check what you typed or uploaded, then resend | No | Broken |
| 401 | Unauthorized (login missing or expired) | Log out and back in, or reconnect the account | No | Needs login |
| 403 | Forbidden (permission or block rule) | Don't retry. Check the account, try another network (cellular, VPN off). Still blocked: ask the owner or support | No | Blocked (may be fine in your browser) |
| 404 | Not found | Check the URL for typos or search the site | No | Broken |
| 407 | Proxy wants you to sign in | Sign in to the network or proxy | No | Network issue |
| 429 | Too many requests | Stop clicking, wait 1 to 5 minutes, try once | Yes | Try later |
| 500 | Server crashed | Wait 5 minutes, refresh once, check the status page | Yes | Try later |
| 502 | Bad gateway | Wait a few minutes, refresh once, check the status page | Yes | Try later |
| 503 | Overloaded or down | Wait and retry later, check the status page | Yes | Try later |
| 504 | Gateway timeout | Wait a few minutes, refresh once, check the status page | Yes | Try later |

**Proposed new codes: for Kyle to review first** (decision 3, Dec 18). The Notion guide stays unchanged until Kyle approves or edits this wording. Same layout as the Notion table, plus how a tile reads.

| Code | Meaning | What to do | Retry helps | Tile verdict |
|---|---|---|---|---|
| 301 / 308 | Moved permanently | Use the new address the site points to (the app offers it) | No | Fine, but offer the update |
| 410 | Gone (removed on purpose) | Open the archived copy, or find where the content went | No | Broken |
| DNS | The domain doesn't exist any more | Check the spelling, search for the site's new name, or open the archived copy | No | Broken |
| TLS | The site's security certificate is broken or expired | Don't enter anything there. Try again in a day; if it's still broken, use the archived copy | Sometimes | Try later |
| TIMEOUT | The site didn't answer in time | Wait a few minutes and check again once | Yes | Try later |
| REFUSED | The server turned the connection away | Wait and check again later; if it keeps happening the site may be gone | Yes | Try later |
| ERATE | Microlink's free daily checks are used up (the link itself may be fine) | Nothing to fix: it checks again tomorrow | Yes | Not checked |
| CHECKER-DOWN | The link checker couldn't be reached | Nothing to fix on the link: try the check again later | Yes | Not checked |
| NETWORK | The site couldn't be reached, for a reason the checker can't name (added with stage 2) | Open it yourself; if it fails there too, wait and check again later | Sometimes | Try later |
| REDIRECTS | The link sends you round more than 5 redirects, or in a loop (added with stage 2) | Open it in your browser; if it loops there too, find the page's current address | No | Broken |
| FILE-UNREADABLE | The file couldn't be read | Open it on your device to make sure it isn't damaged; for a CSV or text file, save it again as UTF-8 and reload | No | — |
| FILE-NO-SCHEME | Some lines look like links but have no `https://` | Let the app add `https://` to them, or fix them in the file | No | — |
| STORAGE-FULL | This device's storage for the app is full | Export a backup, then remove large files | No | — |
| FILE-MISSING | The file isn't on this device any more | Pick the file again ("Replace file…") or restore a backup that has it | No | — |
| FILE-EMPTY | The file is empty (0 bytes) | Check you picked the right file | No | — |
| FILE-TOO-BIG | The file is over 500 MB | It still works; backups of the board get slow, so keep big files elsewhere if you can | No | — |
| FILE-TYPE | The file's contents don't match its extension | Rename it with the right extension, or open it on your device | No | — |
| FILE-DECODE | The picture or video can't be shown in the browser | Download it and open it on your device | No | — |

Don't mark a link as broken from a 401, 403 or 429. Big sites often send these to automated checkers while working fine in a browser. Those tiles get a softer "couldn't confirm" state.

## How a broken tile looks and what it offers

### Data

- A web tile gains `check: { code, at, via, finalUrl }`. `via` is `microlink` or `checker`.
- Old boards without `check` load as "not checked".
- `isWeb(t)` gates everything. Notes and files are never sent to a checker.
- Private tiles and groups (`isPrivate`) are skipped, the same as for peeks.

### On the board

- A small corner badge carries the code (`404`, `DNS`, …):
  - red for Broken;
  - amber for Try later or Blocked;
  - none when the link is OK.
- A filter chip "Needs fixing (N)" shows only those tiles.
- The header gets a **"Fix these for me?"** button. It runs the checker over visible web tiles and opens the fix list.

### Fix panel

The panel opens from the badge or from the preview. It shows:

1. **The code and its meaning in plain words**, plus "What to do", from the error list.
2. **Suggested fixes**, shown only when they apply:
   - **Use https.** For `http://` links, check the `https://` version first and offer it only if it answers 2xx.
   - **Use the new address.** When the check followed a redirect to a different `finalUrl`.
   - **Try without `www.` / with `www.`**, or **remove tracking bits** (`utm_*`, `fbclid`), when that version checks OK.
   - **Open the archived copy.** A link to `https://web.archive.org/web/2*/<url>` needs no API call, so the CSP doesn't change. An optional upgrade would ask the Wayback availability API (`archive.org/wayback/available?url=`, free and key-less) for the closest snapshot, but that API's CORS and rate limit are unverified (about 1 a second is the community advice). Its `status` field is the code at capture time, not today's.
   - **Edit the link.** Opens the existing title/link editor.
   - **Search the site.** For 404s, opens a search for the page title on that domain.
3. **Ask Kyle instead.** When there's no fix, or the code isn't in the list, a short text box appears: "What is this / what should happen to it?" The answer goes into the tile's note with the code and date ("Link returned 404 on Dec 18, 2026: …"). Kyle can then:
   - keep it as a link;
   - turn it into a note tile, keeping the old URL as text;
   - mark it done.
4. **Fix all the easy ones.** In the fix list, one button applies every "Use https" and "Use the new address" fix that checked OK, then shows a summary that can be undone with Undo.

### Hand-off

The existing Hand-off brief gains a line for checked tiles, for example `Status: 404 Not found (checked Dec 18)`. Claude then sees the problem too.

## How the error list keeps growing

1. **One list in the app.** `ERRORS` is a small table in `index.html`: `code → meaning, todo, retry, verdict`. It's seeded from Kyle's Notion table above. It stays inline (no fetch), so it works offline and needs no CSP change.
2. **Unknown codes are caught, not hidden.** When a check returns a code that isn't in `ERRORS`:
   - the tile shows "Unknown code 418: describe it?";
   - the code goes into a per-device log `mosaicPeek.newCodes` with the URL's host, the date and how often it was seen (no full URLs).
3. **Kyle's description fills the gap locally.** When Kyle answers "What does this mean / what should I do?", the answer is stored in `mosaicPeek.errorNotes` and used for that code on this device immediately.
4. **"Copy new codes"** (in ⋯ → Error codes) copies the new rows as a Markdown table in the same `Code | Meaning | What to do` layout as the Notion page. Kyle can paste them into Notion and into a Claude hand-off.
5. **A Claude request moves them into the app.** "Add these codes to the error list" folds the rows into `ERRORS` and adds a test for each. Notion stays the human copy and `index.html` stays the app's copy. Each update is one PR, so the list's history is in git.
6. **Two copies of the Notion page exist.** One is in Reference (Nov 7) and one is in the Notion change log (Nov 9). This plan treats the **Reference** copy as the source.

## Upload and load errors (the file half of the issue)

The same error list and fix panel cover file problems, with `FILE-*` codes.

### Existing messages

These messages are already in the app (as of this plan). Each would get a code, a meaning and a fix:

| Today's message | Proposed code | Fix offered |
|---|---|---|
| "Couldn't read <file>: …" | `FILE-UNREADABLE` | Show the reason. For CSV/TXT, retry with UTF-16 or Windows-1252 decoding if the bytes look like it |
| "Nothing found in <file> (N links had no full address)" | `FILE-NO-SCHEME` | "Add `https://` to these N and import them" |
| "Storage is full: added X, Y not added" | `STORAGE-FULL` | Export backup, then list the largest files to remove |
| "This file is missing on this device" | `FILE-MISSING` | "Replace file…" picks the file again and keeps the tile's notes |
| "Backup saved, but N files were already missing" | `FILE-MISSING` | Same, listed together |

### New checks to add while building

- **Before upload:**
  - flag empty (0-byte) files (`FILE-EMPTY`);
  - warn on files over 500 MB (`FILE-TOO-BIG`: a warning, never a block; decision 4);
  - flag a type that doesn't match its extension (`FILE-TYPE`; the app already types files by name only, so this is a warning, not a block).
- **When loading a link list** (none of these appear to be handled yet; confirm in the parser before building):
  - handle CSVs that use `;` separators;
  - handle a byte-order mark;
  - handle quoted line breaks.
- **Files that won't open:** for images and videos that fail to decode in the viewer, show `FILE-DECODE` with "Download it and open it on your device".

## Build stages (each one PR, tests with each)

1. **Record what we already get.**
   - Save Microlink's `statusCode` on `check` during the existing peek.
   - Add the `ERRORS` table and the tile badges.
   - Add the fix panel with Edit link, archive link and "Ask me" only.
   - No new services, no CSP change.
2. **Checker Worker.** Built Dec 18, 2026, except the deploy.
   - `checker/` holds the Worker (`src/check.js`, entry point `src/index.js`), its safety rules, its tests (`checker/test/`, run by `npm test`) and the deploy steps (`checker/README.md`). Checked with wrangler 4.176.0: `deploy --dry-run` builds, and `wrangler dev` ran it in Cloudflare's runtime here.
   - Kyle deploys it from his existing Cloudflare account. **Waiting on Kyle.**
   - `tools/set-checker.js <address>` sets `CHECKER` in the page and adds the Worker origin to `connect-src`. **Not run yet: needs the address.**
   - The header's **🩺 Fix these for me?** button checks the web links on view (search and ☆ narrow it; private tiles are never sent), 10 a batch, 2 batches at a time. Problems then show under a **⚠ Needs fixing (N)** chip that filters the board. Without a checker the button says it isn't set up.
   - The Worker's network codes (`TIMEOUT`, `DNS`, `TLS`, `REFUSED`, `NETWORK`, `REDIRECTS`) go on tiles as codes but not into `ERRORS`, because decision 3 holds them for Kyle's review. Until then a tile shows them as "isn't in the error list yet". How Cloudflare reports a domain that doesn't exist is unverified (the `DNS` mapping is a best guess); the step 6 test after deploy shows it.
3. **Smart fixes.** https, new address, www, tracking cleanup, and "Fix all the easy ones" with Undo.
4. **Growing list.**
   - Unknown-code capture, local descriptions, "Copy new codes".
   - The hand-off status line.
5. **File errors.** `FILE-*` codes on the existing messages, then the new upload and list-loading checks.

Every stage that edits the inline `<script>` runs `npm run csp`. Tests use the `goto` / `reload` helpers and mock the checker and Microlink with Playwright routes, so CI never calls the real services.

## Decisions (answered Dec 18, 2026)

1. **Checker: B + A.** A Cloudflare Worker for whole-board checks, plus Microlink's status recorded for free (stage 1, built).
2. **Cloudflare account: use Kyle's existing one** (from another project); no new sign-up. Claude writes the Worker code (`checker/`) and step-by-step deploy notes; Kyle runs the login and deploy himself (`wrangler login`, `wrangler deploy`) and sends back the Worker's URL, which then goes into the app's `connect-src`. Keep the Worker's name and route separate from the other project's.
3. **New codes: show Kyle first.** The proposed wording is in the table under "Starting error list". The Notion guide is not changed until Kyle approves or edits it; only then do the codes go into Notion and `ERRORS`.
4. **File size: no hard block; warn on files over 500 MB.** Uploads already catch storage-full errors, the app warns when device storage passes 80%, and backups stream stored files with Zip64 past 4 GB, so the real limit is device space. 500 MB is a judgement call for when backups get slow.
