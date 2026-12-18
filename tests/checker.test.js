// "Fix these for me?" stage 2: the header button sends the links on view to the link checker Worker and keeps its
// answers on the tiles. The Worker is faked with a Playwright route; the page under test is a copy of index.html
// pointed at it by tools/set-checker.js, so the real CSP (with the checker's address added) is what's tested.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), path = require('path');
const { launch, openApp, saved, tiles } = require('./helpers');
const { setChecker } = require('../tools/set-checker');
const { withHash } = require('../tools/csp-hash');

const CHECKER = 'https://checker.example';
const SRC = path.join(__dirname, '..', 'index.html');
const COPY = path.join(__dirname, '..', 'test-results', 'checker-app', 'index.html');
let browser, APP;
before(async () => {
  fs.mkdirSync(path.dirname(COPY), { recursive:true });
  fs.writeFileSync(COPY, setChecker(fs.readFileSync(SRC, 'utf8'), CHECKER + '/'));
  APP = 'file://' + COPY;
  browser = await launch();
});
after(() => browser.close());

const AT = Date.UTC(2026, 11, 18, 12);
function board(links, extra = {}){
  const ts = {};
  links.forEach((url, i) => { ts['t' + i] = { id:'t' + i, kind:'link', url, title:'Page ' + i, note:'', peek:'ok', shot:'https://img.example/' + i + '.png', via:'microlink', added:1 }; });
  return { groups:[{ id:'ungrouped', name:'Ungrouped', tileIds:Object.keys(ts) }], tiles:ts, ...extra };
}
// A fake Worker: `answer(url)` gives each result; every request body is kept in `seen`.
function worker(answer, { status = 200, slow = 0, seen = [], open = { now:0, most:0 } } = {}){
  return async r => {
    const u = r.request().url();
    if (!u.startsWith(CHECKER)) return r.fulfill({ contentType:'image/png', body:Buffer.alloc(0) });
    assert.equal(u, CHECKER + '/check');
    assert.equal(r.request().method(), 'POST');
    const { urls } = JSON.parse(r.request().postData());
    seen.push(urls);
    open.now++; open.most = Math.max(open.most, open.now);
    await new Promise(res => setTimeout(res, slow));
    open.now--;
    if (status !== 200) return r.fulfill({ status, body:'no' });
    return r.fulfill({ contentType:'application/json', body:JSON.stringify({ results:urls.map(url => ({ url, ...answer(url) })) }) });
  };
}
const finished = page => page.waitForFunction(() => !document.querySelector('#btnFix').disabled && /Fix these/.test(document.querySelector('#btnFix').textContent));
const toastText = page => page.locator('#toast').textContent();

test('set-checker adds the address to the script and to the allowed connections, and nothing else', () => {
  const html = fs.readFileSync(SRC, 'utf8'), out = setChecker(html, 'https://mosaic-link-checker.someone.workers.dev');
  assert.match(out, /const CHECKER = 'https:\/\/mosaic-link-checker\.someone\.workers\.dev';/);
  assert.match(out, /connect-src 'self' https:\/\/api\.microlink\.io https:\/\/image\.thum\.io https:\/\/mosaic-link-checker\.someone\.workers\.dev;/, 'thum.io stays allowed for saved previews');
  assert.equal(withHash(out).html, out, 'the CSP hash matches the changed script');
  assert.equal(setChecker(setChecker(out, 'https://other.example'), ''), html, 'changing it again and turning it off gives the original back');
  for (const bad of ['http://a.example', 'https://a.example/check', 'https://u:p@a.example', 'https://a.example/?x=1', 'nope'])
    assert.throws(() => setChecker(html, bad), /address/, bad);
  assert.match(html, /const CHECKER = '';/, 'the committed page has no checker until Kyle deploys one');
});

test('without a checker the button says so and nothing is sent', async () => {
  const { page, errors, outside } = await openApp(browser, { seed:board(['https://a.example']) });
  await page.click('#btnFix');
  assert.match(await toastText(page), /isn't set up yet/);
  assert.deepEqual(outside.filter(u => !/img\.example|google\.com|thum\.io/.test(u)), [], 'only pictures were asked for');
  assert.deepEqual(errors, []);
});

test('the links on view are checked, problems get a badge and the board shows only them', async () => {
  const seen = [];
  const b = board(['https://gone.example/a', 'https://fine.example', 'http://moved.example', 'https://secret.example', 'https://dead.example']);
  b.tiles.t3.noPeek = true; // private: never sent
  b.groups[0].tileIds.push('n1'); b.tiles.n1 = { id:'n1', kind:'note', url:'', title:'A note', note:'', peek:'na', added:1 };
  const answers = { 'https://gone.example/a':{ status:404 }, 'https://fine.example':{ status:200 },
    'http://moved.example':{ status:200, finalUrl:'https://moved.example' }, 'https://dead.example':{ error:'DNS' } };
  const { page, errors } = await openApp(browser, { seed:b, app:APP, route:worker(u => answers[u], { seen }) });
  await page.click('#btnFix');
  await finished(page);
  assert.deepEqual(seen, [['https://gone.example/a', 'https://fine.example', 'http://moved.example', 'https://dead.example']]);
  const s = await saved(page), by = u => tiles(s).find(t => t.url === u);
  assert.equal(by('https://gone.example/a').check.code, 404);
  assert.equal(by('https://gone.example/a').check.via, 'checker');
  assert.equal(by('https://fine.example').check.code, 200);
  assert.deepEqual(by('http://moved.example').check.finalUrl, 'https://moved.example');
  assert.equal(by('https://dead.example').check.code, 'DNS');
  assert.equal(by('https://secret.example').check, undefined);
  assert.match(await toastText(page), /Checked 4 links: 2 need fixing/);
  // the board now shows only the two problems, and the chip turns that off again
  assert.equal(await page.textContent('#btnNeeds'), '⚠ Needs fixing (2)');
  assert.deepEqual(await page.locator('.tile').evaluateAll(els => els.map(e => e.querySelector('.ec').textContent).sort()), ['404', 'DNS']);
  await page.click('#btnNeeds');
  assert.equal(await page.locator('.tile').count(), 6);
  assert.equal(await page.locator('.tile .ec').count(), 2);
  // the preview says it came from the checker
  await page.locator('.tile', { hasText:'Page 0' }).click();
  assert.match(await page.textContent('#pvCheck'), /404 · Not found.*via the link checker/);
  assert.deepEqual(errors, []);
});

test('big boards go in batches of 10, two at a time, and links the Worker had no room for are sent again', async () => {
  const seen = [], open = { now:0, most:0 }, links = Array.from({ length:35 }, (_, i) => `https://s${i}.example`);
  const once = new Set();
  // the Worker puts off the last link of every batch the first time it sees it
  const route = r => {
    const u = r.request().url();
    if (u === CHECKER + '/check'){
      const { urls } = JSON.parse(r.request().postData());
      const last = urls[urls.length - 1];
      return worker(url => url === last && !once.has(url) && once.add(url) ? { later:true } : { status:200 }, { seen, open, slow:60 })(r);
    }
    return r.fulfill({ contentType:'image/png', body:Buffer.alloc(0) });
  };
  const { page, errors } = await openApp(browser, { seed:board(links), app:APP, route });
  await page.click('#btnFix');
  await page.waitForFunction(() => /Checking \d+ of 35/.test(document.querySelector('#btnFix').textContent));
  await finished(page);
  assert.ok(seen.every(batch => batch.length <= 10), JSON.stringify(seen.map(b => b.length)));
  assert.equal(open.most, 2, 'two batches at a time');
  assert.deepEqual([...new Set(seen.flat())].sort(), [...links].sort());
  const s = await saved(page);
  assert.ok(tiles(s).every(t => t.check && t.check.code === 200), 'every link ends up checked');
  assert.match(await toastText(page), /Checked 35 links: no problems found/);
  assert.equal(await page.locator('#btnNeeds').isHidden(), true);
  assert.deepEqual(errors, []);
});

test('a link that is put off three times is left unchecked', async () => {
  const seen = [];
  const { page, errors } = await openApp(browser, { seed:board(['https://a.example', 'https://b.example']), app:APP,
    route:worker(u => u === 'https://b.example' ? { later:true } : { status:404 }, { seen }) });
  await page.click('#btnFix');
  await finished(page);
  assert.equal(seen.flat().filter(u => u === 'https://b.example').length, 3);
  const s = await saved(page);
  assert.equal(tiles(s).find(t => t.url === 'https://b.example').check, undefined);
  assert.match(await toastText(page), /Checked 1 link: 1 needs fixing/);
  assert.deepEqual(errors, []);
});

test('answers that say nothing about the link are not kept', async () => {
  const links = ['https://wall.example', 'https://skip.example', 'https://bad.example', 'https://junk.example', 'https://evil.example'];
  const answers = { 'https://wall.example':{ status:403, bot:true }, 'https://skip.example':{ error:'SKIPPED' }, 'https://bad.example':{ error:'BAD-URL' },
    'https://junk.example':{ error:'<img src=x onerror=alert(1)>' }, 'https://evil.example':{ status:200, finalUrl:'javascript:alert(1)' } };
  const b = board(links); b.tiles.t0.check = { code:404, at:AT, via:'microlink' };
  const { page, errors } = await openApp(browser, { seed:b, app:APP, route:worker(u => answers[u]) });
  await page.click('#btnFix');
  await finished(page);
  const s = await saved(page), by = u => tiles(s).find(t => t.url === u);
  assert.deepEqual(by('https://wall.example').check, { code:404, at:AT, via:'microlink' }, 'a bot wall leaves the old check alone');
  for (const u of links.slice(1, 4)) assert.equal(by(u).check, undefined, u);
  assert.deepEqual(by('https://evil.example').check.code, 200);
  assert.equal(by('https://evil.example').check.finalUrl, undefined);
  assert.deepEqual(errors, []);
});

test('when the checker is down nothing changes and it says so', async () => {
  const b = board(['https://a.example']); b.tiles.t0.check = { code:503, at:AT, via:'microlink' };
  const { page, errors } = await openApp(browser, { seed:b, app:APP, route:worker(() => ({ status:200 }), { status:502 }) });
  await page.click('#btnFix');
  await finished(page);
  assert.match(await toastText(page), /couldn't be reached\. Try again later/);
  const s = await saved(page);
  assert.deepEqual(s.tiles.t0.check, { code:503, at:AT, via:'microlink' });
  assert.deepEqual(errors, []);
});

test('only the links on view are checked: search and favourites narrow it', async () => {
  const seen = [];
  const b = board(['https://one.example', 'https://two.example', 'https://three.example']); b.tiles.t2.fav = true;
  const { page, errors } = await openApp(browser, { seed:b, app:APP, route:worker(() => ({ status:200 }), { seen }) });
  await page.fill('#search', 'two');
  await page.click('#btnFix'); await finished(page);
  await page.fill('#search', '');
  await page.click('#btnFav');
  await page.click('#btnFix'); await finished(page);
  assert.deepEqual(seen, [['https://two.example'], ['https://three.example']]);
  assert.deepEqual(errors, []);
});
