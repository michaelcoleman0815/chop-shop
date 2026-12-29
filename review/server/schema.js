// The tables, made the first time the page runs on a database that doesn't have them yet, so setting up
// Cloudflare is only "make a D1 database and bind it as DB". Every statement can run again safely.

export const SCHEMA = [
  // Everyone who can open the page: the media team, who upload and see every answer, and the pastors, who review.
  `CREATE TABLE IF NOT EXISTS people (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('team', 'pastor')),
    phone TEXT,
    email TEXT,
    created_at TEXT NOT NULL,
    seen_at TEXT,
    removed_at TEXT
  )`,
  // Sign-in links. Only a hash of each is kept, so the database alone can't sign anyone in.
  `CREATE TABLE IF NOT EXISTS links (
    hash TEXT PRIMARY KEY,
    person_id TEXT NOT NULL,
    made_by TEXT,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    used_at TEXT
  )`,
  // A phone or computer that opened a link and stays signed in. Again only a hash of the cookie.
  `CREATE TABLE IF NOT EXISTS sessions (
    hash TEXT PRIMARY KEY,
    person_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    seen_at TEXT NOT NULL,
    device TEXT
  )`,
  // A review: a set of photos and videos the media team wants the pastors to look at. sermon_id is the sermon its clips were
  // sent from (clip_jobs), when they were.
  `CREATE TABLE IF NOT EXISTS requests (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL DEFAULT '',
    note TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    sent_at TEXT,
    archived_at TEXT,
    sermon_id TEXT
  )`,
  `CREATE TABLE IF NOT EXISTS reviewers (
    request_id TEXT NOT NULL,
    person_id TEXT NOT NULL,
    told_at TEXT,
    finished_at TEXT,
    PRIMARY KEY (request_id, person_id)
  )`,
  // One photo, video or file in a review. Its picture is the newest of its versions. from_sec is how far into its sermon a
  // clip starts.
  `CREATE TABLE IF NOT EXISTS items (
    id TEXT PRIMARY KEY,
    request_id TEXT NOT NULL,
    position REAL NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('photo', 'video', 'file')),
    created_at TEXT NOT NULL,
    from_sec REAL
  )`,
  `CREATE TABLE IF NOT EXISTS versions (
    id TEXT PRIMARY KEY,
    item_id TEXT NOT NULL,
    number INTEGER NOT NULL,
    name TEXT NOT NULL,
    type TEXT,
    size INTEGER,
    width INTEGER,
    height INTEGER,
    duration REAL,
    has_view INTEGER NOT NULL DEFAULT 0,
    has_thumb INTEGER NOT NULL DEFAULT 0,
    uploaded_by TEXT,
    source TEXT,
    created_at TEXT NOT NULL
  )`,
  // A file on its way up, in parts, before it becomes a version.
  `CREATE TABLE IF NOT EXISTS uploads (
    id TEXT PRIMARY KEY,
    request_id TEXT NOT NULL,
    item_id TEXT,
    version_id TEXT NOT NULL,
    r2_id TEXT NOT NULL,
    name TEXT NOT NULL,
    type TEXT,
    size INTEGER NOT NULL,
    kind TEXT NOT NULL,
    position REAL,
    has_view INTEGER NOT NULL DEFAULT 0,
    has_thumb INTEGER NOT NULL DEFAULT 0,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    from_sec REAL
  )`,
  // Uploads finished in the last day, so finishing one twice (the answer lost on a bad connection, and the
  // browser asking again) gives back the same photo instead of a second copy.
  `CREATE TABLE IF NOT EXISTS finished_uploads (id TEXT PRIMARY KEY, item_id TEXT NOT NULL, version_id TEXT NOT NULL, at TEXT NOT NULL)`,
  // RAW files the server couldn't make a picture for, and why, so the background work doesn't keep trying them.
  `CREATE TABLE IF NOT EXISTS raw_tries (version_id TEXT PRIMARY KEY, at TEXT NOT NULL, why TEXT)`,
  // A video's copy for phones, made in the media team's browser: going up (upload_id), made (made_at), or tries that
  // didn't work and why, so the page gives up after a few (MAX_PHONE_TRIES) rather than trying it on every visit.
  `CREATE TABLE IF NOT EXISTS phone_copies (
    version_id TEXT PRIMARY KEY,
    upload_id TEXT,
    size INTEGER,
    made_at TEXT,
    why TEXT,
    tries INTEGER NOT NULL DEFAULT 0,
    at TEXT NOT NULL
  )`,
  // Approved, needs changes, or not approved. `skipped`: nobody said no, it just had no answer when they sent theirs. It
  // stays out of what's approved like any other `out`, and is shown as not answered.
  `CREATE TABLE IF NOT EXISTS decisions (
    version_id TEXT NOT NULL,
    person_id TEXT NOT NULL,
    verdict TEXT NOT NULL CHECK (verdict IN ('approved', 'changes', 'out')),
    at TEXT NOT NULL,
    skipped INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (version_id, person_id)
  )`,
  // What someone said: typed, spoken, or both, and where (x and y are 0 to 1 across the picture, t is seconds).
  `CREATE TABLE IF NOT EXISTS notes (
    id TEXT PRIMARY KEY,
    version_id TEXT NOT NULL,
    person_id TEXT NOT NULL,
    text TEXT NOT NULL DEFAULT '',
    voice_type TEXT,
    voice_seconds REAL,
    x REAL,
    y REAL,
    t REAL,
    created_at TEXT NOT NULL,
    done_at TEXT
  )`,
  // Sermons to make clips from (server/clips.js): where each comes from, how far Cutalong has got, and the review its
  // clips wait in until they're sent. seen_at is when it was last heard about, by the browser sending the file or the computer clipping it.
  `CREATE TABLE IF NOT EXISTS clip_jobs (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    from_where TEXT NOT NULL CHECK (from_where IN ('youtube', 'drive', 'file')),
    link TEXT,
    file_name TEXT,
    file_size INTEGER,
    file_ready INTEGER NOT NULL DEFAULT 0,
    upload_id TEXT,
    has_thumb INTEGER NOT NULL DEFAULT 0,
    ask TEXT NOT NULL DEFAULT '',
    make TEXT NOT NULL DEFAULT 'clips',
    status TEXT NOT NULL CHECK (status IN ('uploading', 'waiting', 'working', 'done', 'failed', 'stopped')),
    stage TEXT,
    n INTEGER,
    of_n INTEGER,
    percent REAL NOT NULL DEFAULT 0,
    why TEXT,
    tries INTEGER NOT NULL DEFAULT 0,
    clips INTEGER NOT NULL DEFAULT 0,
    computer_id TEXT,
    request_id TEXT,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    seen_at TEXT,
    finished_at TEXT,
    length_sec REAL
  )`,
  // The computers with Cutalong that make them. Only a hash of each one's key is kept, as with sign-ins.
  `CREATE TABLE IF NOT EXISTS computers (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    hash TEXT NOT NULL UNIQUE,
    added_by TEXT,
    version TEXT,
    created_at TEXT NOT NULL,
    seen_at TEXT NOT NULL,
    removed_at TEXT,
    wanted_at TEXT
  )`,
  // The versions a computer still has the edit behind, so it can change them.
  `CREATE TABLE IF NOT EXISTS clip_edits (version_id TEXT PRIMARY KEY, computer_id TEXT NOT NULL, at TEXT NOT NULL)`,
  // What the team wants different about a clip nobody's been sent yet, and what came of it: the version they were
  // looking at, the one it made (none when nothing changed), and what Cutalong said, or why it didn't work.
  `CREATE TABLE IF NOT EXISTS clip_asks (
    id TEXT PRIMARY KEY,
    item_id TEXT NOT NULL,
    version_id TEXT NOT NULL,
    text TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('waiting', 'working', 'done', 'failed')),
    percent REAL NOT NULL DEFAULT 0,
    reply TEXT,
    made_version_id TEXT,
    computer_id TEXT NOT NULL,
    tries INTEGER NOT NULL DEFAULT 0,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    seen_at TEXT,
    finished_at TEXT
  )`,
  `CREATE INDEX IF NOT EXISTS clip_asks_item ON clip_asks (item_id, created_at)`,
  // Codes for connecting one: good once, for a few minutes.
  `CREATE TABLE IF NOT EXISTS computer_codes (hash TEXT PRIMARY KEY, made_by TEXT NOT NULL, expires_at TEXT NOT NULL)`,
  // Links to what's approved in a review, for someone who doesn't sign in (whoever edits the photos). Only a hash of each
  // is kept, as with the sign-in links.
  `CREATE TABLE IF NOT EXISTS shares (hash TEXT PRIMARY KEY, request_id TEXT NOT NULL, made_by TEXT NOT NULL, created_at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS shares_request ON shares (request_id)`,
  // Links to the team's own folders (Google Drive and the like), shown to everyone signed in, so nobody has to ask
  // for them again.
  `CREATE TABLE IF NOT EXISTS folders (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    url TEXT NOT NULL,
    added_by TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )`,
  // Approved photos and videos on their way to the media team's Google Drive, or there (server/filing.js). upload_url is
  // where Google takes the rest of one that's part-way; claimed_until keeps two passes off the same file.
  `CREATE TABLE IF NOT EXISTS drive_saves (
    version_id TEXT PRIMARY KEY,
    request_id TEXT NOT NULL,
    file_id TEXT,
    upload_url TEXT,
    claimed_until TEXT,
    tries INTEGER NOT NULL DEFAULT 0,
    why TEXT,
    saved_at TEXT,
    at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS drive_saves_request ON drive_saves (request_id)`,
  // Each review's folder in that Drive.
  `CREATE TABLE IF NOT EXISTS drive_folders (request_id TEXT PRIMARY KEY, folder_id TEXT, url TEXT, at TEXT NOT NULL)`,
  // Wrong setup codes, so guessing it is slow: five in fifteen minutes and it waits.
  `CREATE TABLE IF NOT EXISTS setup_tries (at TEXT NOT NULL)`,
  // Emails typed at sign-in that aren't on the list, so the list can't be found out by trying them.
  `CREATE TABLE IF NOT EXISTS login_misses (at TEXT NOT NULL)`,
  // Wrong guesses (a setup code, an email not on the list), counted per connection, so one stranger guessing
  // slows only themselves down.
  `CREATE TABLE IF NOT EXISTS guesses (kind TEXT NOT NULL, who TEXT NOT NULL, at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS guesses_kind ON guesses (kind, at)`,
  // Small things the page keeps: its key for signing phone notifications, the media team's time zone, and
  // when reminders last went out.
  `CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
  // Each phone or computer that turned on notifications, and whose it is.
  `CREATE TABLE IF NOT EXISTS push_subs (
    endpoint TEXT PRIMARY KEY,
    person_id TEXT NOT NULL,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    device TEXT,
    created_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS push_subs_person ON push_subs (person_id)`,
  // The newest sign-in code emailed to each person, as a hash, and how many were sent in the past hour.
  `CREATE TABLE IF NOT EXISTS login_codes (
    person_id TEXT PRIMARY KEY REFERENCES people (id),
    hash TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    tries INTEGER NOT NULL DEFAULT 0,
    sends INTEGER NOT NULL DEFAULT 1,
    window_at TEXT NOT NULL
  )`,
  `CREATE INDEX IF NOT EXISTS links_person ON links (person_id)`,
  `CREATE INDEX IF NOT EXISTS sessions_person ON sessions (person_id)`,
  `CREATE INDEX IF NOT EXISTS reviewers_person ON reviewers (person_id)`,
  `CREATE INDEX IF NOT EXISTS items_request ON items (request_id, position)`,
  `CREATE INDEX IF NOT EXISTS versions_item ON versions (item_id, number)`,
  `CREATE INDEX IF NOT EXISTS notes_version ON notes (version_id, created_at)`
]
