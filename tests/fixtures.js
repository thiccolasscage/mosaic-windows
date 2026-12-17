// Test files made on the fly: PNG images, zip archives (stored or deflated, optionally zip64), a minimal .xlsx,
// plus helpers to upload or drop files and to look inside the app's file store.
const zlib = require('zlib');
const fs = require('fs'), os = require('os'), path = require('path');
const { KEY, stored } = require('./helpers');

function chunk(type, data){
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(td));
  return Buffer.concat([len, td, crc]);
}
// A solid-colour RGBA PNG.
function png(w = 4, h = 3, rgb = [200, 40, 90]){
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
  const row = Buffer.concat([Buffer.from([0]), Buffer.concat(Array(w).fill(Buffer.from([...rgb, 255])))]);
  const raw = Buffer.concat(Array(h).fill(row));
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}
const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');

// entries: [{ name, data, deflate }]
function zip(entries){
  const locals = [], central = []; let off = 0;
  for (const e of entries){
    const data = Buffer.isBuffer(e.data) ? e.data : Buffer.from(e.data);
    const body = e.deflate ? zlib.deflateRawSync(data) : data, name = Buffer.from(e.name);
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x800, 6); h.writeUInt16LE(e.deflate ? 8 : 0, 8);
    h.writeUInt32LE(zlib.crc32(data), 14); h.writeUInt32LE(body.length, 18); h.writeUInt32LE(data.length, 22); h.writeUInt16LE(name.length, 26);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x800, 8); c.writeUInt16LE(e.deflate ? 8 : 0, 10);
    c.writeUInt32LE(zlib.crc32(data), 16); c.writeUInt32LE(body.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(name.length, 28); c.writeUInt32LE(off, 42);
    locals.push(h, name, body); central.push(c, name); off += 30 + name.length + body.length;
  }
  const cd = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(entries.length, 8); end.writeUInt16LE(entries.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(off, 16);
  return Buffer.concat([...locals, cd, end]);
}

// A one-sheet workbook. rows: string[][]; links: { 'A2': 'https://…' } become hyperlink cells.
function xlsx(rows, links = {}){
  const strings = [], si = s => { let i = strings.indexOf(s); if (i < 0){ i = strings.length; strings.push(s); } return i; };
  const col = i => String.fromCharCode(65 + i), x = s => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const sheetRows = rows.map((r, ri) => `<row r="${ri + 1}">` + r.map((v, ci) => v === '' ? '' : `<c r="${col(ci)}${ri + 1}" t="s"><v>${si(v)}</v></c>`).join('') + '</row>').join('');
  const refs = Object.keys(links);
  const hl = refs.length ? '<hyperlinks>' + refs.map((ref, i) => `<hyperlink ref="${ref}" r:id="rIdL${i}"/>`).join('') + '</hyperlinks>' : '';
  const ns = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
  return zip([
    { name:'[Content_Types].xml', data:'<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>' },
    { name:'xl/workbook.xml', data:`<?xml version="1.0"?><workbook ${ns}><sheets><sheet name="Links" sheetId="1" r:id="rId7"/></sheets></workbook>`, deflate:true },
    { name:'xl/_rels/workbook.xml.rels', data:'<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId7" Type="worksheet" Target="worksheets/data.xml"/></Relationships>' },
    { name:'xl/worksheets/data.xml', data:`<?xml version="1.0"?><worksheet ${ns}><sheetData>${sheetRows}</sheetData>${hl}</worksheet>`, deflate:true },
    { name:'xl/worksheets/_rels/data.xml.rels', data:'<?xml version="1.0"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + refs.map((ref, i) => `<Relationship Id="rIdL${i}" Type="hyperlink" Target="${x(links[ref])}" TargetMode="External"/>`).join('') + '</Relationships>' },
    { name:'xl/sharedStrings.xml', data:`<?xml version="1.0"?><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">${strings.map(s => `<si><t>${x(s)}</t></si>`).join('')}</sst>`, deflate:true },
  ]);
}

// Writes files to a fresh temp folder; returns its path. files: { 'Top/Sub/a.png': Buffer }
function folder(files){
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mp-'));
  for (const [rel, data] of Object.entries(files)){ const p = path.join(dir, rel); fs.mkdirSync(path.dirname(p), { recursive:true }); fs.writeFileSync(p, data); }
  return dir;
}

// Waits until an upload has finished and the board was saved. Uploads mark <body class="uploading"> while busy.
async function settle(page, before){
  for (const end = Date.now() + 5000; Date.now() < end; await page.waitForTimeout(25)){
    const busy = await page.evaluate(() => document.body.classList.contains('uploading'));
    if (!busy && (before === undefined || await stored(page, KEY) !== before)) break;
  }
  await page.waitForFunction(() => !document.body.classList.contains('uploading'));
  return JSON.parse(await stored(page, KEY) || 'null');
}
async function upload(page, files, input = '#fileUp'){
  const before = await stored(page, KEY);
  await page.setInputFiles(input, files);
  return settle(page, before);
}
// Fires a synthetic drop of files on `selector` (no folders: a synthetic drop can't carry them).
async function drop(page, files, selector = 'main'){
  await page.evaluate(([files, sel]) => {
    const dt = new DataTransfer();
    for (const f of files) dt.items.add(new File([Uint8Array.from(atob(f.b64), c => c.charCodeAt(0))], f.name, { type:f.type || '', lastModified:f.mtime || 1700000000000 }));
    const el = document.querySelector(sel);
    el.dispatchEvent(new DragEvent('dragover', { dataTransfer:dt, bubbles:true, cancelable:true }));
    el.dispatchEvent(new DragEvent('drop', { dataTransfer:dt, bubbles:true, cancelable:true }));
  }, [files.map(f => ({ ...f, b64:Buffer.from(f.data).toString('base64') })), selector]);
}
// The file store's entries: [{ id, boardId, size, at }]. Never creates the database.
function storeEntries(page){
  return page.evaluate(async () => {
    const dbs = indexedDB.databases ? await indexedDB.databases() : [];
    if (!dbs.some(d => d.name === 'mosaicPeek.files')) return [];
    const db = await new Promise((res, rej) => { const r = indexedDB.open('mosaicPeek.files'); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    if (!db.objectStoreNames.contains('files')){ db.close(); return []; }
    const out = await new Promise((res, rej) => {
      const list = [], c = db.transaction('files').objectStore('files').openCursor();
      c.onsuccess = () => { const cur = c.result; if (!cur) return res(list); list.push({ id:cur.primaryKey, boardId:cur.value.boardId, size:cur.value.blob && cur.value.blob.size, at:cur.value.at }); cur.continue(); };
      c.onerror = () => rej(c.error);
    });
    db.close(); return out;
  });
}
async function storeCount(page, n, ms = 5000){
  let got; for (const end = Date.now() + ms; Date.now() < end; await page.waitForTimeout(25)){ got = (await storeEntries(page)).length; if (got === n) return got; }
  return got;
}

module.exports = { png, PDF, zip, xlsx, folder, settle, upload, drop, storeEntries, storeCount };
