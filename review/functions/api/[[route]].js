// Every /api address. Cloudflare Pages runs this as a Function; the work is in server/app.js, which the
// local server (scripts/serve.mjs) and the tests run too.
import { handle } from '../../server/app.js'

export const onRequest = ({ request, env, waitUntil }) => handle(request, env, { waitUntil })
