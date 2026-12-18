// The link checker Worker, run in Node with a fake fetch: no outside site is ever contacted.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handle, checkUrls, blockedHost, netCode, MAX_URLS } from '../src/check.js';

const ORIGIN = 'https://thiccolasscage.github.io';
const env = { ALLOWED_ORIGINS:ORIGIN };
const post = (body, origin = ORIGIN, extra = {}) => new Request('https://checker.example/check', {
  method:'POST', headers:{ 'Content-Type':'application/json', ...(origin ? { Origin:origin } : {}), ...extra },
  body:typeof body === 'string' ? body : JSON.stringify(body) });

// A fake web: url -> { HEAD?, GET? } where each is a status, [status, location], or an Error to throw.
function web(pages){
  const calls = [];
  const fetch = async (url, init) => {
    calls.push([init.method, url]);
    assert.equal(init.redirect, 'manual');
    const page = pages[url];
    let ans = page && (init.method in page ? page[init.method] : page.ANY);
    if (ans === undefined) ans = 404;
    if (ans instanceof Error) throw ans;
    if (typeof ans === 'function') return ans(init);
    const [status, location] = Array.isArray(ans) ? ans : [ans];
    return new Response(status === 204 || status === 304 || init.method === 'HEAD' ? null : 'body', { status, headers:location ? { Location:location } : {} });
  };
  return { fetch, calls };
}
const check = async (urls, pages, opts) => { const w = web(pages); return { results:await checkUrls(urls, w.fetch, opts), calls:w.calls }; };

test('only the allowed page gets an answer', async () => {
  const { fetch, calls } = web({});
  for (const origin of [null, 'null', 'https://evil.example', 'https://thiccolasscage.github.io.evil.example']){
    const r = await handle(post({ urls:['https://a.example/'] }, origin), env, fetch);
    assert.equal(r.status, 403, String(origin));
    assert.equal(r.headers.get('Access-Control-Allow-Origin'), null);
  }
  assert.deepEqual(calls, [], 'nothing was fetched for a refused page');
  const pre = await handle(new Request('https://checker.example/check', { method:'OPTIONS', headers:{ Origin:ORIGIN } }), env, fetch);
  assert.equal(pre.status, 204);
  assert.equal(pre.headers.get('Access-Control-Allow-Origin'), ORIGIN);
  assert.equal(pre.headers.get('Access-Control-Allow-Methods'), 'POST');
  assert.equal(pre.headers.get('Access-Control-Allow-Headers'), 'Content-Type');
  // the default list (no variable set) is the Pages site
  const r = await handle(post({ urls:['https://a.example/'] }), {}, web({ 'https://a.example/':{ HEAD:200 } }).fetch);
  assert.equal(r.status, 200);
  // a second origin can be added
  const two = { ALLOWED_ORIGINS:`${ORIGIN}, http://localhost:8080` };
  assert.equal((await handle(post({ urls:['https://a.example/'] }, 'http://localhost:8080'), two, web({}).fetch)).status, 200);
});

test('the health check and bad requests', async () => {
  const { fetch } = web({});
  const h = await handle(new Request('https://checker.example/'), env, fetch);
  assert.deepEqual(await h.json(), { ok:true, service:'mosaic-link-checker' });
  const bad = async (req, status) => { const r = await handle(req, env, fetch); assert.equal(r.status, status); assert.equal(r.headers.get('Access-Control-Allow-Origin'), ORIGIN); };
  await bad(post('not json'), 400);
  await bad(post({ urls:[] }), 400);
  await bad(post({ urls:'https://a.example' }), 400);
  await bad(post({ urls:[1] }), 400);
  await bad(post({ urls:Array(MAX_URLS + 1).fill('https://a.example/') }), 400);
  await bad(post({ urls:['https://a.example/'], pad:'x'.repeat(70000) }), 413);
  await bad(new Request('https://checker.example/check', { headers:{ Origin:ORIGIN } }), 405);
  await bad(new Request('https://checker.example/other', { method:'POST', headers:{ Origin:ORIGIN }, body:'{}' }), 404);
});

test('a working link, a broken one, and HEAD errors confirmed with GET', async () => {
  const { results, calls } = await check(
    ['https://ok.example/', 'https://gone.example/x', 'https://nohead.example/', 'https://liar.example/'],
    { 'https://ok.example/':{ HEAD:200 }, 'https://gone.example/x':{ ANY:404 },
      'https://nohead.example/':{ HEAD:405, GET:200 }, 'https://liar.example/':{ HEAD:403, GET:200 } });
  assert.deepEqual(results, [
    { url:'https://ok.example/', status:200 },
    { url:'https://gone.example/x', status:404 },
    { url:'https://nohead.example/', status:200 },
    { url:'https://liar.example/', status:200 },
  ]);
  assert.deepEqual(calls.filter(c => c[1] === 'https://gone.example/x').map(c => c[0]), ['HEAD', 'GET']);
  assert.deepEqual(calls.filter(c => c[1] === 'https://ok.example/').map(c => c[0]), ['HEAD']);
});

test('redirects are followed and the new address is reported', async () => {
  const { results } = await check(['http://moved.example/old', 'https://loop.example/'], {
    'http://moved.example/old':{ ANY:[301, 'https://moved.example/new'] },
    'https://moved.example/new':{ ANY:[302, '/newer?x=1'] },
    'https://moved.example/newer?x=1':{ HEAD:200 },
    'https://loop.example/':{ ANY:[302, 'https://loop.example/'] },
  });
  assert.deepEqual(results[0], { url:'http://moved.example/old', status:200, finalUrl:'https://moved.example/newer?x=1' });
  assert.deepEqual(results[1], { url:'https://loop.example/', error:'REDIRECTS' });
});

test('private, local and odd links are never fetched, even through a redirect', async () => {
  const urls = ['http://localhost/', 'http://127.0.0.1/', 'http://2130706433/', 'http://0x7f.1/', 'http://10.1.2.3/', 'http://192.168.1.1/',
    'http://172.20.0.1/', 'http://169.254.169.254/latest/', 'http://100.64.0.1/', 'http://[::1]/', 'http://[::ffff:127.0.0.1]/',
    'http://[fd00::1]/', 'http://[fe80::1]/', 'http://router.local/', 'http://intranet/', 'http://printer.lan/', 'http://0.0.0.0/'];
  const { results, calls } = await check(urls, {});
  assert.deepEqual(results.map(r => r.error), urls.map(() => 'SKIPPED'));
  const odd = ['ftp://a.example/', 'javascript:alert(1)', 'https://user:pw@a.example/', 'https://a.example:22/', 'not a url', 'https://a.example/' + 'x'.repeat(2100)];
  const o = await check(odd, {});
  assert.deepEqual(o.results.map(r => r.error), odd.map(() => 'BAD-URL'));
  const r = await check(['https://open.example/', 'https://sneaky.example/'], {
    'https://open.example/':{ ANY:[302, 'http://169.254.169.254/latest/meta-data'] },
    'https://sneaky.example/':{ ANY:[301, 'file:///etc/passwd'] } });
  assert.deepEqual(r.results.map(x => x.error), ['SKIPPED', 'BAD-URL']);
  assert.deepEqual([...calls, ...o.calls, ...r.calls.filter(c => !/open|sneaky/.test(c[1]))], []);
  assert.equal(blockedHost('example.com'), false);
  assert.equal(blockedHost('8.8.8.8'), false);
  assert.equal(blockedHost('[2606:4700::1111]'), false);
});

test('network failures become short codes', async () => {
  const err = (name, message, cause) => Object.assign(new Error(message), { name, cause });
  const { results } = await check(['https://dns.example/', 'https://tls.example/', 'https://refused.example/', 'https://odd.example/', 'https://dead.example/'], {
    'https://dns.example/':{ ANY:new TypeError('fetch failed: getaddrinfo ENOTFOUND dns.example') },
    'https://tls.example/':{ ANY:new TypeError('TLS handshake failed: certificate has expired') },
    'https://refused.example/':{ ANY:err('TypeError', 'fetch failed', { code:'ECONNREFUSED' }) },
    'https://odd.example/':{ ANY:new TypeError('Network connection lost.') },
    'https://dead.example/':{ ANY:() => new Response('error code: 1016', { status:530 }) },
  });
  assert.deepEqual(results.map(r => r.error), ['DNS', 'TLS', 'REFUSED', 'NETWORK', 'DNS']);
  assert.equal(netCode(err('AbortError', 'The operation was aborted')), 'TIMEOUT');
});

test('a page that never answers times out, and HEAD is not retried after a timeout', async () => {
  const { results, calls } = await check(['https://slow.example/'], {
    'https://slow.example/':{ ANY:init => new Promise((_, no) => init.signal.addEventListener('abort', () => no(Object.assign(new Error('aborted'), { name:'AbortError' })))) },
  }, { timeout:50 });
  assert.deepEqual(results, [{ url:'https://slow.example/', error:'TIMEOUT' }]);
  assert.equal(calls.length, 1);
});

test('a bot wall is flagged, not called broken', async () => {
  const wall = () => new Response('Just a moment...', { status:403, headers:{ 'cf-mitigated':'challenge' } });
  const { results } = await check(['https://walled.example/'], { 'https://walled.example/':{ ANY:wall } });
  assert.deepEqual(results, [{ url:'https://walled.example/', status:403, bot:true }]);
});

test('the fetch budget is kept, links without fetches left come back as later', async () => {
  const urls = Array.from({ length:6 }, (_, i) => `https://b${i}.example/`);
  const pages = Object.fromEntries(urls.map(u => [u, { ANY:404 }])); // each takes HEAD + GET
  const { results, calls } = await check(urls, pages, { budget:7 });
  assert.ok(calls.length <= 7, `kept to the budget (${calls.length} fetches)`);
  assert.deepEqual(results.map(r => r.url), urls);
  assert.ok(results.every(r => r.status === 404 || (r.later === true && Object.keys(r).length === 2)));
  assert.equal(results.filter(r => r.status === 404).length, 3, 'every fetch spent finished a link');
  assert.equal(calls.length, 6);
  // redirects can draw past a link's own reservation
  const r = await check(['https://hop.example/'], { 'https://hop.example/':{ ANY:[301, 'https://hop.example/2'] }, 'https://hop.example/2':{ ANY:[301, 'https://hop.example/3'] }, 'https://hop.example/3':{ HEAD:200 } }, { budget:3 });
  assert.deepEqual(r.results, [{ url:'https://hop.example/', status:200, finalUrl:'https://hop.example/3' }]);
  const r2 = await check(['https://hop.example/'], { 'https://hop.example/':{ ANY:[301, 'https://hop.example/2'] }, 'https://hop.example/2':{ ANY:[301, 'https://hop.example/3'] }, 'https://hop.example/3':{ HEAD:200 } }, { budget:2 });
  assert.deepEqual(r2.results, [{ url:'https://hop.example/', later:true }]);
  // the full budget covers a full batch of plain links
  const many = Array.from({ length:MAX_URLS }, (_, i) => `https://m${i}.example/`);
  const ok = await check(many, Object.fromEntries(many.map(u => [u, { HEAD:200 }])));
  assert.ok(ok.results.every(r => r.status === 200));
});

test('no more than 6 fetches wait at once, and order is kept', async () => {
  let open = 0, most = 0;
  const fetch = async url => { open++; most = Math.max(most, open); await new Promise(r => setTimeout(r, 5 + (url.length % 7))); open--; return new Response(null, { status:200 }); };
  const urls = Array.from({ length:MAX_URLS }, (_, i) => `https://p${i}.example/${'x'.repeat(i)}`);
  const results = await checkUrls(urls, fetch);
  assert.ok(most <= 6, `at most 6 at once (saw ${most})`);
  assert.deepEqual(results.map(r => r.url), urls);
});

test('nothing is logged', async () => {
  const said = [], keep = {};
  for (const k of ['log', 'info', 'warn', 'error', 'debug']){ keep[k] = console[k]; console[k] = (...a) => said.push(a); }
  try {
    await handle(post({ urls:['https://secret.example/private-page', 'http://localhost/', 'https://x.example/'] }), env,
      web({ 'https://x.example/':{ ANY:new TypeError('boom') } }).fetch);
  } finally { Object.assign(console, keep); }
  assert.deepEqual(said, []);
});
