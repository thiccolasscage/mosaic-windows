// One-file backup (.zip with board.json + files), old .json restores, crafted zips, and the new link-file types.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs'), path = require('path'), { execFileSync } = require('child_process');
const { launch, openApp, saved, stored, menu, restore, addFile, addText, tiles, KEY } = require('./helpers');
const { png, PDF, zip, xlsx, upload, storeCount } = require('./fixtures');

let browser; before(async () => { browser = await launch(); }); after(() => browser.close());
const files = b => tiles(b).filter(t => t.kind === 'file');
const urls = b => tiles(b).filter(t => t.kind === 'link').map(t => t.url).sort();

async function exportZip(page){
  await page.click('#menu summary');
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#btnExport')]);
  return { name:dl.suggestedFilename(), buf:fs.readFileSync(await dl.path()) };
}
// Clear board saves the empty board after the app's short save delay. Wait for that save, so a restore that follows
// can't mistake it for its own save and read the board too early.
async function clearBoard(page){
  const full = await stored(page, KEY);
  await menu(page, 'btnClear');
  return saved(page, KEY, full);
}
async function restoreFile(page, name, buffer){
  const before = await stored(page, KEY);
  await page.setInputFiles('#fileJson', { name, mimeType:'application/octet-stream', buffer });
  return saved(page, KEY, before);
}
async function downloadTile(page, title){
  await page.locator('.tile', { hasText:title }).click();
  const [dl] = await Promise.all([page.waitForEvent('download'), page.click('#pvOpen')]);
  const buf = fs.readFileSync(await dl.path()); await page.keyboard.press('Escape'); return buf;
}
// Python's zipfile is an independent check that the archive is valid (CI's Ubuntu image has python3).
function pyZipCheck(buf){
  const p = path.join(require('os').tmpdir(), `mp-${Date.now()}.zip`); fs.writeFileSync(p, buf);
  try { return execFileSync('python3', ['-c', 'import sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; print("\\n".join(z.namelist()))', p]).toString().trim().split('\n'); }
  finally { fs.unlinkSync(p); }
}

test('export with files makes one .zip; clear; restore brings back names, notes, groups and bytes', async () => {
  const { page, errors } = await openApp(browser);
  const img = png(30, 20), doc = Buffer.concat([PDF, Buffer.from('extra')]);
  await upload(page, [{ name:'pic.png', mimeType:'image/png', buffer:img }, { name:'doc.pdf', mimeType:'application/pdf', buffer:doc }]);
  const noted = await stored(page, KEY);
  await page.locator('.tile', { hasText:'pic' }).click();
  await page.fill('#pvNote', 'the cover shot'); await page.keyboard.press('Escape');
  await saved(page, KEY, noted);
  const boardBefore = await addText(page, 'https://github.com');
  const { name, buf } = await exportZip(page);
  assert.match(name, /^mosaic-peek-my-board-\d{4}-\d\d-\d\d\.zip$/);
  const names = pyZipCheck(buf);
  assert.ok(names.includes('board.json'));
  assert.equal(names.filter(n => /^files\/[A-Za-z0-9_-]+\/(pic\.png|doc\.pdf)$/.test(n)).length, 2);
  await clearBoard(page);
  assert.equal(await storeCount(page, 0), 0);
  const after = await restoreFile(page, name, buf);
  assert.equal(await storeCount(page, 2), 2);
  const byName = b => Object.fromEntries(tiles(b).map(t => [t.title, { note:t.note, kind:t.kind, url:t.url, name:t.file && t.file.name, size:t.file && t.file.size }]));
  assert.deepEqual(byName(after), byName(boardBefore));
  assert.deepEqual(after.groups.map(g => g.name), boardBefore.groups.map(g => g.name));
  assert.ok(files(after).every(t => !Object.values(boardBefore.tiles).some(o => o.file && o.file.id === t.file.id)), 'restored files get fresh ids');
  assert.deepEqual(await downloadTile(page, 'pic'), img);
  assert.deepEqual(await downloadTile(page, 'doc'), doc);
  assert.deepEqual(errors, []);
});

test('a board without files still exports plain .json, and old .json backups still restore', async () => {
  const { page } = await openApp(browser);
  await page.click('#btnImport'); await page.fill('#taImport', 'https://github.com\n- [ ] todo'); await page.click('#btnDoImport');
  await saved(page);
  const { name, buf } = await exportZip(page);
  assert.match(name, /\.json$/);
  const j = JSON.parse(buf.toString());
  await clearBoard(page);
  const b = await restore(page, j);
  assert.deepEqual(urls(b), ['https://github.com']);
});

test('restoring a .json that names files not on this device shows them as missing', async () => {
  const { page, errors } = await openApp(browser);
  await restore(page, { groups:[{ id:'ungrouped', name:'Ungrouped', tileIds:['t1'] }], tiles:{ t1:{ id:'t1', kind:'file', title:'Away', file:{ id:'abc123', name:'away.png', size:5 } } } });
  await page.waitForSelector('.tile .fcard.missing');
  assert.deepEqual(errors, []);
});

test('deflated zips and zips with the board inside one folder restore', async () => {
  const { page, errors } = await openApp(browser);
  const board = { groups:[{ id:'ungrouped', name:'Ungrouped', tileIds:['t1'] }, { id:'g1', name:'Pics', tileIds:['t2'] }],
    tiles:{ t1:{ id:'t1', kind:'file', title:'Readme', file:{ id:'f1', name:'readme.txt', size:5 } }, t2:{ id:'t2', kind:'file', title:'Dot', file:{ id:'f2', name:'dot.png', size:1 } } } };
  const img = png(8, 8);
  const z = zip([{ name:'backup/board.json', data:JSON.stringify(board), deflate:true }, { name:'backup/files/f1/readme.txt', data:'hello', deflate:true }, { name:'backup/files/f2/dot.png', data:img }]);
  const b = await restoreFile(page, 'old.zip', z);
  assert.equal(files(b).length, 2);
  assert.equal(await storeCount(page, 2), 2);
  assert.deepEqual(await downloadTile(page, 'Readme'), Buffer.from('hello'));
  assert.deepEqual(await downloadTile(page, 'Dot'), img);
  assert.equal(files(b).find(t => t.title === 'Dot').file.size, img.length, 'sizes come from the bytes, not the file');
  assert.deepEqual(errors, []);
});

test('a crafted zip runs no script and opens nothing', async () => {
  const { page, errors, dialogs } = await openApp(browser);
  const board = { groups:[{ id:'x" onmouseover="window.__pwned=1', name:'<img src=x onerror="window.__pwned=2">', tileIds:['a b', 'h1', 'j1'] }],
    tiles:{
      'a b':{ id:'a b', kind:'file', title:'<img src=x onerror="window.__pwned=3">', file:{ id:'../../etc', name:'x.png' } },
      h1:{ id:'h1', kind:'file', title:'Page', file:{ id:'h1f', name:'page.html', type:'image/png', size:1 } },
      j1:{ id:'j1', kind:'file', title:'Name', url:'javascript:window.__pwned=4', file:{ id:'j1f', name:'javascript:window.__pwned=5', type:'text/html' } } } };
  const html = '<script>window.__pwned=6</script><img src=x onerror="window.__pwned=7">';
  const z = zip([{ name:'board.json', data:JSON.stringify(board) }, { name:'files/h1f/page.html', data:html }, { name:'files/j1f/evil.html', data:html }, { name:'files/../../escape.txt', data:'x' }]);
  const b = await restoreFile(page, 'evil.zip', z);
  for (const t of tiles(b)){ assert.match(t.id, /^[A-Za-z0-9_-]{1,40}$/); assert.ok(!/^javascript:/i.test(t.url)); if (t.file) assert.match(t.file.id, /^[A-Za-z0-9_-]{1,40}$/); }
  const page1 = files(b).find(t => t.title === 'Page');
  assert.equal(page1.file.type, 'text/html', 'the type comes from the name, not the board');
  const url = page.url();
  for (const id of Object.keys(b.tiles)){
    await page.locator(`.tile[data-id="${id}"]`).click();
    await page.waitForTimeout(200);
    await page.keyboard.press('Escape');
  }
  await page.locator('.group').first().hover();
  assert.equal(page.url(), url);
  assert.equal(await page.evaluate(() => window.__pwned), undefined);
  assert.deepEqual(dialogs.filter(d => d.type === 'alert'), []);
  assert.deepEqual(errors, []);
});

test('zip64 backups are valid and restore', async () => {
  const { page, errors } = await openApp(browser);
  await page.evaluate(() => { window.__mpZip64 = true; }); // force zip64 records, as a board over 4 GB would get
  const img = png(9, 9);
  await upload(page, { name:'big.png', mimeType:'image/png', buffer:img });
  const { buf } = await exportZip(page);
  assert.ok(pyZipCheck(buf).some(n => n.endsWith('/big.png')));
  await clearBoard(page);
  await restoreFile(page, 'big.zip', buf);
  assert.deepEqual(await downloadTile(page, 'big'), img);
  assert.deepEqual(errors, []);
});

test('Load file reads .xlsx sheets: named columns and hyperlink cells', async () => {
  const { page, errors } = await openApp(browser);
  let b = await addFile(page, 'list.xlsx', xlsx([['Title', 'URL', 'Group'], ['Git', 'https://github.com', 'Dev'], ['Pen', 'codepen.io', 'Art']]), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  assert.deepEqual(urls(b), ['https://codepen.io', 'https://github.com']);
  assert.deepEqual(b.groups.map(g => g.name), ['Ungrouped', 'Dev', 'Art']);
  b = await addFile(page, 'links.xlsx', xlsx([['Shader toy', 'nothing here'], ['MDN', '']], { A1:'https://www.shadertoy.com', A2:'https://developer.mozilla.org/en-US/' }));
  assert.deepEqual(urls(b), ['https://codepen.io', 'https://developer.mozilla.org/en-US/', 'https://github.com', 'https://www.shadertoy.com']);
  assert.equal(tiles(b).find(t => t.url === 'https://www.shadertoy.com').title, 'Shader toy');
  assert.deepEqual(errors, []);
});

test('Load file reads Windows .url and Mac .webloc shortcuts', async () => {
  const { page, errors } = await openApp(browser);
  let b = await addFile(page, 'My Repo.url', '[InternetShortcut]\r\nURL=https://github.com/example/repo\r\nIconIndex=0\r\n');
  assert.deepEqual(urls(b), ['https://github.com/example/repo']);
  assert.equal(tiles(b)[0].title, 'My Repo');
  b = await addFile(page, 'Docs.webloc', '<?xml version="1.0" encoding="UTF-8"?>\n<plist version="1.0"><dict><key>URL</key><string>https://developer.mozilla.org/?a=1&amp;b=2</string></dict></plist>');
  assert.ok(urls(b).includes('https://developer.mozilla.org/?a=1&b=2'));
  assert.equal(tiles(b).find(t => t.url.includes('mozilla')).title, 'Docs');
  const accept = await page.getAttribute('#fileAny', 'accept');
  for (const ext of ['.xlsx', '.url', '.webloc']) assert.ok(accept.includes(ext), ext);
  assert.deepEqual(errors, []);
});
