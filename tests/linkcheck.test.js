// "Fix these for me?" stage 1: the page status Microlink reports is kept on the tile, a broken link shows its code,
// and the preview explains the code and offers fixes (edit the link, archived copy, describe it).
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { launch, openApp, addText, saved, restore, tiles } = require('./helpers');
const { shotPng } = require('./helpers');

let browser; before(async () => { browser = await launch(); }); after(() => browser.close());
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

// Microlink answers "success" for every page it reaches; statusCode is the page's own HTTP status.
const route = codes => r => {
  const u = r.request().url();
  if (u.startsWith('https://api.microlink.io/')){
    const target = decodeURIComponent(new URL(u).searchParams.get('url'));
    const body = { status:'success', data:{ url:target, screenshot:{ url:'https://img.microlink.example/' + encodeURIComponent(target) + '.png' } } };
    if (codes[target] !== undefined) body.statusCode = codes[target];
    return r.fulfill({ contentType:'application/json', body:JSON.stringify(body) });
  }
  return r.fulfill({ contentType:'image/png', body:shotPng(u) });
};
const AT = Date.UTC(2026, 11, 18, 12);
function seedBoard(check, url = 'https://gone.example/page'){
  return { groups:[{ id:'ungrouped', name:'Ungrouped', tileIds:['a1'] }],
    tiles:{ a1:{ id:'a1', kind:'link', url, title:'Gone page', note:'', peek:'ok', shot:'https://img.example/1.png', via:'microlink', added:1, check } } };
}
const stub = page => page.evaluate(() => { window.opened = []; window.open = (u, ...rest) => { window.opened.push([u, ...rest]); return {}; }; });

test('the page status from a Microlink peek is saved, and only a problem shows a badge', async () => {
  const { page, errors } = await openApp(browser, { route:route({ 'https://gone.example/a':404, 'https://fine.example':200 }) });
  await addText(page, 'https://gone.example/a\nhttps://fine.example\nhttps://nostatus.example');
  await page.waitForFunction(() => !/loading/.test(document.querySelector('#stats').textContent));
  const b = await saved(page), by = u => tiles(b).find(t => t.url === u);
  assert.equal(by('https://gone.example/a').check.code, 404);
  assert.equal(by('https://gone.example/a').check.via, 'microlink');
  assert.ok(Number.isFinite(by('https://gone.example/a').check.at));
  assert.equal(by('https://fine.example').check.code, 200);
  assert.equal(by('https://nostatus.example').check, undefined, 'no statusCode in the answer: nothing is claimed');
  assert.equal(await page.locator('.tile .ec').count(), 1);
  const badge = page.locator('.tile', { hasText:'gone.example' }).locator('.ec');
  assert.equal(await badge.textContent(), '404');
  assert.match(await badge.getAttribute('title'), /Not found/);
  assert.deepEqual(errors, []);
});

test('the preview explains the code and offers the fixes', async () => {
  const { page, errors } = await openApp(browser, { seed:seedBoard({ code:404, at:AT, via:'microlink' }), route:route({}) });
  await stub(page);
  await page.locator('.tile[data-id="a1"]').click();
  const box = page.locator('#pvCheck');
  await box.waitFor();
  assert.match(await box.textContent(), /404 · Not found/);
  assert.match(await box.textContent(), /Check the URL for typos or search the site/);
  // archived copy
  await box.locator('button', { hasText:'Archived copy' }).click();
  assert.deepEqual(await page.evaluate(() => window.opened), [['https://web.archive.org/web/2*/https://gone.example/page', '_blank', 'noopener']]);
  // edit the link: focuses the link box; a new link drops the old check
  await box.locator('button', { hasText:'Edit the link' }).click();
  assert.equal(await page.evaluate(() => document.activeElement.id), 'pvUrl');
  await page.fill('#pvUrl', 'https://moved.example/page'); await page.press('#pvUrl', 'Enter'); await page.locator('#pvTitle').click();
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('mosaicPeek.v1')).tiles.a1.url === 'https://moved.example/page');
  const b = await saved(page);
  assert.equal(b.tiles.a1.check, undefined);
  assert.ok(await box.isHidden());
  assert.deepEqual(errors, []);
});

test('describing a broken link writes it into the note', async () => {
  const { page, errors } = await openApp(browser, { seed:seedBoard({ code:404, at:AT, via:'microlink' }), route:route({}) });
  await page.locator('.tile[data-id="a1"]').click();
  await page.fill('#pvDesc', 'Old recipe blog, find the new site');
  const before = await page.evaluate(() => localStorage.getItem('mosaicPeek.v1'));
  await page.click('#pvDescSave');
  const b = await saved(page, undefined, before);
  assert.match(b.tiles.a1.note, /^Link returned 404 \(Not found\) on .*2026: Old recipe blog, find the new site$/);
  assert.equal(await page.inputValue('#pvNote'), b.tiles.a1.note);
  assert.equal(await page.inputValue('#pvDesc'), '');
  assert.deepEqual(errors, []);
});

test('a code missing from the list asks for a description; hiding the warning removes the badge', async () => {
  const { page, errors } = await openApp(browser, { seed:seedBoard({ code:418, at:AT, via:'microlink' }), route:route({}) });
  assert.equal(await page.locator('.tile .ec').textContent(), '418');
  await page.locator('.tile[data-id="a1"]').click();
  assert.match(await page.locator('#pvCheck').textContent(), /418 isn't in the error list yet/);
  const before = await page.evaluate(() => localStorage.getItem('mosaicPeek.v1'));
  await page.locator('#pvCheck button', { hasText:'Hide this warning' }).click();
  const b = await saved(page, undefined, before);
  assert.equal(b.tiles.a1.check.hidden, true);
  assert.ok(await page.locator('#pvCheck').isHidden());
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.tile .ec').count(), 0);
  assert.deepEqual(errors, []);
});

test('a restored board keeps a valid check and drops a bad one', async () => {
  const { page, errors } = await openApp(browser, { route:route({}) });
  const board = seedBoard({ code:503, at:AT, via:'microlink', finalUrl:'https://gone.example/new' });
  board.groups[0].tileIds.push('a2', 'a3');
  board.tiles.a2 = { ...board.tiles.a1, id:'a2', url:'https://b.example', check:{ code:'<img src=x onerror=alert(1)>', at:AT, via:'microlink' } };
  board.tiles.a3 = { ...board.tiles.a1, id:'a3', url:'https://c.example', check:{ code:404, at:AT, via:'microlink', finalUrl:'javascript:alert(1)' } };
  const b = await restore(page, board);
  const by = u => tiles(b).find(t => t.url === u);
  assert.deepEqual(by('https://gone.example/page').check, { code:503, at:AT, via:'microlink', finalUrl:'https://gone.example/new' });
  assert.equal(by('https://b.example').check, undefined);
  assert.deepEqual(by('https://c.example').check, { code:404, at:AT, via:'microlink' });
  assert.equal(await page.locator('.tile .ec').count(), 2);
  assert.deepEqual(errors, []);
});
