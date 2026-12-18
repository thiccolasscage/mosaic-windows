// Mosaic Peek link checker (issue #11, stage 2). A Cloudflare Worker that takes a short list of links and reports
// each one's HTTP status, because a page on github.io can't read another site's status itself.
// Plan: docs/superpowers/specs/2026-12-18-link-checker-design.md. Deploy steps: checker/README.md.
// This file holds the checker; src/index.js is the Worker's entry point (the runtime treats every export of
// that file as an entry point, so the named exports the tests use live here).
//
//   POST /check   {"urls":["https://…", …]}  ->  {"results":[{url, status?, finalUrl?, error?, later?, bot?}, …]}
//   GET  /        health check: {"ok":true}
//
// Safety rules (an open URL fetcher can be abused):
// - only pages from ALLOWED_ORIGINS get an answer (the browser enforces this; scripts can fake the header, so the
//   rules below are what actually limit the Worker);
// - only http(s) links on the usual ports, no user:password@, no localhost / private / link-local addresses,
//   checked again on every redirect hop;
// - at most MAX_URLS links a request, MAX_REDIRECTS hops a link, TIMEOUT_MS a fetch;
// - the body of a checked page is never read or returned, only its status;
// - nothing is logged (no console calls), so checked links never land in Cloudflare's logs.
//
// Cloudflare's free plan allows 50 outside fetches per request, and each redirect hop counts as one
// (developers.cloudflare.com/workers/platform/limits/#subrequests, read from the docs source on Dec 18, 2026).
// A link can take several fetches (HEAD, GET, redirects), so the Worker keeps a budget and marks links it had no
// fetches left for as `later: true`; the app sends those again in its next batch.

const DEFAULT_ORIGINS = 'https://thiccolasscage.github.io';
export const MAX_URLS = 20;
export const BUDGET = 45; // of the free plan's 50, with a few spare
const MAX_REDIRECTS = 5;
const TIMEOUT_MS = 8000;
const PARALLEL = 6; // the platform lets 6 fetches wait for headers at once; more just queue
const MAX_BODY = 64 * 1024;
const MAX_URL = 2048;
const PORTS = ['', '80', '443', '8080', '8443'];
const UA = 'Mozilla/5.0 (compatible; MosaicPeekLinkChecker/1.0)';

export async function handle(request, env, doFetch, opts = {}){
  const url = new URL(request.url);
  if (request.method === 'GET' && url.pathname === '/') return json({ ok:true, service:'mosaic-link-checker' }, 200);
  const allowed = String((env && env.ALLOWED_ORIGINS) || DEFAULT_ORIGINS).split(',').map(s => s.trim()).filter(Boolean);
  const origin = request.headers.get('Origin');
  if (!origin || origin === 'null' || !allowed.includes(origin)) return json({ error:'origin not allowed' }, 403);
  const cors = { 'Access-Control-Allow-Origin':origin, 'Vary':'Origin' };
  if (request.method === 'OPTIONS') return new Response(null, { status:204, headers:{ ...cors,
    'Access-Control-Allow-Methods':'POST', 'Access-Control-Allow-Headers':'Content-Type', 'Access-Control-Max-Age':'86400' } });
  if (url.pathname !== '/check') return json({ error:'not found' }, 404, cors);
  if (request.method !== 'POST') return json({ error:'use POST' }, 405, cors);
  if (+(request.headers.get('Content-Length') || 0) > MAX_BODY) return json({ error:'too large' }, 413, cors);
  const text = await request.text();
  if (text.length > MAX_BODY) return json({ error:'too large' }, 413, cors);
  let body; try { body = JSON.parse(text); } catch { return json({ error:'not JSON' }, 400, cors); }
  const urls = body && body.urls;
  if (!Array.isArray(urls) || !urls.length || urls.length > MAX_URLS || !urls.every(u => typeof u === 'string'))
    return json({ error:`send {"urls":[…]} with 1 to ${MAX_URLS} links` }, 400, cors);
  return json({ results:await checkUrls(urls, doFetch, opts) }, 200, cors);
}

function json(data, status, headers = {}){
  return new Response(JSON.stringify(data), { status, headers:{ ...headers, 'Content-Type':'application/json', 'Cache-Control':'no-store' } });
}

// Checks the links, at most PARALLEL at a time, sharing one fetch budget. Results keep the order of `urls`.
// A link only starts when it can reserve RESERVE fetches (a HEAD and its GET), so links running side by side
// don't each spend a HEAD and then all run out; what a link doesn't use goes back to the budget.
const RESERVE = 2;
export async function checkUrls(urls, doFetch, { budget = BUDGET, timeout = TIMEOUT_MS } = {}){
  const left = { n:budget }, results = new Array(urls.length);
  let next = 0;
  const lane = async () => {
    while (next < urls.length && left.n >= RESERVE){
      const i = next++, mine = { n:RESERVE }; left.n -= RESERVE;
      try { results[i] = await checkOne(urls[i], doFetch, left, mine, timeout); }
      finally { left.n += mine.n; }
    }
  };
  await Promise.all(Array.from({ length:Math.min(PARALLEL, urls.length) }, lane));
  return Array.from(urls, (u, i) => results[i] || { url:u, later:true }); // links that never started go in a later batch
}

// A link is allowed when it is http(s), on a usual port, without a login part, and its host is public.
function allowedUrl(raw){
  if (raw.length > MAX_URL) return null;
  let u; try { u = new URL(raw); } catch { return null; }
  if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.username || u.password || !PORTS.includes(u.port)) return null;
  return u;
}

// Hosts the Worker never contacts: names that only mean something inside a network, and private, loopback,
// link-local, shared, benchmark, multicast and reserved addresses. The URL parser has already turned forms like
// http://2130706433/ or http://0x7f.1/ into dotted IPv4, and IPv6 into lower-case hex in brackets.
export function blockedHost(hostname){
  const h = String(hostname).toLowerCase().replace(/\.$/, '');
  if (!h || !h.includes('.') && !h.startsWith('[')) return true; // "localhost", "intranet", …
  if (/(^|\.)(localhost|local|internal|intranet|lan|home\.arpa|corp|private)$/.test(h)) return true;
  const v4 = h.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (v4){
    const [a, b, c] = v4.slice(1).map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0 && c === 0)
      || (a === 198 && (b === 18 || b === 19));
  }
  if (h.startsWith('[')){
    const first = h.slice(1).split(':')[0];
    const n = first === '' ? 0 : parseInt(first, 16);
    // ::, ::1 and ::ffff:a.b.c.d all start with 0; fc00::/7 unique local; fe80::/10 link-local; ff00::/8 multicast; 64:ff9b:: NAT64
    return n === 0 || (n & 0xfe00) === 0xfc00 || (n & 0xffc0) === 0xfe80 || (n & 0xff00) === 0xff00 || h.startsWith('[64:ff9b:');
  }
  return false;
}

const REDIRECT = [301, 302, 303, 307, 308];

async function checkOne(raw, doFetch, left, mine, timeout){
  const start = allowedUrl(raw);
  if (!start) return { url:raw, error:'BAD-URL' };
  if (blockedHost(start.hostname)) return { url:raw, error:'SKIPPED' };
  let cur = start, method = 'HEAD', hops = 0;
  for (;;){
    if (mine.n > 0) mine.n--; else if (left.n > 0) left.n--; else return { url:raw, later:true };
    let res;
    try { res = await fetchOnce(doFetch, cur, method, timeout); }
    catch (e){
      const code = netCode(e);
      if (method === 'HEAD' && code !== 'TIMEOUT'){ method = 'GET'; continue; } // some servers drop HEAD requests
      return { url:raw, error:code };
    }
    const status = res.status, loc = res.headers.get('Location');
    if (REDIRECT.includes(status) && loc){
      drop(res);
      if (++hops > MAX_REDIRECTS) return { url:raw, error:'REDIRECTS' };
      let next; try { next = new URL(loc, cur); } catch { return { url:raw, error:'BAD-URL' }; }
      next = allowedUrl(next.href);
      if (!next) return { url:raw, error:'BAD-URL' };
      if (blockedHost(next.hostname)) return { url:raw, error:'SKIPPED' };
      cur = next; continue;
    }
    // HEAD is cheap, but many servers answer it wrongly (405, 501, or even 403/404 for a page that works),
    // so any HEAD error is confirmed with a GET before it is reported.
    if (method === 'HEAD' && status >= 400){ drop(res); method = 'GET'; continue; }
    // Not verified: Cloudflare reports a host that doesn't resolve as status 530 with "error code: 1016".
    if (status === 530){ const t = await res.text().catch(() => ''); if (/\b1016\b/.test(t.slice(0, 2000))) return { url:raw, error:'DNS' }; }
    else drop(res);
    const out = { url:raw, status };
    if (cur.href !== start.href) out.finalUrl = cur.href;
    if (String(res.headers.get('cf-mitigated') || '').toLowerCase() === 'challenge') out.bot = true;
    return out;
  }
}

async function fetchOnce(doFetch, url, method, timeout){
  const ctrl = new AbortController(), timer = setTimeout(() => ctrl.abort(), timeout);
  try {
    return await doFetch(url.href, { method, redirect:'manual', signal:ctrl.signal,
      headers:{ 'User-Agent':UA, 'Accept':'text/html,application/xhtml+xml,*/*;q=0.8' } });
  } finally { clearTimeout(timer); }
}

// The page's body is never needed: cancel it so the connection is freed.
function drop(res){ try { if (res.body) res.body.cancel().catch(() => {}); } catch {} }

// Network failures as short codes. The error text the Workers runtime uses for each isn't documented, so these
// patterns are a best guess; anything they miss is reported as NETWORK.
export function netCode(e){
  const s = `${e && e.name} ${e && e.message} ${e && e.cause && (e.cause.code || e.cause.message)}`;
  if (/AbortError|TimeoutError|timed? ?out/i.test(s)) return 'TIMEOUT';
  if (/certificate|ssl|tls|handshake/i.test(s)) return 'TLS';
  if (/dns|ENOTFOUND|EAI_AGAIN|not resolve|resolve host|name not known|no such host/i.test(s)) return 'DNS';
  if (/refused|ECONNREFUSED|ECONNRESET|reset by peer/i.test(s)) return 'REFUSED';
  return 'NETWORK';
}
