// The review page's facts, in one place. The Functions (server/) and the page (public/) both read them:
// the page asks /api/me, which answers from here, so nothing is written twice.

export default {
  // Where the page lives, without https:// or a trailing slash. Links in texts and emails are built from it
  // when the request itself doesn't say (it always does in production; this is for messages sent from tests).
  domain: 'tlcmedia.cutalong.io',

  // The church's short name, and who the page and its messages come from.
  church: 'TLC',
  team: 'TLC Media',

  // A phone number written without a country code is taken to be in this one (1 is the US and Canada).
  // Only used when texts are sent automatically, which needs the full number.
  countryCode: '1',

  // How long a sign-in link keeps working before it has to be sent again. Once a phone has opened one,
  // it stays signed in on its own (for 400 days after it was last used, the longest a browser keeps a cookie).
  linkDays: 60,

  // The largest file the media team can drop in, in megabytes. A long sermon video can be a few gigabytes.
  maxUploadMB: 8000,

  // A review with more than this many photos and videos is a grid the pastor checks the ones they approve in,
  // and is finished when they press Send my answers. Fewer come one at a time and finish with the last answer.
  gridAfter: 10,

  // The longest voice note a pastor can leave, in seconds.
  maxVoiceSeconds: 180,

  // Everyone asked who hasn't finished is reminded once a day, by phone notification (or email when they
  // haven't turned notifications on), from remindFrom o'clock and before remindUntil o'clock, for remindDays
  // days after the review was sent. The hours are in the media team's time zone, which their browser tells the
  // page; timeZone is only used until it has.
  // A review deletes itself, with every photo, video, answer and voice note, this many days after it was sent (or
  // started, if it never was), to keep within the free storage Cloudflare gives (10 GB). The team sees how many
  // days each has left. 0 keeps everything.
  keepDays: 14,

  // Cloudflare R2's free storage, in GB: the Reviews page says how much of it is used.
  freeStorageGB: 10,

  // Pastors turn on notifications before they can use the page (on one phone or computer is enough), so
  // reviews and reminders reach them. Where a browser can't do notifications at all, they're let through.
  requireNotifications: true,

  remindFrom: 9,
  remindUntil: 20,
  remindDays: 7,
  timeZone: 'America/New_York'
}
