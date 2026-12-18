// Screenshots (mocked): Microlink first, thum.io after a rate limit, and private links never leave the device.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { launch, openApp, reload, addText, saved, tiles } = require('./helpers');
const { shotPng } = require('./helpers');

let browser; before(async () => { browser = await launch(); }); after(() => browser.close());
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

function mock(){
  let microlink = 0;
  const route = r => {
    const u = r.request().url();
    if (u.startsWith('https://api.microlink.io/')){
      microlink++;
      if (microlink <= 1) return r.fulfill({ contentType:'application/json', body:JSON.stringify({ status:'success', data:{ screenshot:{ url:'https://img.microlink.example/1.png' } } }) });
      return r.fulfill({ status:429, body:'{}' });
    }
    return r.fulfill({ contentType:'image/png', body:shotPng(u) }); // screenshots and favicons
  };
  return { route, count:() => microlink };
}

test('a success stores the image; a rate limit stops further Microlink requests', async () => {
  const m = mock();
  const { page, errors } = await openApp(browser, { route:m.route });
  await addText(page, ['https://a.example', 'https://b.example', 'https://c.example', 'https://d.example', 'https://e.example', 'https://f.example'].join('\n'));
  await page.waitForFunction(() => !/loading/.test(document.querySelector('#stats').textContent));
  const b = await saved(page);
  const via = tiles(b).map(t => t.via);
  assert.equal(via.filter(v => v === 'microlink').length, 1);
  assert.equal(via.filter(v => v === 'thum').length, 5);
  assert.ok(tiles(b).every(t => t.peek === 'ok' && t.shot.startsWith('https://')));
  assert.ok(m.count() <= 3, `Microlink asked ${m.count()} times`); // 1 success + at most the in-flight requests when the 429 arrived
  assert.deepEqual(errors, []);
});

test('a private tile and a private group are never sent anywhere', async () => {
  const m = mock();
  const { page, outside } = await openApp(browser, { route:m.route });
  // a private group first, then add links into it
  page.answer = 'Secret';
  await page.click('#btnNewGroup');
  await page.locator('.group', { hasText:'Secret' }).locator('button[title^="Make this group private"]').click();
  await page.click('#btnImport'); await page.fill('#taImport', 'https://secret-group.example/x'); await page.selectOption('#selGroup', { label:'Secret' }); await page.click('#btnDoImport');
  // a single private tile: import it into Ungrouped (the group picker still says Secret), let its preview load, then switch it off
  await page.click('#btnImport'); await page.fill('#taImport', 'https://public.example'); await page.selectOption('#selGroup', 'ungrouped'); await page.click('#btnDoImport');
  // wait for its preview to be fetched and saved
  await page.waitForFunction(() => Object.values(JSON.parse(localStorage.getItem('mosaicPeek.v1') || '{"tiles":{}}').tiles)
    .some(t => t.url === 'https://public.example' && t.peek === 'ok'), null, { timeout:5000 });
  const b = await saved(page);
  const pub = tiles(b).find(t => t.url === 'https://public.example');
  await page.locator(`.tile[data-id="${pub.id}"]`).click();
  await page.click('#pvPriv');
  await page.keyboard.press('Escape');
  await page.waitForFunction(id => JSON.parse(localStorage.getItem('mosaicPeek.v1')).tiles[id].noPeek === true, pub.id, { timeout:5000 });
  const n = outside.length;
  await reload(page);
  // proving nothing is requested: wait until the network has been quiet for 500 ms, so a wrongly queued preview would show up in `outside`
  await page.waitForLoadState('networkidle');
  assert.ok(!outside.some(u => u.includes('secret-group')), outside.filter(u => u.includes('secret')).join('\n'));
  assert.ok(!outside.slice(n).some(u => u.includes('public.example')), 'after it was made private, the public tile is not requested again');
  assert.equal(await page.locator('.tile', { hasText:'secret-group.example' }).locator('.st').textContent(), '🔒 private: no preview');
});

// Issue #10: a site that answers with a bot check gets a title-and-icon card, not a screenshot of the wall.
// Microlink's JSON carries the page's own status code, headers and (with meta) title; these mirror that shape.
test('a bot-check page shows a title card instead of its screenshot, and is not sent to thum.io', async () => {
  const shot = n => ({ screenshot:{ url:`https://img.microlink.example/${n}.png` } });
  const answers = {
    'https://cf.example/': { status:'success', statusCode:403, headers:{ server:'cloudflare', 'cf-mitigated':'challenge' }, data:{ title:'Just a moment...', ...shot('cf') } },
    'https://wall.example/': { status:'success', statusCode:200, headers:{}, data:{ title:'Checking your browser before accessing wall.example', ...shot('wall') } },
    'https://fine.example/': { status:'success', statusCode:200, headers:{ server:'cloudflare' }, data:{ title:'Fine Example', ...shot('fine') } },
  };
  const route = r => {
    const u = r.request().url();
    if (u.startsWith('https://api.microlink.io/')){
      const target = new URL(u).searchParams.get('url');
      const a = answers[new URL(target).href]; // the app may drop the trailing slash; URL() puts it back
      return r.fulfill({ contentType:'application/json', body:JSON.stringify(a || { status:'fail' }) });
    }
    return r.fulfill({ contentType:'image/png', body:shotPng(u) });
  };
  const { page, outside, errors } = await openApp(browser, { route });
  await addText(page, Object.keys(answers).join('\n'));
  await page.waitForFunction(() => !/loading/.test(document.querySelector('#stats').textContent));
  const b = await saved(page);
  const by = host => tiles(b).find(t => t.url.includes(host));
  for (const h of ['cf.example', 'wall.example']){
    assert.equal(by(h).peek, 'blocked', h);
    assert.equal(by(h).shot, '', h);
  }
  assert.equal(by('fine.example').peek, 'ok');
  assert.equal(by('fine.example').shot, 'https://img.microlink.example/fine.png');
  // the wall's 403 is the wall's, not the site's: no link status is kept and no error badge is shown (issue #11)
  assert.equal(by('cf.example').check, undefined);
  assert.equal(by('fine.example').check.code, 200);
  assert.equal(await page.locator('.tile .ec').count(), 0);
  assert.ok(!outside.some(u => u.startsWith('https://image.thum.io/')), 'no thum.io fallback for a bot check');
  assert.ok(!outside.some(u => /img\.microlink\.example\/(cf|wall)/.test(u)), 'the wall screenshot is never loaded');

  // the card survives a reload: icon, title and a note, no screenshot
  await reload(page);
  const card = page.locator(`.tile[data-id="${by('cf.example').id}"] .peek`);
  await card.locator('.ph.blocked').waitFor();
  assert.equal(await card.locator('img.shot').count(), 0);
  assert.equal(await card.locator('.ph img').count(), 1);
  assert.equal(await card.locator('.dom').textContent(), 'cf.example');
  assert.match(await card.locator('.st').textContent(), /bot check/);
  assert.deepEqual(errors, []);
});
