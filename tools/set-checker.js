// Points the app at the deployed link checker Worker (issue #11, stage 2): sets CHECKER in the inline script,
// adds the Worker's address to the page's allowed connections (CSP connect-src), and refreshes the script hash.
// Run: node tools/set-checker.js https://mosaic-link-checker.<your-subdomain>.workers.dev
//      node tools/set-checker.js --off      (no checker: the button says it isn't set up)
const fs = require('fs');
const { file, withHash } = require('./csp-hash');
// thum.io stays in the list: saved previews download its pictures (see "saved previews" in index.html).
const BASE = "connect-src 'self' https://api.microlink.io https://image.thum.io";

// The page with the checker set to `url` (an https origin) or removed (''). Throws on anything else.
function setChecker(html, url){
  let origin = '';
  if (url){
    let u; try { u = new URL(url); } catch { throw new Error(`Not a web address: ${url}`); }
    if (u.protocol !== 'https:' || u.username || u.password || u.search || u.hash || (u.pathname !== '/' && u.pathname !== ''))
      throw new Error(`Give only the Worker's https address, like https://mosaic-link-checker.name.workers.dev (got ${url})`);
    origin = u.origin;
  }
  const js = /const CHECKER = '[^'\n]*';/g, csp = /connect-src 'self' https:\/\/api\.microlink\.io https:\/\/image\.thum\.io( https:\/\/[^;"' ]+)?/g;
  if ((html.match(js) || []).length !== 1) throw new Error('Expected exactly one `const CHECKER = …;` line in index.html');
  if ((html.match(csp) || []).length !== 1) throw new Error('Expected exactly one connect-src list in index.html');
  html = html.replace(js, `const CHECKER = '${origin}';`).replace(csp, BASE + (origin ? ' ' + origin : ''));
  return withHash(html).html;
}
module.exports = { setChecker };
if (require.main === module){
  const arg = process.argv[2];
  if (!arg){ console.error('Usage: node tools/set-checker.js https://mosaic-link-checker.<subdomain>.workers.dev   (or --off)'); process.exit(1); }
  try {
    const out = setChecker(fs.readFileSync(file, 'utf8'), arg === '--off' ? '' : arg);
    fs.writeFileSync(file, out);
    console.log(arg === '--off' ? 'Link checker removed from index.html' : `index.html now uses the link checker at ${new URL(arg).origin}`);
  } catch (e){ console.error(e.message); process.exit(1); }
}
