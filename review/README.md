# TLC Media review

A page on its own address, **tlcmedia.cutalong.io**, where the TLC pastors look at photos and videos before they go
out, and approve them.

- **The media team** drags a whole Sunday's folder into a review (hundreds of photos go up three at a time, in the
  order the camera named them), or pastes the link to the photographer's **Google Drive** folder and the page brings
  it in from Google itself. They pick which pastors should look, and send it.
- **Each pastor** gets a text or email with their own link. They tap it and they're in: no password, no app, no
  account. Their phone stays signed in after that.
- **A Sunday's photos** come as a grid, and the pastor checks the ones they approve: a tap on a photo puts a check on
  it, **Check all** checks every one (to untick the few that shouldn't go out), and the magnifier in a photo's corner
  opens it full screen, where they can swipe through and tap **Approve** or **Needs changes**. **Send my answers**
  finishes: whatever is still unchecked is not approved, and the page says how many before it sends.
- **A handful of things** (a sermon clip, a few graphics; ten or fewer, `gridAfter` in `review.config.mjs`) come one at
  a time instead, with two big answers: **Approve** or **Needs changes**.
- **For changes** a pastor can type, record a voice note, and tap the photo (or a paused video) to show the spot.
- **The media team** sees every answer and note, with pins on the picture where the pastors pointed, and can show just
  the photos that are approved by everyone asked, not approved, need changes, or haven't been answered. **Download these** saves the
  originals of what's showing into a folder (in Chrome or Edge; other browsers download them one by one). A fixed
  version goes back to the pastors for one more look.

It is separate from the Cutalong app: nothing here touches the desktop editor. A Cutalong export is just another video
to drop in.

## What it's made of

Plain HTML, CSS and JavaScript in `public/`, and Cloudflare Pages Functions for everything the page asks the server
(`functions/` hands every request to `server/app.js`). No build step and no dependencies.

| Where | What |
| --- | --- |
| Cloudflare Pages | The page and its Functions |
| Cloudflare D1 (bound as `DB`) | People, reviews, answers and notes. The tables are made on the first visit |
| Cloudflare R2 (bound as `FILES`) | The photos, videos and voice notes |

Uploads go up in 8 MB parts, so videos of several gigabytes work on Cloudflare's free plan. Each photo also gets a
screen-sized copy (about 300 KB) and a thumbnail (about 25 KB) made in the uploader's browser, so a pastor's phone
never downloads a 40 MB original: scrolling 300 thumbnails is about 7 MB.

Cloudflare's free plan allows each request 50 database queries and 10 ms of the server's own time. Every request here
stays inside that however big the review is: counting answers is done by the database, Check all, Uncheck all and
Send my answers are one statement each, and deleting a review of 300 photos takes a handful. `npm test` checks this on a 300-photo review.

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
   (*On the media team? Sign in with the setup code* on the page). Five wrong guesses and it waits 15 minutes.
6. **Give it its address.** *Custom domains → Set up a custom domain* → `tlcmedia.cutalong.io`. Cloudflare adds the
   DNS record itself because `cutalong.io` is already on the account.
7. **Deploy again** (*Deployments → Retry deployment*) so the bindings and the secret take effect.
8. **Open tlcmedia.cutalong.io**, type the setup code and your name. You're on the media team. Add the pastors on the
   People page and send each one their link.

Cloudflare's free plan covers a church's use: Pages and its Functions are free up to 100,000 requests a day, D1 is
free up to 5 GB, and R2 stores 10 GB free, then about 1.5 cents per GB a month, with no charge for downloads. Deleting a
review deletes its files, so storage stays small if the team tidies up after each Sunday.

## Signing in by text

With this set up, the page opens on **Sign in**: a pastor types their mobile number, a 6-digit code comes by text,
and they're in (most phones offer the code from the text above the keyboard, and six digits sign in by themselves).
Their phone then stays signed in. Codes only go to numbers on the People page. It uses **Twilio Verify**, which texts
from Twilio's own registered numbers, so there's no A2P 10DLC registration to wait for. It costs about 5 cents per
sign-in plus the text, and a phone that has signed in stays signed in for over a year.

1. Make an account at [twilio.com](https://www.twilio.com). A trial account only texts numbers you've confirmed
   with Twilio, so upgrade it (add credit; $20 lasts a long time here).
2. In the Twilio Console: *Verify → Services → Create new*. Friendly name: `TLC Media` (the text reads "Your TLC
   Media verification code is: …"). Turn on **SMS**, and create it. Copy its **Service SID** (it starts `VA`).
3. On the Console's home page, copy the **Account SID** (starts `AC`) and the **Auth Token**.
4. In the Cloudflare project: *Settings → Variables and Secrets*, add three, each of type *Secret*:
   `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN` and `TWILIO_VERIFY_SID`. Deploy again.

Until these are set, the page asks for the link instead. The media team can always sign in with the setup code.

## Sending texts and emails

**With nothing set up**, the page sends nothing itself. When the media team sends a review or a link, the page shows a
**Text from my phone** button for each pastor. On a phone it opens Messages with the text and the pastor's own link
already written, so the text comes from someone the pastor knows. There's an **Email** button too, and
**Copy message** for WhatsApp or anything else.

**To send automatically**, add these in *Settings → Variables and Secrets* and deploy again. Either one, or both.

| Name | What |
| --- | --- |
| `RESEND_API_KEY` | A key from [Resend](https://resend.com), for email. Verify `cutalong.io` there first |
| `MAIL_FROM` | Who email comes from, for example `TLC Media <review@cutalong.io>` |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM` | A [Twilio](https://www.twilio.com) account and number, for texts |

With these set, sending goes out on its own (a text when the pastor has a mobile number, otherwise email), a pastor who
lost the text can ask for a new link from the page, and whoever sent a review hears when each pastor finishes. US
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

## Who can see what

- Nobody has a password. A link holds a long random key; the database keeps only a hash of it. Links stop working
  after 60 days (`linkDays` in `review.config.mjs`). A phone that opened one stays signed in for 400 days after it
  was last used.
- On the People page, **Sign out everywhere** signs someone out on every device and stops every link they were sent.
  **Remove** does that and takes them off the list.
- Pastors see only the reviews they were asked to look at, after they're sent, and only their own answers and notes.
  The media team sees everything.
- Photos and videos are served only to people signed in who may see them, never cached publicly, and every page tells
  search engines to stay away. These are photos of people in the church, children among them: delete a review once
  it's posted.

## The words and names

`review.config.mjs` has the church's name (`TLC`), who messages come from (`TLC Media`), the country code for phone
numbers, how long links last, and the largest upload. The words on the page are in `public/js/`.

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
npm test             # the server: setup, links, uploads in parts, Google Drive (against a stand-in), answers, cleaning up
npm run test:e2e     # the whole thing in Chromium: the team on a computer, a pastor on an iPhone (needs ffmpeg)
node tests/e2e.mjs --shots shots/   # the same, saving a screenshot of each step
```
