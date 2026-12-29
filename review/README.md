# TLC Media review

A page on its own address, **tlcmedia.cutalong.io**, where the TLC pastors look at photos and videos before they go
out, and approve them.

- **The media team** drags a whole Sunday's folder into a review (hundreds of photos go up three at a time, in the
  order the camera named them), or pastes the link to the photographer's **Google Drive** folder and the page brings
  it in from Google itself. Then they pick which pastors should look, and send it: three steps, one at a time, and
  the photos carry on going up behind the other two.
- **Near-identical photos** don't take storage. Before a folder goes up, the page looks through its photos for bursts
  of the same moment and shows each set with the best one ringed (a RAW file over a JPEG, then the most pixels, then
  the sharpest); **Upload** sends just those, a tap keeps another, and **Keep all** keeps a whole set. Files already in
  the review are left out. For photos already uploaded, **Delete near-identical photos** in the review's **⋯** menu
  does the same. With an Anthropic key set up (below), **Claude** looks at the shots and says which are the same
  moment and which frame of each to keep (eyes open, sharp, a good expression), with a few words on why. Without
  one, only shots where nobody moved count: a head turning, a hand lifting or a mouth opening makes it a different
  photo (`public/js/dupes.js`, tuned on a real Sunday's 802 RAW files).
- **Each pastor** gets a text or email with their own link. They tap it and they're in: no password, no app, no
  account. Their phone stays signed in after that.
- **Photos and clips come one at a time**, whole, with three big answers under each: **No**, **Change** or **Approve**.
  An answer goes on to the next one, and it's saved as it's given, so a pastor can stop and carry on later from any
  phone. The count in the corner ("4 of 28") shows all of them small, to jump to one. The last answer finishes it; from
  there, or from the small ones, a pastor can change any of them.
- **Change** asks what should change. **No** is saved as it's pressed, then asks why, which they can leave blank. For either, a
  pastor can type, record a voice note, and tap the photo (or a paused video) to show the spot. The media team sees it as **No**
  with the reason if there is one, and a review with nothing left to post says **Not approved** too. A pastor who stops
  early can **Send now**: what they never answered stays out of what's approved and says **Not answered**, not No.
- **Folders** keeps the links to the team's own folders in one place: raw footage, raw photos, the approved and the
  edited ones, in Google Drive or anywhere else with a link. Everyone signed in can open them, copy one, or **Send all
  the links** in one message; the media team adds and changes them. The page keeps only the links. Who can open a folder
  is still set in Drive (*Share → Anyone with the link*). Link to a folder that stays (the one each Sunday's folder goes
  inside) and the link never needs sending again.
- **Share** on a review gives out a link to what's approved, for someone who doesn't sign in: whoever edits the photos.
  A phone opens its own Share sheet, a computer copies the link. It shows what's been approved so far, by anyone
  asked, and nothing that somebody turned down or wants changed, as it stands when it's opened, with **Download all** for the originals, and nothing about who was asked or what they said.
  **Stop sharing it** in the review's menu turns its links off, and they go when the review does, or when whoever gave
  them out leaves the media team. Putting a review away leaves them working.
- **Approved photos file themselves in Google Drive**, once it's connected (below): when the last pastor sends their
  answers, the page makes a folder named after the review and copies the originals everyone approved into it.
- **The media team** sees every answer and note, with pins on the picture where the pastors pointed, and can show just
  the photos that are approved by everyone asked, need changes, not approved, never answered, or still waiting. **Download these** saves the
  originals of what's showing into a folder (in Chrome or Edge; other browsers download them one by one). A fixed
  version goes back to the pastors for one more look.

It is separate from the Cutalong app: nothing here touches the desktop editor. A Cutalong export is just another video
to drop in.

## What it's made of

Plain HTML, CSS and JavaScript in `public/`, and Cloudflare Pages Functions for everything the page asks the server
(`functions/` hands every request to `server/app.js`). No build step, and one library, kept in the page itself:
[Mediabunny](https://mediabunny.dev) 1.66.7 (`public/js/vendor/`, MPL-2.0, its licence beside it), which makes the
videos' copies for phones.

After changing anything in `public/js` or `app.css`, run `npm run stamp`. It gives the page's code a new address
(`/v/<stamp>/...`), so every phone gets it on the next visit: Cloudflare lets browsers keep `.js` and `.css` files for four
hours. `npm test` fails if it was forgotten.

| Where | What |
| --- | --- |
| Cloudflare Pages | The page and its Functions |
| Cloudflare D1 (bound as `DB`) | People, reviews, answers and notes. The tables are made on the first visit |
| Cloudflare R2 (bound as `FILES`) | The photos, videos and voice notes |

Uploads go up in 8 MB parts, so videos of several gigabytes work on Cloudflare's free plan. Each photo also gets a
screen-sized copy (about 300 KB) and a thumbnail (about 25 KB) made in the uploader's browser, so a pastor's phone
never downloads a 40 MB original: scrolling 300 thumbnails is about 7 MB.

Each video gets a copy for phones the same way: 720p H.264 at about 2.5 megabits a second, with AAC sound, at most
30 frames a second and its index at the front, made in the media team's browser with its own video encoder
(WebCodecs) and sent up in parts as it's made. A camera's original can be 4K at 100 megabits a second or more, which a
phone stalls and stutters on; pastors play the copy, and downloading still gives the original. The copy is made right
after a video uploads, from the file on that computer, and for a video brought in from Google Drive (or uploaded
before copies were made) the next time the review is opened on a computer, from storage. Chrome and Edge make them;
a browser that can't says so on the review's page, and a phone on the media team leaves them for a computer. Until a
video has its copy, pastors play the original.

Cloudflare's free plan allows each request 50 database queries and 10 ms of the server's own time. Every request here
stays inside that however big the review is: counting answers is done by the database, sending the
answers is one statement, and deleting a review of 300 photos takes a handful. `npm test` checks this on a 300-photo review.

## Putting it live

You need the Cloudflare account that has the `cutalong.io` domain. About 15 minutes.

1. **Make the database.** In the Cloudflare dashboard: *Storage & Databases → D1 → Create*. Name it `tlc-review`.
2. **Make the file storage.** *R2 Object Storage → Create bucket*. Name it `tlc-review-files`. Leave it private
   (don't turn on public access: the page hands files only to people who are signed in).
3. **Make the Pages project.** *Workers & Pages → Create → Pages → Connect to Git*, and pick this repository.
   - Production branch: the branch the review page is on: `ccr-5a3f1ae9-tn6hl4` until it's merged, `main` after.
     Every push to it deploys the page again on its own.
   - Root directory: `review`
   - Build command: leave it empty
   - Build output directory: `public`
4. **Connect the database and storage.** In the new project: *Settings → Bindings → Add*.
   - D1 database: variable name `DB`, database `tlc-review`
   - R2 bucket: variable name `FILES`, bucket `tlc-review-files`
5. **Set the setup code.** *Settings → Variables and Secrets → Add*: name `SETUP_CODE`, type *Secret*, and any value
   only you know. It lets the first person in, and later signs anyone on the media team back in when they have no link
   (*Media team? Use the setup code* on the sign-in page). Five wrong guesses and it waits 15 minutes.
6. **Give it its address.** *Custom domains → Set up a custom domain* → `tlcmedia.cutalong.io`. Cloudflare adds the
   DNS record itself because `cutalong.io` is already on the account.
7. **Deploy again** (*Deployments → Retry deployment*) so the bindings and the secret take effect.
8. **Open tlcmedia.cutalong.io**, type the setup code and your name. You're on the media team. Add the pastors on the
   Settings page with their email, and tap **Invite** to tell them how to sign in.

Cloudflare's free plan covers a church's use: Pages and its Functions are free up to 100,000 requests a day, D1 is
free up to 5 GB, and R2 stores 10 GB free, then about 1.5 cents per GB a month, with no charge for downloads. Deleting a
review deletes its files, so storage stays small if the team tidies up after each Sunday.

## Signing in with a code by email

With this set up, the page opens on **Sign in**: a pastor types their email, a 6-digit code comes to it, and they're in.
The code is in the email's subject, so it can be read from the notification, and six digits sign in by themselves.
Their phone or computer then stays signed in for over a year. Codes only go to emails in Settings, work for
15 minutes and five tries, and at most five go to one person an hour.

It sends through [Resend](https://resend.com), which is free for up to 3,000 emails a month (100 a day). The same key
also turns on emails telling pastors there's something to look at (see below).

1. Make a free account at resend.com.
2. *Domains → Add domain*: `tlcmedia.cutalong.io`. Resend lists a few DNS records. If `cutalong.io` is on Cloudflare,
   **Auto configure** adds them for you; otherwise add them where `cutalong.io`'s DNS is. Wait for **Verified**.
3. *API Keys → Create API key*, with **Sending access**. Copy it (it starts `re_`); it's only shown once.
4. In the Cloudflare project: *Settings → Variables and Secrets → Add*, type *Secret*, name `RESEND_API_KEY`, and
   paste the key. Deploy again.

Email comes from `TLC Media <review@tlcmedia.cutalong.io>`. To send from somewhere else, add `MAIL_FROM` (for
example `TLC Media <review@cutalong.io>`) and verify that address's domain in Resend instead.

The signed-out page is only this sign-in. Until the key is set, it says signing in isn't switched on yet. The media
team can always sign in with the setup code.

## Notifications on their phones

Free, with nothing to set up. **Pastors have to turn them on before they can use the page**: until they have, on at
least one phone or computer, signing in shows only a **Turn on notifications** screen, and once they allow them it
goes straight on to where they were headed. (Their phone being set up is enough, so an email link opened on a
computer isn't stopped again. A browser that can't do notifications at all, such as an app's built-in one, lets them
through.) The media team gets a small optional line under their reviews instead. Set `requireNotifications: false`
in `review.config.mjs` to make it optional for pastors too.

With them on, people get a notification, like a text, when there's something to look at, a daily reminder while
it's waiting, and (for the media team) when a pastor finishes a review. Tapping one opens the review. The browser's
own push service carries them (Google's on Android and Chrome, Apple's on iPhone), signed with a key the page makes
for itself the first time.

- **Android:** works straight away in Chrome.
- **iPhone:** Apple only allows it for pages on the home screen. In Safari: *Share → Add to Home Screen*, open TLC
  Review from the home screen, sign in, and turn notifications on there. The page walks them through it.
- **Blocked by mistake:** the page says how to allow them again in the phone's settings, with a **Try again** button.

Settings shows who has notifications on. Emails still go out as well, for new reviews and finished ones.

## Daily reminders

Everyone asked who hasn't finished hears again once a day: a notification if they turned them on, otherwise an
email. Reminders go out from 9 in the morning to 8 at night in the media team's time zone (their browser tells the
page), for a week after the review was sent, and stop when they finish or the review is put away. The hours and the
week are in `review.config.mjs`.

The page sends them whenever anyone opens it. To have them go out every morning even when nobody does, add the
**reminder clock**, a tiny free Cloudflare Worker:

1. Cloudflare: *Workers & Pages → Create → Create Worker*. Name it `tlc-reminders` and press **Deploy**.
2. **Edit code**, replace everything with the contents of `reminder-clock/worker.js`, and **Deploy**.
3. Back on the Worker: *Settings → Trigger Events → Add → Cron Triggers*, choose **Every hour**, and **Add**.

## Sending texts and emails

**With nothing set up**, the page sends nothing itself. When the media team sends a review or a link, the page shows a
**Text from my phone** button for each pastor. On a phone it opens Messages with the text and the pastor's own link
already written, so the text comes from someone the pastor knows. There's an **Email** button too, and
**Copy message** for WhatsApp or anything else.

**To send automatically**, add these in *Settings → Variables and Secrets* and deploy again. Either one, or both.

| Name | What |
| --- | --- |
| `RESEND_API_KEY` | A key from [Resend](https://resend.com), for email (free; the section above says how) |
| `MAIL_FROM` | Optional: who email comes from, if not `TLC Media <review@tlcmedia.cutalong.io>` |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM` | A [Twilio](https://www.twilio.com) account and number, for texts |

With these set, sending goes out on its own (a text when texts are set up and the pastor has a mobile number,
otherwise email), and whoever sent a review hears when each pastor finishes. US
carriers only deliver Twilio texts from a number registered for A2P 10DLC, which Twilio walks you through and which
takes a few days; until then, the "Text from my phone" button works.

## Google Drive

With this set up, the review page has a **From Google Drive** button: the media team pastes the link to the
photographer's folder, sees what's in it ("214 photos and 1 video, 2.1 GB"), and brings it in. Google sends the files
to the review's storage directly, three at a time, so nothing goes through the media team's computer or their internet
connection, and Google's own thumbnails become the grid's pictures (so an iPhone's HEIC photos show in every browser).
A file that's already in the review isn't brought in twice. Files over 5 GB still come in by dragging them in.

**The way to set it up: a Google service account.** It's a Google "robot" with its own email address. You share a
folder with that address the way you'd share it with a person, and the folder stays private. Share the one folder the
photographer puts every Sunday in, and it's done once for all of them.

1. Go to [console.cloud.google.com](https://console.cloud.google.com), signed in with the church's Google account,
   and make a project (*Select a project → New project*), named for example `TLC review`.
2. In it, open *APIs & Services → Library*, find **Google Drive API**, and press *Enable*.
3. Open *IAM & Admin → Service accounts → Create service account*. Name it `tlc-review`, press *Done* (it needs no
   roles). Open it, then *Keys → Add key → Create new key → JSON*. A file downloads.
4. In the Cloudflare project: *Settings → Variables and Secrets → Add*, name `GOOGLE_SERVICE_ACCOUNT`, type *Secret*,
   and paste the whole contents of that file. Deploy again.
5. The **From Google Drive** dialog now shows the service account's address (it ends in
   `.iam.gserviceaccount.com`). In Google Drive, share the photographer's folder with it as a **Viewer**.

Keep the downloaded key file somewhere safe, or delete it once it's in Cloudflare: it reads anything shared with that
address. To stop it, delete the key in Google Cloud (*Service accounts → Keys*).

**The shorter way: an API key.** Instead of steps 3 to 5, make an API key (*APIs & Services → Credentials → Create
credentials → API key*, restricted to the Google Drive API) and add it in Cloudflare as `GOOGLE_API_KEY`. Then only
folders set to **Anyone with the link can view** can be brought in, and anyone who has that link can see the photos,
so turn the link off in Drive once they're in. With both set, the service account is tried first.

The Drive API costs nothing.

## Saving approved photos to Drive

With this set up, someone on the media team presses **Connect** on the Folders page, once, and from then on each review's
approved photos and videos go to a folder of their own in that Google account's Drive ("Sunday, December 20 approved"),
as soon as everyone asked has sent their answers. *Approved* means what the review's **Approved** tab means: everyone
asked said yes and nobody said no. If someone changes their mind later, the page puts its copy in Drive's trash, where it
can be got back for 30 days. Deleting a review leaves its Drive folder alone. Reviews finished before Drive was connected
have a **Save to Drive** button of their own.

The page asks Google for one permission, `drive.file`: it can see and change **only the files it made itself**, never
anything else in that Drive. It makes one folder, **TLC Media approved**, and puts every review's folder inside it. Move
that folder into whichever folder the church already shares, and it's shared the same way; the page still finds it.

(This is separate from bringing photos *in*. The service account above can't be used for this: Google gives those
accounts no storage of their own.)

1. In [console.cloud.google.com](https://console.cloud.google.com), use the project from the section above, or make one
   and enable the **Google Drive API** in it.
2. *Google Auth Platform → Get started*: name it `TLC Media review`, choose **External**, and give the church's email.
3. *Google Auth Platform → Audience → Publish app*. Left in *Testing*, Google ends the connection every seven days.
   `drive.file` isn't one of the permissions Google has to review an app for.
4. *Google Auth Platform → Clients → Create client → Web application*. Under **Authorized redirect URIs** add exactly
   `https://tlcmedia.cutalong.io/api/filing/back`. Create it, and keep the window with its ID and secret open.
5. In the Cloudflare project: *Settings → Variables and Secrets → Add*, twice, type *Secret*: `GOOGLE_CLIENT_ID` and
   `GOOGLE_CLIENT_SECRET`. Deploy again.
6. On the page: **Folders → Connect**, and choose the Google account the photos are kept in.

A few files are copied at a time, by whichever page is open: the last pastor's own phone starts it, and the media team's
page shows how far it's got. The reminder clock (above) finishes anything left. The files count towards that Google
account's storage. **Stop saving to Drive**, in the row's **⋯** menu, disconnects it and tells Google to forget the page.

## Claude for near-identical photos

With an Anthropic key, Claude decides which near-identical photos are repeats. A burst where a hand moved a
little or a baby wriggled counts as one moment, while people turning to each other or a new expression stay apart.
Claude also picks the frame to keep. Nothing is deleted until someone on the media team looks at the sets and
presses **Delete** (or **Upload**).

1. In the [Claude Console](https://platform.claude.com), signed in with the church's account, open *API keys* and
   create a key. Add some credit under *Billing*.
2. On the review page, open **Settings**, press **Add a key** and paste it. The page checks it with Anthropic before
   saving it. Only the media team sees Settings.

The key stays on the server, locked with the setup code in the database (change `SETUP_CODE` and it needs putting in
again), and the page never sees it once it's saved. `ANTHROPIC_API_KEY`, as a Secret in Cloudflare, works too. It's
used for two things: this, and picking the moments in a sermon ([Clips](#clips-from-a-sermon)).

For photos, the model (Claude Opus 5.5) and the instructions are fixed in `server/alike.js`. The page sends Claude the
photos' thumbnails, up to 16 shot one after another at a time, cut where the scene changes. A photo unlike the shots
on both sides of it isn't sent. That comes to roughly $1 to $4 for a Sunday of 500 to 800 photos (an estimate; the
Console shows what it really cost). If the key stops working or the credit runs out, the page says so and goes back
to comparing pixels.

## Who can see what

- Nobody has a password. A link holds a long random key; the database keeps only a hash of it. Links stop working
  after 60 days (`linkDays` in `review.config.mjs`). A phone that opened one stays signed in for 400 days after it
  was last used.
- In Settings, **Sign out everywhere** signs someone out on every device and stops every link they were sent.
  **Remove** does that and takes them off the list.
- Pastors see only the reviews they were asked to look at, after they're sent, and only their own answers and notes.
  The media team sees everything.
- Photos and videos are served only to people signed in who may see them, never cached publicly, and every page tells
  search engines to stay away. These are photos of people in the church, children among them: delete a review once
  it's posted.

## The words and names

`review.config.mjs` has the church's name (`TLC`), who messages come from (`TLC Media`), the country code for phone
numbers, how long links last, and the largest upload. The words on the page are in `public/js/`.

## Clips from a sermon

On **Clips**, paste a YouTube or Google Drive link, or choose the video, and press **Make clips**. The clips come back
underneath, in a review of their own that nobody has been sent yet.

**Full sermon** makes the whole message as well, or instead: the service cut down to the sermon, with worship,
announcements and anything off the subject taken out, as wide as it was filmed. It goes first in the review. It needs
Cutalong 0.7.7 or later; an older one leaves it waiting, and the page says to update.

Cutalong makes them, on a computer that has it. Pressing the button there once connects the two, and there's nothing
to set up. From then on, with Cutalong 0.7.8 or later, it waits without a window and starts with the computer, so a
sermon added from anywhere, a phone included, just starts. The computer has to be on and awake. An older Cutalong has
to be open. Settings shows which computers are connected and can disconnect one.

On a clip that hasn't been sent, **Ask for a change** takes plain words, like “start on the question”. Cutalong 0.7.9
or later changes the edit behind it and the new version takes its place; **Undo** puts the one before back. It has to be
the computer that made the clip, which keeps the edit for 30 days. Once it's sent, only the version it ended up as is
kept.

- Claude picks the moments, and where the sermon starts and ends, with the key in Settings, for roughly $0.50 to $1 a sermon (an estimate). The key stays here: Cutalong's questions go through this page
  (`/api/computer/claude`), and only while it has a sermon to clip or a change to make. A change is one more question
  or two to Claude.
- A connected computer can fetch the sermon it was given, put clips in that sermon's review, and hear what was
  answered about clips it made. It can't read anything else, or who said what.
- What the pastors approve, send back or disapprove, and why, goes to Cutalong, and the next sermon is picked with it
  in mind.
- A sermon's file is erased once its clips are made. One that didn't work out keeps it three days for another try.
- A Drive video has to be shared with *Anyone with the link*, and a YouTube one Public or Unlisted.

## Running it on your computer

```bash
cd review
npm run serve              # http://localhost:4400, setup code "local", kept in review/.data/
node scripts/serve.mjs --fresh --outbox   # start empty, and print texts and emails instead of sending them
```

The local server runs the same `server/app.js` on stand-ins for D1 (Node's own SQLite) and R2 (a folder). It needs
Node 22.5 or later. For Cloudflare's own runtime: `npx wrangler pages dev public --d1 DB --r2 FILES`.

## Tests

```bash
npm test             # the server: setup, links, uploads in parts, Google Drive in and out (against stand-ins), answers, cleaning up;
                     # and near-identical photos: a burst is one set, a hand lifting is not; Claude (a stand-in)
npm run test:e2e     # the whole thing in Chromium: the team on a computer, a pastor on an iPhone (needs ffmpeg)
node tests/e2e.mjs --shots shots/   # the same, saving a screenshot of each step
node tests/uploads.mjs  # 44 files on a bad connection: failed parts, lost answers, a dropout, leaving the page
```
