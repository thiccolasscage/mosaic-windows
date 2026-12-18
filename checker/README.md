# Link checker Worker: deploy steps

This is the small Cloudflare service behind **"Fix these for me?"** (issue #11, stage 2). The app sends it up to 10 links at a time. For each one it answers with the page's status (`200`, `404`, …), the new address if the link redirects, or a short error code (`TIMEOUT`, `DNS`, …). Plan: [docs/superpowers/specs/2026-12-18-link-checker-design.md](../docs/superpowers/specs/2026-12-18-link-checker-design.md).

**What you do:** steps 1 to 7, about 10 minutes. **What Claude does after:** step 8, which points the app at your Worker.

## What it costs and what it can do

Figures from Cloudflare's [limits page](https://developers.cloudflare.com/workers/platform/limits/), read from its source on Dec 18, 2026:

| Free plan limit | What it means here |
|---|---|
| 100,000 requests a day | One batch of 10 links is one request, so a 300-link board takes about 30 |
| 50 outside fetches per request, redirect hops included | The Worker counts its fetches. Links it had no room for go back to the app, which sends them in the next batch |
| 10 ms of CPU per request | Waiting on sites doesn't count. Checking a batch uses very little |

## Safety rules built in

- It only answers the Mosaic Peek page (`https://thiccolasscage.github.io`). Browsers enforce this. A script can fake that header, so the rules below are what actually limit it.
- It only fetches `http(s)` links on normal ports. It never contacts your own network (`localhost`, `192.168.x.x`, `10.x.x.x`, `.local` names and so on), and it checks again after every redirect.
- At most 20 links a request, 5 redirects a link, 8 seconds a fetch.
- It reads only the status, never the page itself. It **logs nothing**, and `wrangler.toml` turns Cloudflare's logs and traces off for this Worker. That matters because Cloudflare turns logging on for new Workers by default, and its traces record the full address of every link a Worker fetches.

## Steps (Windows PC, PowerShell)

**Window:** open **Windows PowerShell** from the Start menu (type "PowerShell"). **Starting folder:** any. Every command below builds its own full path from your user folder.

### 1. Check Node.js and Git

```powershell
node --version
git --version
```

- `node` must print **v22.19.0 or newer**, because that's what wrangler 4.176.0 needs. If it's older or missing, install the LTS version from nodejs.org, then close and reopen PowerShell.
- `git` must print a version. If it's missing, install Git for Windows.

> **wrangler** is Cloudflare's command-line tool for Workers. `npx` downloads it and runs it, so there's nothing to install for it.

### 2. Get a copy of the checker

```powershell
$Repo = Join-Path $env:USERPROFILE 'mosaic-link-checker-deploy'
if (Test-Path -LiteralPath $Repo) { Write-Host "Already there: $Repo  (run: git -C `"$Repo`" pull)" } else { git clone --depth 1 --branch cl/adoring-davinci-4m70dh https://github.com/thiccolasscage/mosaic-windows.git $Repo }
Set-Location -LiteralPath (Join-Path $Repo 'checker')
Get-ChildItem
```

- This makes a new folder, `mosaic-link-checker-deploy`, inside your user folder. It doesn't touch any other copy of the repo.
- You should see `wrangler.toml`, `package.json`, `README.md`, and the `src` and `test` folders.
- `cl/adoring-davinci-4m70dh` is the branch of the pull request. If that pull request has already merged, use `--branch main` instead.

### 3. Sign in to Cloudflare

```powershell
npx --yes wrangler@4.176.0 login
```

A browser tab opens and asks you to let Wrangler use your Cloudflare account. Sign in with the account you already use and click **Allow**. PowerShell then says you're logged in.

> Wrangler may show a yellow box recommending Cloudflare's newer `cf` tool. You can ignore it: wrangler still deploys Workers.

### 4. Check the account and the name

```powershell
npx --yes wrangler@4.176.0 whoami
npx --yes wrangler@4.176.0 deployments list --name mosaic-link-checker
```

- `whoami` lists your account(s). If more than one is listed, the deploy asks which to use: pick the one your other project lives in.
- `deployments list` should say the Worker **doesn't exist yet**, so the name is free.
  - If it lists deployments instead, a Worker called `mosaic-link-checker` already exists. Stop and tell Claude: deploying would replace it.
  - I couldn't run this one without your account, so its exact wording may differ.

### 5. Deploy

```powershell
npx --yes wrangler@4.176.0 deploy
```

- The output ends with the Worker's address, like `https://mosaic-link-checker.<your-subdomain>.workers.dev`. Copy it.
- The Worker only gets that free `workers.dev` address. No routes or domains are added, so your other project is untouched.
- If wrangler asks you to register a `workers.dev` subdomain, your account doesn't have one yet. Pick any name: it becomes part of the address.

### 6. Test it

Paste your address in the first line, then run all four lines:

```powershell
$Url = 'https://mosaic-link-checker.YOUR-SUBDOMAIN.workers.dev'
Invoke-RestMethod -Uri "$Url/"
$Body = '{"urls":["https://github.com","https://github.com/thiccolasscage/this-page-does-not-exist-xyz","https://no-such-domain-mosaic-xyz123.com"]}'
(Invoke-RestMethod -Method Post -Uri "$Url/check" -Headers @{ Origin = 'https://thiccolasscage.github.io' } -ContentType 'application/json' -Body $Body).results | Format-Table url, status, error, finalUrl
```

What you should see:

| Line | Expected |
|---|---|
| `Invoke-RestMethod -Uri "$Url/"` | `ok: True`, `service: mosaic-link-checker` |
| `https://github.com` | status `200` |
| the missing GitHub page | status `404` |
| `no-such-domain-mosaic-xyz123.com` | an error code, probably `DNS` or `NETWORK` |

The last row is the one I couldn't test: Cloudflare doesn't document how its network reports a domain that doesn't exist. Whatever it shows tells Claude whether the `DNS` code needs adjusting.

### 7. Send Claude two things

1. The Worker's address.
2. The table from step 6 (a screenshot is fine).

### 8. Claude points the app at it

Claude runs this in the repo, then the tests, then pushes:

```
node tools/set-checker.js https://mosaic-link-checker.<your-subdomain>.workers.dev
npm test
```

`set-checker.js` sets the address in the page's script and adds it to the page's **allowed connections**, which is the Content-Security-Policy's `connect-src` list. Without that, the browser blocks the page from talking to the Worker. The script then refreshes the CSP hash. `node tools/set-checker.js --off` takes it back out.

Until this step, the **🩺 Fix these for me?** button just says the checker isn't set up yet.

## Later

- **Testing a local copy** (`python3 -m http.server 8080`): add `http://localhost:8080` to `ALLOWED_ORIGINS` in `wrangler.toml` (comma-separated), then deploy again.
- **Updating the Worker** after a code change: repeat step 2's `git pull`, then step 5.
- **Removing it:** from the `checker` folder, `npx --yes wrangler@4.176.0 delete` deletes the Worker from your account. Then ask Claude to run `node tools/set-checker.js --off`.

## For developers

- `src/check.js` holds the checker. `src/index.js` is the Worker's entry point and exports only the handler, because Cloudflare's runtime treats every export of the entry file as an entry point.
- Tests: `node --test checker/test/*.test.mjs`. `npm test` from the repo root runs them too. They use a fake `fetch`, so no site is contacted.
- Answer format: `{"results":[{url, status?, finalUrl?, error?, later?, bot?}]}`. The codes `error` can hold:
  - `BAD-URL` and `SKIPPED`: refused links. The app keeps nothing for them.
  - `TIMEOUT`, `DNS`, `TLS`, `REFUSED`, `NETWORK`, `REDIRECTS`: shown on the tile.
- `bot: true` means a Cloudflare bot check answered instead of the site, so the app keeps nothing.
- New codes go into the app's error list only after Kyle approves their wording (decision 3 in the plan). Until then a tile shows them as "isn't in the error list yet".
