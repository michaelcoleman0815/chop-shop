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
  maxVoiceSeconds: 180
}
