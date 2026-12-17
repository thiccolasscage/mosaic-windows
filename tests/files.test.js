// File tiles: upload, folders become groups, the list-file choice, rendering, viewers and every removal path.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), path = require('path');
const { launch, openApp, reload, saved, stored, menu, tiles, KEY } = require('./helpers');
const { png, PDF, xlsx, folder, settle, upload, drop, storeEntries, storeCount } = require('./fixtures');

let browser; before(async () => { browser = await launch(); }); after(() => browser.close());
const files = b => tiles(b).filter(t => t.kind === 'file');
const groupNames = b => b.groups.map(g => g.name);
const inGroup = (b, name) => b.groups.find(g => g.name === name).tileIds.map(id => b.tiles[id].file.name).sort();

test('one image becomes a file tile with a thumbnail, stored on this device only', async () => {
  const { page, errors, outside } = await openApp(browser);
  const b = await upload(page, { name:'Sunset photo.png', mimeType:'image/png', buffer:png(600, 300) });
  const [t] = files(b);
  assert.equal(files(b).length, 1);
  assert.equal(t.title, 'Sunset photo');
  assert.equal(t.url, ''); assert.equal(t.peek, 'na');
  assert.equal(t.file.name, 'Sunset photo.png'); assert.equal(t.file.type, 'image/png');
  assert.equal(t.file.hasThumb, true); assert.equal(t.file.w, 600); assert.equal(t.file.h, 300);
  assert.equal(await storeCount(page, 1), 1);
  await page.waitForSelector('.tile .fcard img.fthumb[src^="blob:"]');
  assert.match(await page.textContent('#stats'), /1 file · /);
  await page.click('#viewSeg [data-view="tree"]');
  assert.match(await page.textContent('.trow'), /Sunset photo.*\d+(\.\d)? (B|KB)/);
  await page.click('#viewSeg [data-view="wall"]');
  await page.waitForSelector('.wtile .fcard');
  assert.deepEqual(outside, [], 'nothing was sent anywhere');
  assert.deepEqual(errors, []);
});

test('several files at once, each with the right tile', async () => {
  const { page, errors } = await openApp(browser);
  const b = await upload(page, [
    { name:'a.png', mimeType:'image/png', buffer:png() },
    { name:'report.pdf', mimeType:'application/pdf', buffer:PDF },
    { name:'notes.txt', mimeType:'text/plain', buffer:Buffer.from('hello') },
    { name:'archive.zip', mimeType:'application/zip', buffer:Buffer.from('PK') },
  ]);
  assert.equal(files(b).length, 4);
  assert.match(await page.textContent('#toast'), /Added 4 files/);
  assert.equal(await page.locator('.tile .fcard').count(), 4);
  assert.deepEqual(errors, []);
});

test('a folder becomes groups, junk is skipped, and Undo last import removes it all', async () => {
  const { page, errors } = await openApp(browser);
  const dir = folder({ 'Shots/a.png':png(), 'Shots/Sub/b.png':png(), 'Shots/Sub/Deeper/c.txt':'c', 'Shots/.DS_Store':'x', 'Shots/Thumbs.db':'x', 'Shots/__MACOSX/d.png':png() });
  const b = await upload(page, path.join(dir, 'Shots'), '#dirUp');
  assert.deepEqual(groupNames(b), ['Ungrouped', 'Shots', 'Shots / Sub', 'Shots / Sub / Deeper']);
  assert.deepEqual(inGroup(b, 'Shots'), ['a.png']);
  assert.deepEqual(inGroup(b, 'Shots / Sub'), ['b.png']);
  assert.equal(files(b).length, 3);
  assert.equal(await storeCount(page, 3), 3);
  const full = await stored(page, KEY);
  await menu(page, 'btnUndoImport');
  const after = await saved(page, KEY, full);
  assert.equal(files(after).length, 0);
  assert.deepEqual(groupNames(after), ['Ungrouped']);
  assert.equal(await storeCount(page, 0), 0, 'stored files were freed');
  assert.deepEqual(errors, []);
});

test('uploading the same files again skips them as duplicates', async () => {
  const { page } = await openApp(browser);
  const dir = folder({ 'a.png':png(), 'b.txt':'b' });
  const list = [path.join(dir, 'a.png'), path.join(dir, 'b.txt')];
  await upload(page, list);
  await page.setInputFiles('#fileUp', list);
  await page.waitForFunction(() => /2 duplicate/.test(document.querySelector('#toast').textContent));
  const b = await settle(page);
  assert.equal(files(b).length, 2);
  assert.equal(await storeCount(page, 2), 2);
});

test('storage full: what fits is kept and the toast says so', async () => {
  const { page } = await openApp(browser);
  await page.evaluate(() => {
    const real = IDBObjectStore.prototype.put; let n = 0;
    IDBObjectStore.prototype.put = function(...a){ if (++n >= 2) throw new DOMException('The quota has been exceeded.', 'QuotaExceededError'); return real.apply(this, a); };
  });
  const b = await upload(page, [1, 2, 3].map(i => ({ name:`p${i}.png`, mimeType:'image/png', buffer:png(i + 1, 2) })));
  assert.equal(files(b).length, 1);
  assert.match(await page.textContent('#toast'), /Storage is full.*added 1.*2 not added.*Export/i);
});

test('dropping a list file asks: import the links inside, or keep it as a file', async () => {
  const { page, errors } = await openApp(browser);
  const csv = { name:'links.csv', type:'text/csv', data:'url,title\nhttps://github.com,Git\nhttps://codepen.io,Pen' };
  let before = await stored(page, KEY);
  await drop(page, [csv, { name:'pic.png', type:'image/png', data:png() }]);
  await page.waitForSelector('#dlgDrop[open]');
  assert.match(await page.textContent('#dlgDrop'), /links\.csv/);
  await page.click('#dropLinks');
  let b = await settle(page, before);
  for (const end = Date.now() + 3000; tiles(b).length < 3 && Date.now() < end;) b = await settle(page);
  assert.deepEqual(tiles(b).filter(t => t.kind === 'link').map(t => t.url).sort(), ['https://codepen.io', 'https://github.com']);
  assert.deepEqual(files(b).map(t => t.file.name), ['pic.png'], 'the image never asks');
  before = await stored(page, KEY);
  await drop(page, [{ ...csv, name:'kept.csv' }]);
  await page.waitForSelector('#dlgDrop[open]');
  await page.click('#dropKeep');
  b = await settle(page, before);
  assert.deepEqual(files(b).map(t => t.file.name).sort(), ['kept.csv', 'pic.png']);
  assert.deepEqual(errors, []);
});

test('a video tile shows a play badge and plays in the preview', async () => {
  const { page, errors } = await openApp(browser);
  const webm = await page.evaluate(async () => { // a one-second clip recorded in the browser
    const c = document.createElement('canvas'); c.width = 64; c.height = 48; const g = c.getContext('2d');
    const rec = new MediaRecorder(c.captureStream(20), { mimeType:'video/webm' }); const parts = [];
    rec.ondataavailable = e => parts.push(e.data); rec.start();
    for (let i = 0; i < 20; i++){ g.fillStyle = `hsl(${i * 18} 80% 50%)`; g.fillRect(0, 0, 64, 48); await new Promise(r => setTimeout(r, 50)); }
    rec.stop(); await new Promise(r => rec.onstop = r);
    const buf = new Uint8Array(await new Blob(parts).arrayBuffer()); let s = ''; for (const x of buf) s += String.fromCharCode(x); return btoa(s);
  });
  await upload(page, { name:'clip.webm', mimeType:'video/webm', buffer:Buffer.from(webm, 'base64') });
  await page.waitForSelector('.tile .fcard .play');
  await page.click('.tile');
  await page.waitForSelector('#pvBig video[src^="blob:"][controls]');
  assert.deepEqual(errors, []);
});

async function photoBoard(page){
  return upload(page, [
    { name:'one.png', mimeType:'image/png', buffer:png(40, 30, [255, 0, 0]) },
    { name:'doc.pdf', mimeType:'application/pdf', buffer:PDF },
    { name:'two.png', mimeType:'image/png', buffer:png(40, 30, [0, 255, 0]) },
    { name:'three.png', mimeType:'image/png', buffer:png(40, 30, [0, 0, 255]) },
  ]);
}

test('photo viewer: steps through photos only, swipes, zooms and pans', async () => {
  const { page, errors } = await openApp(browser);
  await photoBoard(page);
  await page.locator('.tile', { hasText:'one' }).click();
  await page.waitForSelector('#pvBig img.photo[src^="blob:"]');
  assert.equal(await page.textContent('#pvPos'), '1 / 3');
  assert.ok(await page.isVisible('#pvList.strip'));
  assert.equal(await page.locator('#pvList .fcard').count(), 3);
  const title = () => page.inputValue('#pvTitle');
  await page.keyboard.press('ArrowRight'); assert.equal(await title(), 'two', 'the PDF is skipped');
  await page.keyboard.press('ArrowRight'); assert.equal(await title(), 'three');
  await page.keyboard.press('ArrowRight'); assert.equal(await title(), 'one');
  // swipe left = next photo
  const box = await page.locator('#pvBig .pzoom').boundingBox();
  const cx = box.x + box.width / 2, cy = box.y + box.height / 2;
  await page.mouse.move(cx + 120, cy); await page.mouse.down(); await page.mouse.move(cx - 60, cy, { steps:6 }); await page.mouse.up();
  assert.equal(await title(), 'two');
  // zoom with the wheel, pan by dragging, double-click to fit
  const scale = () => page.$eval('#pvBig img.photo', i => i.style.transform);
  await page.mouse.move(cx, cy); await page.mouse.wheel(0, -400);
  assert.match(await scale(), /scale\((?!1\))[\d.]+\)/);
  const t1 = await scale();
  await page.mouse.down(); await page.mouse.move(cx + 80, cy + 40, { steps:5 }); await page.mouse.up();
  assert.notEqual(await scale(), t1, 'dragging pans the zoomed photo');
  assert.equal(await title(), 'two', 'a pan is not a swipe');
  await page.mouse.dblclick(cx, cy);
  assert.equal(await scale(), '');
  assert.equal(await page.isVisible('#pvPriv'), false);
  assert.equal(await page.isVisible('#pvUrl'), false);
  assert.match(await page.textContent('#pvOpen'), /Download/);
  assert.deepEqual(errors, []);
});

test('PDF, table, text and other files each get their viewer', async () => {
  const { page, errors } = await openApp(browser);
  await upload(page, [
    { name:'doc.pdf', mimeType:'application/pdf', buffer:PDF },
    { name:'sheet.csv', mimeType:'text/csv', buffer:Buffer.from('name,qty\nbolts,4\nnuts,9') },
    { name:'book.xlsx', mimeType:'application/octet-stream', buffer:xlsx([['Item', 'Cost'], ['Rail', '12']]) },
    { name:'page.html', mimeType:'text/html', buffer:Buffer.from('<h1>Hi</h1><img src=x onerror="window.__pwned=1"><script>window.__pwned=2</script>') },
    { name:'data.json', mimeType:'application/json', buffer:Buffer.from('{"a":[1,2]}') },
    { name:'song.mp3', mimeType:'audio/mpeg', buffer:Buffer.from('ID3fake') },
  ]);
  const open = async name => { await page.locator('.tile', { hasText:name }).click(); };
  await open('doc');
  await page.waitForSelector('#pvBig iframe.pdf[src^="blob:"]');
  assert.ok(await page.isVisible('#pvPdfTab'));
  await page.keyboard.press('Escape');
  await open('sheet');
  await page.waitForSelector('#pvBig table.ftable');
  assert.deepEqual(await page.$$eval('#pvBig th', a => a.map(x => x.textContent)), ['name', 'qty']);
  assert.equal(await page.locator('#pvBig tbody tr').count(), 2);
  await page.keyboard.press('Escape');
  await open('book');
  await page.waitForSelector('#pvBig table.ftable');
  assert.deepEqual(await page.$$eval('#pvBig td', a => a.map(x => x.textContent)), ['Rail', '12']);
  await page.keyboard.press('Escape');
  await open('page');
  await page.waitForSelector('#pvBig pre.ftext');
  assert.match(await page.textContent('#pvBig pre.ftext'), /<script>window.__pwned=2<\/script>/);
  assert.equal(await page.locator('#pvBig iframe, #pvBig h1').count(), 0, 'HTML is shown as text, never as a page');
  await page.keyboard.press('Escape');
  await open('data');
  await page.waitForSelector('#pvBig pre.ftext');
  assert.match(await page.textContent('#pvBig pre.ftext'), /"a": \[\n/);
  await page.keyboard.press('Escape');
  await open('song');
  await page.waitForSelector('#pvBig .fother');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#pvOpen')]);
  assert.equal(dl.suggestedFilename(), 'song.mp3');
  assert.equal(fs.readFileSync(await dl.path(), 'utf8'), 'ID3fake');
  await page.click('#pvHand');
  const text = await page.evaluate(() => navigator.clipboard.readText().catch(() => ''));
  if (text) assert.match(text, /- File: song\.mp3 \(audio\/mpeg, 7 B\)/);
  assert.equal(await page.evaluate(() => window.__pwned), undefined);
  assert.deepEqual(errors, []);
});

test('removing a file tile waits for Undo before freeing the file', async () => {
  const { page, errors } = await openApp(browser);
  await page.evaluate(() => { window.__mpUndoMs = 400; });
  await upload(page, [{ name:'keep.png', mimeType:'image/png', buffer:png() }, { name:'gone.png', mimeType:'image/png', buffer:png(5, 5) }]);
  // ✕ then Undo: the tile and its file come back
  await page.locator('.tile', { hasText:'keep' }).hover();
  await page.locator('.tile', { hasText:'keep' }).locator('.acts button', { hasText:'✕' }).click();
  await page.click('#toast button');
  await page.waitForTimeout(600);
  assert.equal(await page.locator('.tile').count(), 2);
  assert.equal(await storeCount(page, 2), 2);
  await page.locator('.tile', { hasText:'keep' }).click();
  await page.waitForSelector('#pvBig img.photo[src^="blob:"]');
  // preview Remove, then let the undo time pass: the file is freed
  await page.keyboard.press('Escape');
  await page.locator('.tile', { hasText:'gone' }).click();
  await page.click('#pvDel');
  assert.equal(await storeCount(page, 1), 1);
  // a reload keeps the files of tiles that still exist
  await reload(page);
  await page.waitForSelector('.tile .fcard img.fthumb[src^="blob:"]');
  assert.equal(await storeCount(page, 1), 1);
  assert.deepEqual(errors, []);
});

test('Clear board, Delete board and Restore free the stored files', async () => {
  const { page, errors } = await openApp(browser);
  await upload(page, { name:'a.png', mimeType:'image/png', buffer:png() });
  await menu(page, 'btnClear');
  assert.equal(await storeCount(page, 0), 0, 'Clear board');
  await upload(page, { name:'b.png', mimeType:'image/png', buffer:png() });
  // a second board with a file, then delete it
  page.answer = 'Second';
  await page.selectOption('#selBoard', '+new');
  await upload(page, { name:'c.png', mimeType:'image/png', buffer:png() });
  assert.equal(await storeCount(page, 2), 2);
  await page.selectOption('#selBoard', '+delete');
  assert.equal(await storeCount(page, 1), 1, 'Delete board');
  // restoring a board over this one frees the files it replaces
  await page.setInputFiles('#fileJson', { name:'board.json', mimeType:'application/json', buffer:Buffer.from(JSON.stringify({ groups:[{ id:'ungrouped', name:'Ungrouped', tileIds:['x1'] }], tiles:{ x1:{ id:'x1', url:'https://github.com' } } })) });
  assert.equal(await storeCount(page, 0), 0, 'Restore');
  assert.deepEqual(errors, []);
});

test('stored files nobody uses are swept on load, but only when old', async () => {
  const { page } = await openApp(browser);
  await upload(page, { name:'a.png', mimeType:'image/png', buffer:png() });
  await page.evaluate(async () => {
    const db = await new Promise(r => { const q = indexedDB.open('mosaicPeek.files'); q.onsuccess = () => r(q.result); });
    await new Promise(r => { const t = db.transaction('files', 'readwrite'), s = t.objectStore('files');
      s.put({ boardId:'main', blob:new Blob(['old']), thumb:null, at:Date.now() - 11 * 60000 }, 'orphanOld');
      s.put({ boardId:'main', blob:new Blob(['new']), thumb:null, at:Date.now() }, 'orphanNew');
      s.put({ boardId:'other', blob:new Blob(['x']), thumb:null, at:0 }, 'otherBoard');
      t.oncomplete = r; });
    db.close();
  });
  await reload(page);
  for (const end = Date.now() + 3000; Date.now() < end && (await storeEntries(page)).some(e => e.id === 'orphanOld');) await page.waitForTimeout(25);
  const ids = (await storeEntries(page)).map(e => e.id).sort();
  assert.equal(ids.length, 3);
  assert.ok(!ids.includes('orphanOld')); assert.ok(ids.includes('orphanNew')); assert.ok(ids.includes('otherBoard'));
});

test('a file whose bytes are gone shows as missing, never as a link', async () => {
  const { page, errors, outside } = await openApp(browser, { seed:{ version:2, groups:[{ id:'ungrouped', name:'Ungrouped', tileIds:['f1'] }],
    tiles:{ f1:{ id:'f1', kind:'file', title:'Lost', url:'https://evil.example', file:{ id:'nope123', name:'lost.png', type:'text/html', size:10 } } } } });
  await page.waitForSelector('.tile .fcard.missing');
  assert.match(await page.textContent('.tile'), /File missing on this device/);
  await page.click('.tile');
  await page.waitForSelector('#pvBig .fmissing');
  assert.deepEqual(outside, []);
  assert.deepEqual(errors, []);
});

test('storage nearly full shows a lasting warning', async () => {
  const { page } = await openApp(browser);
  await page.evaluate(() => { navigator.storage.estimate = async () => ({ usage:90, quota:100 }); });
  await upload(page, { name:'a.png', mimeType:'image/png', buffer:png() });
  await page.waitForSelector('#warn .w-space');
  assert.match(await page.textContent('#warn'), /90% full/);
});

// Slows thumbnails down so a test can act while an upload is still running.
const slowThumbs = page => page.evaluate(() => { const real = HTMLCanvasElement.prototype.toBlob; HTMLCanvasElement.prototype.toBlob = function(...a){ setTimeout(() => real.apply(this, a), 300); }; });

test('during an upload, switching boards waits and every tile is saved as it lands', async () => {
  const { page } = await openApp(browser);
  await slowThumbs(page);
  await page.setInputFiles('#fileUp', [1, 2, 3, 4].map(i => ({ name:`s${i}.png`, mimeType:'image/png', buffer:png(i + 2, 3) })));
  await page.waitForFunction(k => /"kind":"file"/.test(localStorage.getItem(k) || ''), KEY); // first tile saved, upload still running
  assert.ok(await page.evaluate(() => document.body.classList.contains('uploading')));
  page.answer = 'Other';
  await page.selectOption('#selBoard', '+new');
  assert.match(await page.textContent('#toast'), /Wait for the files/);
  const b = await settle(page);
  assert.equal(files(b).length, 4);
  assert.equal(await page.inputValue('#selBoard'), 'main');
  assert.equal(await storeCount(page, 4), 4);
});

test('a second upload or a restore started mid-upload waits its turn, and duplicates are still caught', async () => {
  const { page } = await openApp(browser);
  await slowThumbs(page);
  const list = [1, 2, 3].map(i => ({ name:`d${i}.png`, mimeType:'image/png', buffer:png(i + 2, 3) }));
  const dir = folder({ 'a.png':png(), 'b.png':png(6, 6) });
  await page.setInputFiles('#fileUp', [path.join(dir, 'a.png'), path.join(dir, 'b.png')]);
  await page.setInputFiles('#fileUp', [path.join(dir, 'a.png'), path.join(dir, 'b.png')]);
  await page.setInputFiles('#dirUp', path.join(dir));
  await page.waitForFunction(() => /duplicate/.test(document.querySelector('#toast').textContent), null, { timeout:15000 });
  let b = await settle(page);
  assert.equal(files(b).length, 2, 'the same files sent three times are added once');
  assert.equal(await storeCount(page, 2), 2);
  // a restore of a board, then an upload while it runs: the upload lands on the restored board
  const zipped = require('./fixtures').zip([{ name:'board.json', data:JSON.stringify({ groups:[{ id:'ungrouped', name:'Ungrouped', tileIds:['r1'] }], tiles:{ r1:{ id:'r1', kind:'file', title:'R', file:{ id:'rf', name:'r.png' } } } }) }, { name:'files/rf/r.png', data:png(7, 7) }]);
  await page.setInputFiles('#fileJson', { name:'b.zip', mimeType:'application/zip', buffer:zipped });
  await page.setInputFiles('#fileUp', list);
  await page.waitForFunction(() => /Added 3 files/.test(document.querySelector('#toast').textContent), null, { timeout:15000 });
  b = await settle(page);
  assert.deepEqual(files(b).map(t => t.file.name).sort(), ['d1.png', 'd2.png', 'd3.png', 'r.png']);
  assert.equal(await storeCount(page, 4), 4);
});
