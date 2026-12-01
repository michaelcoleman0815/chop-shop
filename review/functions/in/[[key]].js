// The sign-in links sent by text and email: /in/<key>. The work is in server/app.js.
import { handle } from '../../server/app.js'

export const onRequest = ({ request, env, waitUntil }) => handle(request, env, { waitUntil })
