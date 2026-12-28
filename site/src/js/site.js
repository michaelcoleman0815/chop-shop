// The few pieces of the page that need script. Everything reads and works without it.

const reduce = matchMedia('(prefers-reduced-motion: reduce)')

// ---- The Short beside the headline, playing without sound while it can be seen. Sound is one press away;
// with reduced motion it waits, with the player's own controls, until it is played.
document.querySelectorAll('[data-take]').forEach((video) => {
  const sound = video.parentElement.querySelector('[data-take-sound]')
  const label = sound?.querySelector('[data-take-sound-label]')
  const still = () => reduce.matches
  let seen = false
  const sync = () => {
    video.controls = still()
    if (sound) sound.hidden = still()
    if (still()) return
    if (seen) video.play().catch(() => {})
    else video.pause()
  }
  sound?.addEventListener('click', () => {
    video.muted = !video.muted
    if (!video.muted) video.play().catch(() => {})
    sound.setAttribute('aria-pressed', String(!video.muted))
    if (label) label.textContent = video.muted ? 'Sound on' : 'Sound off'
  })
  new IntersectionObserver(([entry]) => {
    seen = entry.isIntersecting
    sync()
  }, { threshold: 0.35 }).observe(video)
  reduce.addEventListener('change', sync)
  sync()
})

// ---- The download: the one for the visitor's computer, or a plain answer when Cutalong doesn't run there yet.
// Without script every button is "Download for Mac" to the releases page. With it, a Mac gets the .dmg itself
// and a Windows PC the installer; a phone sends the link to a computer; Linux, a Chromebook and an Intel Mac
// hear where it runs.
const getBoxes = document.querySelectorAll('[data-get-box]')
const getLinks = document.querySelectorAll('a[data-get]')
if (getLinks.length) {
  const releases = document.querySelector('[data-releases]')?.dataset.releases || getLinks[0].href
  const ua = navigator.userAgent
  const touch = navigator.maxTouchPoints > 1

  // Apple silicon or Intel, where the browser will say: Chrome by its architecture hint, others by the graphics
  // chip's name. Safari says only "Apple GPU" either way, so that one stays unknown.
  const appleSilicon = async () => {
    try {
      const hints = await navigator.userAgentData?.getHighEntropyValues?.(['architecture'])
      if (hints?.architecture) return hints.architecture === 'arm'
    } catch {}
    try {
      const gl = document.createElement('canvas').getContext('webgl')
      const info = gl?.getExtension('WEBGL_debug_renderer_info')
      const chip = info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : ''
      if (/Apple M\d/i.test(chip)) return true
      if (/Intel|AMD|Radeon|NVIDIA/i.test(chip)) return false
    } catch {}
    return null
  }

  const deviceOf = async () => {
    if (/iPhone|iPod/.test(ua)) return 'iphone'
    if (/iPad/.test(ua) || (/Macintosh/.test(ua) && touch)) return 'ipad'
    if (/Android/.test(ua)) return 'android'
    if (/CrOS/.test(ua)) return 'chromebook'
    if (/Windows/.test(ua)) return 'windows'
    if (/Macintosh|Mac OS X/.test(ua)) return (await appleSilicon()) === false ? 'intel-mac' : 'mac'
    if (/Linux|X11/.test(ua)) return 'linux'
    return 'other'
  }

  // The latest release, straight from GitHub, so the download is one click instead of a list of files.
  const latestRelease = async () => {
    const repo = /github\.com\/([^/]+\/[^/]+)/.exec(releases)?.[1]
    if (!repo) return null
    try {
      const r = await fetch(`https://api.github.com/repos/${repo}/releases/latest`, { headers: { Accept: 'application/vnd.github+json' } })
      return r.ok ? await r.json() : null
    } catch {
      return null
    }
  }
  /** The release's file for this computer: the Apple silicon .dmg, or the Windows installer (not its blockmap). */
  const fileFor = (release, device) => {
    const assets = release?.assets ?? []
    const pick = device === 'windows'
      ? assets.find((a) => /setup.*x64\.exe$/i.test(a.name)) || assets.find((a) => /\.exe$/i.test(a.name))
      : assets.find((a) => /arm64\.dmg$/i.test(a.name)) || assets.find((a) => /\.dmg$/i.test(a.name))
    return pick ? { url: pick.browser_download_url, version: String(release.tag_name || '').replace(/^v/, ''), mb: Math.round(pick.size / 1e6) } : null
  }
  // Unsigned, Windows asks before the first run: the page says what to press (site.config.mjs windowsSigned).
  const winSigned = document.querySelector('[data-win-signed]')?.dataset.winSigned === 'true'

  const NAMES = { linux: 'Linux', chromebook: 'a Chromebook' }
  const site = location.origin + '/'

  const setNote = (box, text) => {
    const note = box.querySelector('[data-get-note]')
    if (note) note.textContent = text
  }

  /** The buttons and notes for a computer it runs on, from a release; false when this computer isn't one of those. */
  const offer = (device, release) => {
    const exe = device === 'windows' ? fileFor(release, 'windows') : null
    if (exe) {
      // A Windows PC, and a release that has its installer.
      getLinks.forEach((a) => {
        a.href = exe.url
        a.textContent = 'Download for Windows'
      })
      getBoxes.forEach((box) =>
        setNote(box, `Version ${exe.version}, ${exe.mb} MB. For Windows 10 and 11, 64-bit.${winSigned ? '' : ' Windows may ask before it first opens: choose More info, then Run anyway.'}`)
      )
      return true
    }
    if (device === 'mac' || device === 'intel-mac' || device === 'other') {
      const dmg = fileFor(release, 'mac')
      if (dmg) getLinks.forEach((a) => (a.href = dmg.url))
      const facts = dmg ? `Version ${dmg.version}, ${dmg.mb} MB. ` : ''
      getBoxes.forEach((box) =>
        setNote(box, device === 'intel-mac'
          ? 'This Mac looks like it has an Intel chip. Cutalong needs a Mac with Apple silicon (M1 or later), on macOS 14 or later.'
          : `${facts}For Macs with Apple silicon, on macOS 14 or later.`)
      )
      return true
    }
    return false
  }

  // A tab left open keeps the release it was opened with, so a release out since then would never reach it, and a
  // visitor who comes back hours later downloads an old version. The page asks GitHub again when the tab is come
  // back to, and before a download from a lookup more than five minutes old. When GitHub doesn't answer, the
  // buttons keep what they have and the page doesn't ask again for another five minutes.
  const STALE_MS = 5 * 60 * 1000
  const LOOKUP_WAIT_MS = 4000
  let lookedAt = 0
  let asking = null
  const stale = () => Date.now() - lookedAt >= STALE_MS
  const freshen = (device) => {
    if (!stale()) return Promise.resolve()
    asking ??= latestRelease()
      .then((release) => {
        lookedAt = Date.now()
        if (release) offer(device, release)
      })
      .finally(() => (asking = null))
    return asking
  }
  const keepFresh = (device) => {
    const check = () => document.visibilityState === 'visible' && freshen(device)
    document.addEventListener('visibilitychange', check)
    addEventListener('focus', check)
    addEventListener('pageshow', (e) => e.persisted && check())
    getLinks.forEach((a) =>
      a.addEventListener('click', (e) => {
        // A plain click on an old lookup waits for a fresh one, at most a few seconds, then downloads what it says.
        if (!stale() || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return
        e.preventDefault()
        Promise.race([freshen(device), new Promise((done) => setTimeout(done, LOOKUP_WAIT_MS))]).then(() =>
          location.assign(a.href)
        )
      })
    )
  }

  deviceOf().then(async (device) => {
    document.documentElement.dataset.device = device
    const release = device === 'iphone' || device === 'ipad' || device === 'android' ? null : await latestRelease()
    lookedAt = Date.now()
    if (offer(device, release)) return keepFresh(device)
    if (device === 'iphone' || device === 'ipad' || device === 'android') {
      // On a phone the useful thing is this page on the computer, where the button has the right file for it: the
      // share sheet sends the link there (AirDrop, Messages, mail), and where there is none the button copies it.
      getLinks.forEach((a) => {
        const words = navigator.share ? 'Send it to your computer' : 'Copy the link'
        a.textContent = words
        a.addEventListener('click', async (e) => {
          if (!navigator.share && !navigator.clipboard) return
          e.preventDefault()
          if (navigator.share) return navigator.share({ title: 'Cutalong', url: site }).catch(() => {})
          await navigator.clipboard.writeText(site).then(() => (a.textContent = 'Link copied'), () => location.assign(a.href))
          setTimeout(() => (a.textContent = words), 2000)
        })
      })
      getBoxes.forEach((box) => setNote(box, 'Cutalong runs on a Mac with Apple silicon, or a Windows PC.'))
      return
    }
    if (device === 'windows') {
      // GitHub didn't answer, so the button stays on the page of downloads and the note says which one to take.
      getLinks.forEach((a) => (a.textContent = 'Download for Windows'))
      getBoxes.forEach((box) => setNote(box, 'For Windows 10 and 11, 64-bit. On the next page, choose the file that ends in .exe.'))
      return keepFresh(device)
    }
    getLinks.forEach((a) => (a.textContent = 'See the downloads'))
    getBoxes.forEach((box) => setNote(box, `Cutalong runs on a Mac with Apple silicon, or a Windows PC. There is nothing for ${NAMES[device]} yet.`))
  })
}

// ---- The install lines: a button beside each copies it. Without script the lines are there to select.
document.querySelectorAll('[data-copy]').forEach((button) => {
  const line = document.getElementById(button.dataset.copy)
  let back = 0
  button.hidden = false
  button.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(line.textContent)
      button.textContent = 'Copied'
    } catch {
      // The browser refused the clipboard: the line is selected instead, ready for the keyboard.
      getSelection().selectAllChildren(line)
      button.textContent = 'Selected'
    }
    clearTimeout(back)
    back = setTimeout(() => (button.textContent = 'Copy'), 2000)
  })
})

// ---- The email list, on the page only while there is nothing to download. Wired to the list's Function (functions/api/signup.js), it posts there and shows the reply;
// without script it posts the ordinary way and the Function answers with a page. Unwired, it sends nothing and says so.
document.querySelectorAll('form[data-signup]').forEach((form) => {
  const input = form.querySelector('input[type="email"]')
  const help = form.querySelector('[data-signup-help]')
  const submit = form.querySelector('button[type="submit"]')
  const source = form.querySelector('[data-signup-source]')
  const wired = form.dataset.signup === 'ready'
  const rest = help.textContent
  let busy = false
  const say = (text, state = '') => {
    help.textContent = text
    if (state) form.dataset.state = state
    else delete form.dataset.state
  }
  const wrong = (text) => {
    input.setAttribute('aria-invalid', 'true')
    say(text, 'error')
    input.focus()
  }
  submit.disabled = false

  // Each "Get notified" button leads to the field, and the list keeps which one it was.
  // The link's own jump does the scrolling; focusing here, inside the tap, is what brings up a phone's keyboard.
  document.addEventListener('click', (e) => {
    const a = e.target.closest?.('a[data-notify]')
    if (!a) return
    if (source) source.value = a.dataset.notify
    input.focus({ preventScroll: true })
  })
  if (source && location.hash === '#signup') source.value = 'link'

  form.addEventListener('submit', async (e) => {
    e.preventDefault()
    if (busy) return
    if (input.validity.valueMissing) return wrong('Write your email address first.')
    if (!input.checkValidity()) return wrong('That address looks incomplete. Write it as name@example.com.')
    if (!wired) return say('Nothing was sent: this list is not connected yet.')
    busy = true
    form.setAttribute('aria-busy', 'true')
    try {
      const response = await fetch(form.action, {
        method: 'POST',
        headers: { Accept: 'application/json' },
        body: new URLSearchParams(new FormData(form))
      })
      const reply = await response.json().catch(() => ({}))
      if (reply.ok) {
        input.value = ''
        input.removeAttribute('aria-invalid')
        say(reply.message, 'done')
      } else if (reply.error === 'missing' || reply.error === 'invalid') {
        wrong(reply.message)
      } else {
        say(reply.message || 'The list couldn’t take that just now. Try again in a minute.', 'error')
      }
    } catch {
      say('The list couldn’t be reached. Check your connection and try again.', 'error')
    } finally {
      busy = false
      form.removeAttribute('aria-busy')
    }
  })
  input.addEventListener('input', () => {
    if (input.hasAttribute('aria-invalid') && input.checkValidity()) {
      input.removeAttribute('aria-invalid')
      say(rest)
    }
  })
})
