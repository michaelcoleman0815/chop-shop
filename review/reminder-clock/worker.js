// The reminder clock. Cloudflare Pages, where the review page runs, can't do anything on a timer, so this tiny
// Cloudflare Worker knocks on the page once an hour and the page sends whatever reminders are due. It's safe for
// it to knock as often as it likes: the page sends each person at most one reminder a day, in daytime hours.
// Set it up in the Cloudflare dashboard (README, "Daily reminders"): paste this in, and add an hourly Cron Trigger.

// Again while there are approved photos still on their way to Google Drive: the page copies a few each time.
async function knock() {
  for (let n = 0; n < 40; n++) {
    const response = await fetch('https://tlcmedia.cutalong.io/api/daily', { method: 'POST' })
    const { more } = await response.json().catch(() => ({}))
    if (!more) return
  }
}

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(knock())
  }
}
