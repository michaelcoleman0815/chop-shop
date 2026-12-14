// The reminder clock. Cloudflare Pages, where the review page runs, can't do anything on a timer, so this tiny
// Cloudflare Worker knocks on the page once an hour and the page sends whatever reminders are due. It's safe for
// it to knock as often as it likes: the page sends each person at most one reminder a day, in daytime hours.
// Set it up in the Cloudflare dashboard (README, "Daily reminders"): paste this in, and add an hourly Cron Trigger.

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(fetch('https://tlcmedia.cutalong.io/api/daily', { method: 'POST' }))
  }
}
