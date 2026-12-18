// The Worker's entry point. Only the handler is exported here: Cloudflare's runtime treats each export of the
// main file as an entry point and refuses anything else. The checker itself is in check.js.
import { handle } from './check.js';
export default { fetch: (request, env) => handle(request, env, fetch) };
