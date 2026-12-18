// Shared setup: the app runs from file:// with every outside request blocked unless a test routes it.
const { chromium } = require('playwright');
const path = require('path');
const APP = 'file://' + (process.env.MP_APP || path.join(__dirname, '..', 'index.html'));
const KEY = 'mosaicPeek.v1';

async function launch(){ return chromium.launch(); }

// Under CPU load, Chromium sometimes fails to connect a page it has just loaded to localStorage: the browser drops
// the request when it races with the new document's commit (content/browser/dom_storage/dom_storage_context_wrapper.cc,
// IsRequestValid: "we'll just fail to bind"). The page then works on an empty localStorage of its own, and nothing it
// writes reaches the browser, so a saved board looks lost even though it is still stored. After every load, check that
// a value the page writes can be read from a second page in the same context; if not, load the page again. The app is
// never told about this check, and the value is removed before the test goes on.
// The probe page must share the page's origin: file:// pages use probe.html next to these tests, and pages served
// over http use /tests/probe.html from the same server, so a test's http server must serve the repo root at '/'.
const PROBE = 'file://' + path.join(__dirname, 'probe.html'), PROBE_KEY = 'test.storageProbe';
const probeFor = page => page.url().startsWith('file:') ? PROBE : new URL('/tests/probe.html', page.url()).href;
async function connected(page){
  const token = String(Math.random()), url = probeFor(page);
  await page.evaluate(([k, v]) => localStorage.setItem(k, v), [PROBE_KEY, token]);
  try {
    for (let i = 0; i < 2; i++){ // the probe page can lose the same race, so a miss is checked with a fresh one
      const probe = await page.context().newPage();
      try {
        await probe.goto(url);
        // Offline, the service worker answers a page it has not saved with the app itself: never probe from that.
        if (await probe.title() !== 'probe') throw new Error(`the storage probe did not load at ${url} (got "${await probe.title()}")`);
        if (await probe.evaluate(k => localStorage.getItem(k), PROBE_KEY) === token) return true;
      }
      finally { await probe.close(); }
    }
    return false;
  } finally { await page.evaluate(k => localStorage.removeItem(k), PROBE_KEY); }
}
// `ready` (optional) runs after each load and before the check, for a page that must finish something first.
async function load(page, go, ready){
  for (let i = 1; ; i++){
    await go();
    if (ready) await ready();
    if (await connected(page)) return;
    if (i === 5) throw new Error('localStorage was not connected after 5 page loads');
    process.stderr.write(`note: Chromium did not connect ${page.url()} to localStorage; loading it again\n`);
    go = () => page.reload();
  }
}
const goto = (page, url) => load(page, () => page.goto(url));
const reload = page => load(page, () => page.reload());

// A fresh page with an empty board. `errors` collects page errors and any Content-Security-Policy refusal.
// `app` opens another copy of the page (a file:// URL), such as one pointed at a link checker.
async function openApp(browser, { seed, route, app = APP } = {}){
  const ctx = await browser.newContext({ acceptDownloads:true });
  const outside = [];
  await ctx.route(/^https?:/, r => { outside.push(r.request().url()); return route ? route(r) : r.abort(); });
  const page = await ctx.newPage();
  const errors = [], dialogs = [];
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', m => { if (m.type() === 'error' && /Content Security Policy|Refused/i.test(m.text())) errors.push(m.text()); });
  page.answer = null; // what the next prompt() gets
  page.on('dialog', d => { dialogs.push({ type:d.type(), message:d.message() }); d.type() === 'prompt' ? d.accept(page.answer ?? undefined) : d.accept(); });
  await goto(page, app);
  await page.evaluate(([k, s]) => { localStorage.clear(); if (s) localStorage.setItem(k, typeof s === 'string' ? s : JSON.stringify(s)); }, [KEY, seed || null]);
  await reload(page);
  return { ctx, page, errors, dialogs, outside };
}

// The saved board, after the app's short save delay. With `before` (the stored text before an action), first wait
// up to 3 s for the save to land: file reads are async and the app waits 80 ms before saving, so on a slow CI
// machine a fixed pause can read the board too early. Actions that save nothing (a failing save) just time out.
// MP_WAIT=40 shortens the final pause, to check the tests still pass when saves land late.
const stored = (page, key) => page.evaluate(k => localStorage.getItem(k), key);
async function saved(page, key = KEY, before){
  if (before !== undefined) for (const end = Date.now() + 3000; Date.now() < end && await stored(page, key) === before;) await page.waitForTimeout(25);
  await page.waitForTimeout(+(process.env.MP_WAIT || 150));
  return JSON.parse(await stored(page, key) || 'null');
}
async function addText(page, text){
  const before = await stored(page, KEY);
  await page.click('#btnImport'); await page.fill('#taImport', text); await page.click('#btnDoImport');
  return saved(page, KEY, before);
}
async function addFile(page, name, content, type = 'text/plain'){
  const before = await stored(page, KEY);
  await page.setInputFiles('#fileAny', { name, mimeType:type, buffer:Buffer.from(content) });
  return saved(page, KEY, before);
}
async function restore(page, board){
  const before = await stored(page, KEY);
  await page.setInputFiles('#fileJson', { name:'board.json', mimeType:'application/json', buffer:Buffer.from(JSON.stringify(board)) });
  return saved(page, KEY, before);
}
async function menu(page, id){ await page.click('#menu summary'); await page.click('#' + id); }
const tiles = b => Object.values(b.tiles);
// A 1x1 PNG with `tag` after its end: browsers still show it, and each tag gives different bytes. Real screenshots of
// different sites differ, and the app reads the same thum.io bytes for two sites as thum.io's stand-in picture.
const PNG1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const shotPng = tag => Buffer.concat([PNG1, Buffer.from(String(tag))]);

module.exports = { APP, KEY, launch, load, goto, reload, openApp, stored, saved, addText, addFile, restore, menu, tiles, shotPng };
