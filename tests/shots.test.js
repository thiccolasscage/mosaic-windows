// Saved previews: a thum.io screenshot is downloaded once and kept on the device (IndexedDB mosaicPeek.shots), and
// thum.io's stand-in picture ("Image not authorized", sent once its free monthly loads are used up) is never kept:
// the tiles are flagged and Retry previews fetches them again. Plan: docs/superpowers/plans/2026-12-18-saved-previews.md
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { APP, KEY, launch, goto, openApp, reload, addText, saved, menu, tiles, shotPng } = require('./helpers');

let browser; before(async () => { browser = await launch(); }); after(() => browser.close());
const THUM = 'https://image.thum.io/';

// Microlink is always out of free screenshots, so every link goes to thum.io. `answer(url)` decides thum.io's reply.
function mock(answer = u => ({ contentType:'image/png', body:shotPng(u) })){
  const thum = [];
  const route = r => {
    const u = r.request().url();
    if (u.startsWith('https://api.microlink.io/')) return r.fulfill({ status:429, body:'{}' });
    if (u.startsWith(THUM)){ thum.push(u); return r.fulfill(m.answer(u)); }
    return r.fulfill({ contentType:'image/png', body:shotPng('favicon') });
  };
  const m = { route, thum, answer };
  return m;
}
// Records the cache setting of each thum.io fetch: a retry must skip the browser's day-long copy (cache:'reload').
// Playwright's request hooks don't show the headers that setting adds, so the page's fetch is wrapped instead.
async function spyFetch(page){
  await page.context().addInitScript(() => { const f = window.fetch; window.__thumFetches = [];
    window.fetch = (u, o) => { if (String(u).startsWith('https://image.thum.io/')) window.__thumFetches.push((o && o.cache) || 'default'); return f(u, o); }; });
  await reload(page);
}
const fetchModes = page => page.evaluate(() => window.__thumFetches);
const shotCount = page => page.evaluate(() => new Promise((res, rej) => {
  const r = indexedDB.open('mosaicPeek.shots');
  r.onsuccess = () => { const db = r.result; if (!db.objectStoreNames.contains('shots')){ db.close(); res(0); return; }
    const q = db.transaction('shots').objectStore('shots').count(); q.onsuccess = () => { db.close(); res(q.result); }; q.onerror = () => rej(q.error); };
  r.onerror = () => rej(r.error);
}));
const blobs = (page, n) => page.waitForFunction(n => document.querySelectorAll('#board .tile img.shot[src^="blob:"]').length === n, n, { timeout:8000 });
const peeks = (page, want) => page.waitForFunction(want => {
  const b = JSON.parse(localStorage.getItem('mosaicPeek.v1') || '{"tiles":{}}');
  return Object.values(b.tiles).filter(t => t.kind === 'link').every(t => t.peek === want);
}, want, { timeout:8000 });

test('a thum.io preview is downloaded once and kept on the device', async () => {
  const m = mock();
  const { page, errors } = await openApp(browser, { route:m.route });
  await addText(page, 'https://a.example\nhttps://b.example');
  await blobs(page, 2);
  assert.equal(m.thum.length, 2);
  assert.equal(await shotCount(page), 2);
  const b = await saved(page);
  assert.ok(tiles(b).every(t => t.via === 'thum' && t.peek === 'ok'));
  await reload(page);
  await blobs(page, 2);
  assert.equal(m.thum.length, 2, 'no new thum.io load after a reload');
  assert.deepEqual(errors, []);
});

test('the same picture for two sites is the stand-in picture: tiles are flagged, nothing is kept, and Retry previews fetches them fresh', async () => {
  const m = mock(() => ({ contentType:'image/png', body:shotPng('Image not authorized') }));
  const { page, errors } = await openApp(browser, { route:m.route });
  await spyFetch(page);
  await addText(page, 'https://a.example\nhttps://b.example');
  await peeks(page, 'limited');
  assert.equal(await shotCount(page), 0);
  await page.waitForFunction(() => [...document.querySelectorAll('#board .tile .st')].filter(e => e.textContent === 'free previews used up · ↻ to retry').length === 2);
  assert.match(await page.textContent('#toast'), /thum\.io's free previews are used up/);
  // the remembered picture is refused at once, even for a new site and after a reload
  await reload(page);
  await addText(page, 'https://c.example');
  await peeks(page, 'limited');
  assert.equal(await shotCount(page), 0);
  // thum.io works again: Retry previews brings real pictures, skipping the browser's copy of the stand-in
  m.answer = u => ({ contentType:'image/png', body:shotPng(u) });
  const n = m.thum.length, f = (await fetchModes(page)).length;
  await menu(page, 'btnPeeks');
  await blobs(page, 3);
  assert.equal(m.thum.length - n, 3);
  assert.deepEqual((await fetchModes(page)).slice(f), ['reload', 'reload', 'reload']);
  assert.equal(await shotCount(page), 3);
  assert.deepEqual(errors, []);
});

test('two pages of one site may look the same: that is not the stand-in picture', async () => {
  const m = mock(() => ({ contentType:'image/png', body:shotPng('one login page') }));
  const { page } = await openApp(browser, { route:m.route });
  await addText(page, 'https://login.example/a\nhttps://login.example/b');
  await blobs(page, 2);
  assert.equal(await shotCount(page), 2);
});

test('only the links that got the stand-in picture are flagged, not other pages of the same site', async () => {
  const m = mock(u => ({ contentType:'image/png', body:shotPng(/\/p1$|other/.test(u) ? 'Image not authorized' : u) }));
  const { page } = await openApp(browser, { route:m.route });
  await addText(page, 'https://same.example/p1\nhttps://same.example/p2\nhttps://other.example');
  await page.waitForFunction(() => {
    const ts = Object.values(JSON.parse(localStorage.getItem('mosaicPeek.v1')).tiles), by = u => ts.find(t => t.url === u).peek;
    return by('https://same.example/p1') === 'limited' && by('https://other.example') === 'limited' && by('https://same.example/p2') === 'ok';
  }, null, { timeout:8000 });
  await page.waitForFunction(() => document.querySelectorAll('#board .tile img.shot[src^="blob:"]').length === 1);
  assert.equal(await shotCount(page), 1);
});

test('a 403 or a page instead of a picture flags the tile and keeps nothing', async () => {
  const m = mock(u => u.includes('a.example') ? { status:403, contentType:'text/html', body:'Key value does not match.' } : { contentType:'text/html', body:'<p>hi</p>' });
  const { page } = await openApp(browser, { route:m.route });
  await addText(page, 'https://a.example\nhttps://b.example');
  await peeks(page, 'limited');
  assert.equal(await shotCount(page), 0);
});

test('when thum.io cannot be reached the tile shows no preview, and is not stuck', async () => {
  const m = mock();
  const { page } = await openApp(browser, { route:r => r.request().url().startsWith(THUM) ? r.abort() : m.route(r) });
  await addText(page, 'https://a.example');
  await peeks(page, 'fail');
  assert.equal(await shotCount(page), 0);
});

test('only tiles near the screen are fetched', async () => {
  const m = mock();
  const { page } = await openApp(browser, { route:m.route });
  await page.setViewportSize({ width:800, height:500 });
  await addText(page, Array.from({ length:40 }, (_, i) => `https://s${i}.example`).join('\n'));
  await page.waitForFunction(() => !/loading/.test(document.querySelector('#stats').textContent));
  await page.waitForLoadState('networkidle');
  assert.ok(m.thum.length > 0 && m.thum.length < 40, `${m.thum.length} of 40 fetched`);
  const n = m.thum.length;
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await page.waitForFunction(n => document.querySelectorAll('#board .tile img.shot[src^="blob:"]').length > n, n);
});

test("the tile's ↻ forgets its saved picture and fetches it again", async () => {
  const m = mock();
  const { page } = await openApp(browser, { route:m.route });
  await spyFetch(page);
  await addText(page, 'https://a.example');
  await blobs(page, 1);
  assert.equal(m.thum.length, 1);
  await page.locator('#board .tile').hover();
  await page.click('#board .tile .acts button[title^="Re-capture"]');
  await page.waitForFunction(() => document.querySelectorAll('#board .tile img.shot[src^="blob:"]').length === 1);
  await blobs(page, 1);
  assert.equal(m.thum.length, 2);
  assert.deepEqual(await fetchModes(page), ['default', 'reload']);
  assert.equal(await shotCount(page), 1);
});

test('a preview the browser cannot show is dropped and the tile shows no preview', async () => {
  const m = mock(() => ({ contentType:'image/png', body:Buffer.from('not really a png') }));
  const { page } = await openApp(browser, { route:m.route });
  await addText(page, 'https://a.example');
  await peeks(page, 'fail');
  assert.equal(await shotCount(page), 0);
});

test('pictures no board uses are cleared; recent ones and other boards\' are kept', async () => {
  const m = mock();
  const { page } = await openApp(browser, { route:m.route });
  const seed = page.evaluate(() => {
    localStorage.setItem('mosaicPeek.boards', JSON.stringify([{ id:'main', name:'Main' }, { id:'b2', name:'Two' }]));
    localStorage.setItem('mosaicPeek.b.b2', JSON.stringify({ version:2, groups:[{ id:'ungrouped', name:'Ungrouped', tileIds:['t'] }], tiles:{ t:{ id:'t', kind:'link', url:'https://other-board.example', peek:'ok', via:'thum', shot:'https://image.thum.io/get/width/800/crop/600/https://other-board.example' } } }));
    return new Promise((res, rej) => {
      const r = indexedDB.open('mosaicPeek.shots', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('shots').createIndex('sig', 'sig');
      r.onsuccess = () => { const db = r.result, tx = db.transaction('shots', 'readwrite'), s = tx.objectStore('shots'), old = Date.now() - 11 * 60000;
        s.put({ blob:new Blob(['x']), sig:'1:1', host:'gone.example', at:old }, 'https://gone.example');
        s.put({ blob:new Blob(['y']), sig:'2:1', host:'new.example', at:Date.now() }, 'https://new.example');
        s.put({ blob:new Blob(['z']), sig:'3:1', host:'other-board.example', at:old }, 'https://other-board.example');
        tx.oncomplete = () => { db.close(); res(); }; tx.onerror = () => rej(tx.error); };
      r.onerror = () => rej(r.error);
    });
  });
  await seed;
  await reload(page);
  const keys = () => page.evaluate(() => new Promise(res => { const r = indexedDB.open('mosaicPeek.shots'); r.onsuccess = () => { const db = r.result, q = db.transaction('shots').objectStore('shots').getAllKeys(); q.onsuccess = () => { db.close(); res(q.result.sort()); }; }; }));
  await page.waitForFunction(() => window.__mpShotsSwept === true, null, { timeout:10000 });
  assert.deepEqual(await keys(), ['https://new.example', 'https://other-board.example']);
});

test("the preview's top buttons stay on screen on a phone", async () => {
  for (const width of [320, 375, 393, 430]){
    const ctx = await browser.newContext({ viewport:{ width, height:800 }, isMobile:true, hasTouch:true, deviceScaleFactor:1 });
    await ctx.route(/^https?:/, r => r.abort());
    const page = await ctx.newPage();
    await goto(page, APP);
    await page.evaluate(k => localStorage.setItem(k, JSON.stringify({ version:2, groups:[{ id:'ungrouped', name:'Ungrouped', tileIds:['a', 'b'] }],
      tiles:{ a:{ id:'a', kind:'link', url:'https://example.com/a/fairly/long/path', title:'A fairly long title for a link', peek:'fail' }, b:{ id:'b', kind:'link', url:'https://example.org', peek:'fail' } } })), KEY);
    await reload(page);
    await page.locator('#board .tile').first().click();
    await page.waitForSelector('#pv.open');
    const r = await page.evaluate(() => {
      const W = document.documentElement.clientWidth;
      const out = [...document.querySelectorAll('#pv .bar > *')].filter(e => e.offsetParent).map(e => { const q = e.getBoundingClientRect(); return { id:e.id || e.className, left:q.left, right:q.right }; }).filter(b => b.left < 0 || b.right > W);
      return { W, sw:document.documentElement.scrollWidth, pv:document.getElementById('pv').scrollWidth, out };
    });
    assert.deepEqual(r.out, [], `${width}px: ${JSON.stringify(r)}`);
    assert.equal(r.sw, r.W, `${width}px page scrolls sideways`);
    await ctx.close();
  }
});
