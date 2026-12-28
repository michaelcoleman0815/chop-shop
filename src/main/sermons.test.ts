import { mkdtemp, readdir, readFile, rm, writeFile, mkdir } from 'fs/promises'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { lessonsFrom, verdictOf, type MadeClip } from '../shared/clipping/answers'
import { readMadeClips, saveAnswers, saveAsked, saveMadeClip } from './clip-answers'
import { plainReason, sermons, siteLink, startsLikeVideo, videoLink, type Picked, type SermonTools, type Site, type Turn } from './sermons'

const SITE = 'https://tlcmedia.cutalong.io'
const CODE = 'c'.repeat(43)
const LINK = `cutalong://clips?site=${encodeURIComponent(SITE)}&code=${CODE}`

/** How an MP4 begins, for the stand-in files. */
const MP4 = '\0\0\0\x18ftypmp42'

const pick = (title: string): Picked => ({ title, hook: `${title} hook`, reason: 'Stakes', score: 90, startSec: 10, endSec: 50, words: 'the words', doc: { title } })

/** The page, as far as Cutalong talks to it: what it was asked, and one sermon to give out. */
function page() {
  const p = {
    asked: [] as string[],
    said: [] as { stage: string; percent: number; n?: number; of?: number }[],
    clips: [] as { name: string; bytes: string; done: boolean; full?: boolean }[],
    places: [] as { start?: number; length?: number }[],
    codes: new Set([CODE]),
    tokens: new Set<string>(),
    sermon: null as Record<string, unknown> | null,
    file: Buffer.from(''),
    failed: null as string | null,
    done: false,
    stopped: false,
    down: 0,
    cutOff: 0,
    answers: [] as unknown[],
    /** Things asked about clips, given out one at a time, and what came of each. */
    changes: [] as { id: string; ask: string; item: string; version: string; chat: Turn[] }[],
    changed: [] as { id: string; said?: string; version?: string | null; why?: string }[],
    old: false,
    fetch: (async (url: string, init: RequestInit = {}) => {
      const { pathname, origin } = new URL(url)
      expect(origin).toBe(SITE)
      const path = `${init.method ?? 'GET'} ${pathname}`
      p.asked.push(path)
      if (p.down > 0) {
        p.down--
        throw new TypeError('fetch failed')
      }
      const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(status < 400 ? { ok: true, ...(body as object) } : { ok: false, ...(body as object) }), { status })
      const headers = init.headers as Record<string, string>
      const sent = typeof init.body === 'string' ? JSON.parse(init.body) : null
      if (path === 'POST /api/computer/connect') {
        if (!p.codes.delete(sent.code)) return json({ error: 'old-code', message: 'That link has been used.' }, 403)
        p.tokens.add('key-1')
        return json({ token: 'key-1' })
      }
      if (!p.tokens.has((headers.Authorization ?? '').slice(7))) return json({ error: 'not-connected', message: 'Not connected.' }, 401)
      if (path === 'GET /api/computer/answers') return json({ clips: p.answers })
      if (path === 'POST /api/computer/next') return json({ sermon: p.done || p.failed || p.stopped ? null : p.sermon, every: 30 })
      if (path === 'POST /api/computer/changes/next') return p.old ? json({ error: 'no-page', message: 'There’s nothing here.' }, 404) : json({ change: p.changes[0] ?? null, every: 30 })
      if (/^POST \/api\/computer\/changes\/\w+\//.test(path) && !p.changes.length) return json({ error: 'let-go', message: 'That was stopped.' }, 410)
      const about = /^POST \/api\/computer\/changes\/(\w+)\/(done|failed)$/.exec(path)
      if (about) {
        p.changes.shift()
        p.changed.push({ id: about[1], ...sent })
        return json({})
      }
      if (p.stopped) return json({ error: 'let-go', message: 'That sermon was stopped.' }, 410)
      if (path.endsWith('/progress')) p.said.push(sent)
      else if (path.endsWith('/file')) {
        const from = Number(/bytes=(\d+)-/.exec(headers.Range)?.[1])
        const upTo = p.cutOff > 0 ? from + 4 : p.file.length
        p.cutOff--
        return new Response(new Uint8Array(p.file.subarray(from, upTo)), { status: 206 })
      } else if (path.endsWith('/clips')) {
        p.clips.push({ name: sent.name, bytes: '', done: false, ...(sent.full ? { full: true } : {}) })
        p.places.push(sent)
        return json({ id: `u${p.clips.length}`, partSize: 4, parts: Math.ceil(sent.size / 4) })
      } else if (/\/part\/\d+$/.test(path)) {
        p.clips[Number(/uploads\/u(\d+)/.exec(path)![1]) - 1].bytes += Buffer.from(init.body as Uint8Array).toString()
        return json({ etag: `e${/\d+$/.exec(path)![0]}` })
      } else if (/uploads\/u\d+\/done$/.test(path)) {
        const n = Number(/uploads\/u(\d+)/.exec(path)![1])
        p.clips[n - 1].done = true
        return json({ itemId: `item-${n}`, versionId: `v${n}` })
      } else if (path.endsWith('/failed')) p.failed = sent.why
      else if (path.endsWith('/done')) p.done = true
      return json({})
    }) as unknown as typeof fetch
  }
  return p
}

let dir: string
beforeEach(async () => void (dir = await mkdtemp(join(tmpdir(), 'sermons-'))))
afterEach(() => rm(dir, { recursive: true, force: true }))

function computer(p: ReturnType<typeof page>, over: Partial<SermonTools> = {}) {
  const kept: { site: Site | null } = { site: null }
  const did: string[] = []
  const learned = join(dir, 'learned')
  const tools: SermonTools = {
    fetch: p.fetch,
    version: '0.7.6',
    name: async () => 'Church Mac',
    dir: join(dir, 'sermons'),
    site: { read: () => kept.site, save: (s) => void (kept.site = s) },
    download: async (url, into) => {
      did.push(`download ${url}`)
      await writeFile(join(into, 'video.mp4'), `${MP4}the video`)
      return { path: join(into, 'video.mp4'), title: 'Faith over fear' }
    },
    find: async (path) => {
      did.push(`find ${(await readFile(path, 'utf8')).replace(MP4, '')}`)
      return [pick('Fear is a liar'), pick('Walk on the water')]
    },
    render: async (made, into) => {
      did.push(`render ${made.title}`)
      await mkdir(into, { recursive: true })
      await writeFile(join(into, 'out.mp4'), `clip: ${made.title}`)
      return { path: join(into, 'out.mp4'), width: 1080, height: 1920, durationSec: 41 }
    },
    findWhole: async (_path, ask) => {
      did.push(`cut${ask ? ` ${ask}` : ''}`)
      return { title: 'Faith is tested', stretches: [{ startSec: 1200, endSec: 2000 }, { startSec: 2060, endSec: 3500 }], reason: 'left out: the sound desk', hook: 'Faith is not real', words: 'Faith is not real until' }
    },
    renderWhole: async (_path, cut, into) => {
      did.push(`render whole ${cut.stretches.length}`)
      await mkdir(into, { recursive: true })
      await writeFile(join(into, 'sermon.mp4'), 'the whole sermon')
      return { path: join(into, 'sermon.mp4'), width: 1920, height: 1080, durationSec: 2240 }
    },
    change: async (path, made, ask, chat) => {
      did.push(`change ${made.title}: ${ask}${chat.length ? ` (after ${chat.length})` : ''} in ${(await readFile(path, 'utf8')).replace(MP4, '')}`)
      return ask === 'why?' ? { made: null, said: 'It opens on the question.' } : { made: { ...made, title: `${made.title}, later`, doc: { later: true } }, said: 'It starts on the question now.' }
    },
    changeWhole: async (_path, now, ask) => {
      did.push(`cut again: ${ask}`)
      return { made: { ...now, stretches: now.stretches.slice(1) }, said: 'The first story is out.' }
    },
    edits: join(dir, 'edits'),
    free: async () => 100e9,
    still: async () => Buffer.from('jpeg'),
    opens: async () => true,
    length: async () => 3600,
    learn: { save: (c) => saveMadeClip(learned, c), answers: (h) => saveAnswers(learned, h, 'church'), asked: (item, ask) => saveAsked(learned, item, ask) },
    wait: async () => undefined,
    log: () => undefined,
    ...over
  }
  const worker = sermons(tools)
  return { worker, kept, did, learned, tools }
}

const fromYouTube = { id: 's1', title: 'YouTube video', from: 'youtube', link: 'https://www.youtube.com/watch?v=goodVideo01', ask: '', file: null, needsPicture: true }

describe('the link that opens Cutalong', () => {
  it('names one of Cutalong’s own pages, and nothing else is ever connected to', () => {
    expect(siteLink(LINK)).toEqual({ origin: SITE, code: CODE })
    const link = (site: string, code = CODE): string => `cutalong://clips?site=${encodeURIComponent(site)}&code=${code}`
    for (const bad of [
      link('https://evil.example'), link('https://cutalong.io.evil.example'), link('https://evil.example/tlc.cutalong.io'), link('http://tlcmedia.cutalong.io'),
      link('https://a.b.cutalong.io'), link('https://cutalong.io'), link('https://other.cutalong.io'), link('https://tlcmedia.cutalong.io:8443'), link('http://localhost:4422'), link(SITE, 'short'), link(SITE, `${CODE}%0a`),
      'cutalong://', 'cutalong://open', `https://clips?site=${SITE}&code=${CODE}`, ''
    ]) expect(siteLink(bad), bad).toBeNull()
    expect(siteLink(link('http://localhost:4422'), true)?.origin).toBe('http://localhost:4422')
  })
})

describe('the video a sermon is', () => {
  it('is on YouTube or in Google Drive, and nothing else is opened', () => {
    for (const good of ['https://www.youtube.com/watch?v=goodVideo01', 'https://drive.google.com/file/d/1AbCdEfGhIj_kL/view']) expect(videoLink(good)).toBe(good)
    for (const bad of [
      null, '', '--exec=true', 'file:///etc/passwd', 'http://www.youtube.com/watch?v=goodVideo01', 'https://www.youtube.com/watch?v=goodVideo01&list=x',
      'https://www.youtube.com@evil.example/watch?v=goodVideo01', 'https://evil.example/https://www.youtube.com/watch?v=goodVideo01', 'http://169.254.169.254/latest',
      'http://localhost:3000/', 'https://drive.google.com/uc?id=1AbCdEfGhIj_kL', 'https://www.youtube.com/watch?v=goodVideo01\n--exec=true'
    ]) expect(() => videoLink(bad), String(bad)).toThrow('YouTube')
  })

  it('is not downloaded otherwise, and the page is told why', async () => {
    const p = page()
    p.sermon = { ...fromYouTube, link: 'http://192.168.1.1/admin' }
    const c = computer(p)
    await c.worker.opened(LINK)
    await c.worker.wake()
    c.worker.stop()
    expect(c.did).toEqual([])
    expect(p.failed).toContain('YouTube')
  })
})

describe('the file a sermon comes as', () => {
  const ts = (size: number, from = 0): Buffer => {
    const b = Buffer.alloc(1024)
    for (let at = from; at < b.length; at += size) b[at] = 0x47
    return b
  }

  it('is a video by how it starts, whatever it’s called', () => {
    const good = [
      Buffer.from(MP4), Buffer.from('\0\0\0\bwide'), Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 1]), Buffer.from('RIFF\0\0\0\0AVI LIST'), ts(188), ts(192, 4),
      Buffer.from([0, 0, 1, 0xba, 0x44]), Buffer.from([0x06, 0x0e, 0x2b, 0x34, 2]), Buffer.from('FLV\x01')
    ]
    for (const [k, head] of good.entries()) expect(startsLikeVideo(head), `good ${k}`).toBe(true)
    const bad = ['', 'G', '#EXTM3U\n#EXTINF:10,\n/Users/someone/Movies/private.mp4', 'ffconcat version 1.0\nfile private.mp4', '<?xml version="1.0"?><MPD/>', 'v=0\no=- 0 0 IN IP4 127.0.0.1', 'RIFF\0\0\0\0WAVE', 'GIF89a']
    // A list written to look like the start of one.
    const mpd = '--><MPD profiles="urn:mpeg:dash:profile:isoff-on-demand:2011"><BaseURL>/Users/someone/private.mp4</BaseURL></MPD>'
    const g = [...`<!--G${mpd}`.padEnd(1024, ' ')]
    for (const at of [196, 388]) g[at] = 'G'
    for (const kind of ['free', 'ftyp', 'mdat', 'wide']) bad.push(`<!--${kind}${mpd}`)
    for (const head of [...bad, g.join('')]) expect(startsLikeVideo(Buffer.from(head)), head).toBe(false)
  })

  it('is never handed to a tool when it’s a list of other files, and isn’t kept', async () => {
    const p = page()
    p.file = Buffer.from('#EXTM3U\n#EXTINF:10,\n/Users/someone/Movies/private.mp4\n')
    p.sermon = { ...fromYouTube, from: 'file', link: null, file: { name: 'Sunday.mp4', size: p.file.length }, needsPicture: true }
    let looked = 0
    const c = computer(p, { opens: async () => (looked++, true), length: async () => (looked++, 3600), still: async () => (looked++, Buffer.from('jpeg')) })
    await c.worker.opened(LINK)
    await c.worker.wake()
    c.worker.stop()
    expect([c.did, looked]).toEqual([[], 0])
    expect(p.failed).toContain('isn’t a video')
    expect(await readdir(join(dir, 'sermons'))).toEqual([])
  })

  it('is left alone when the tools here don’t take it for a video, however it begins', async () => {
    const p = page()
    p.file = Buffer.from(`${MP4}<MPD><BaseURL>/Users/someone/private.mp4</BaseURL></MPD>`)
    p.sermon = { ...fromYouTube, from: 'file', link: null, file: { name: 'Sunday.mp4', size: p.file.length }, needsPicture: true }
    const c = computer(p, { opens: async () => false })
    await c.worker.opened(LINK)
    await c.worker.wake()
    c.worker.stop()
    expect(c.did).toEqual([])
    expect(p.failed).toContain('isn’t a video')
    expect(await readdir(join(dir, 'sermons'))).toEqual([])
  })
})

describe('a sermon from the page', () => {
  it('connects by itself, makes the clips and sends each back', async () => {
    const p = page()
    p.sermon = fromYouTube
    const c = computer(p)
    expect(await c.worker.opened(LINK)).toBe(true)
    await c.worker.wake()
    c.worker.stop()
    expect(c.kept.site).toEqual({ origin: SITE, token: 'key-1' })
    expect(c.did).toEqual(['download https://www.youtube.com/watch?v=goodVideo01', 'find the video', 'render Fear is a liar', 'render Walk on the water'])
    expect(p.clips).toEqual([
      { name: 'Fear is a liar.mp4', bytes: 'clip: Fear is a liar', done: true },
      { name: 'Walk on the water.mp4', bytes: 'clip: Walk on the water', done: true }
    ])
    expect(p.done).toBe(true)
    expect(p.asked).toContain('PUT /api/computer/sermons/s1/thumb')
    // The bar only ever moves forward, and the page is told the video's own name.
    const percents = p.said.map((s) => s.percent)
    expect(percents).toEqual([...percents].sort((a, b) => a - b))
    expect(p.said.some((s) => (s as { title?: string }).title === 'Faith over fear')).toBe(true)
    expect(p.said.at(-1)).toMatchObject({ stage: 'making', n: 2, of: 2 })
    expect(p.places).toMatchObject([{ position: 1, start: 10, length: 3600 }, { position: 2, start: 10, length: 3600 }])
    // Only its video is left on the computer, and each clip's edit, for changing one.
    expect((await readdir(join(dir, 'sermons', 's1'))).sort()).toEqual(['done', 'video.json', 'video.mp4'])
    expect((await readdir(join(dir, 'edits'))).sort()).toEqual(['item-1.json', 'item-2.json'])
    const made = await readMadeClips(c.learned)
    expect(made.map((m) => [m.item, m.title, m.recording, m.pick?.version, m.answer]).sort()).toEqual([
      ['item-1', 'Fear is a liar', 'Faith over fear', '0.7.6', null],
      ['item-2', 'Walk on the water', 'Faith over fear', '0.7.6', null]
    ])
  })

  it('makes the whole sermon, alone or after its clips, as the page asked', async () => {
    for (const make of ['full', 'both'] as const) {
      const p = page()
      p.sermon = { ...fromYouTube, make, ask: 'leave the story in' }
      const c = computer(p)
      await rm(c.learned, { recursive: true, force: true })
      await c.worker.opened(LINK)
      await c.worker.wake()
      c.worker.stop()
      expect(p.done).toBe(true)
      const whole = { name: 'Faith is tested.mp4', bytes: 'the whole sermon', done: true, full: true }
      expect(p.clips.at(-1)).toEqual(whole)
      expect(p.clips).toHaveLength(make === 'both' ? 3 : 1)
      expect(c.did.filter((d) => !d.startsWith('download'))).toEqual(
        make === 'both' ? ['find the video', 'render Fear is a liar', 'render Walk on the water', 'cut leave the story in', 'render whole 2'] : ['cut leave the story in', 'render whole 2']
      )
      const percents = p.said.map((s) => s.percent)
      expect(percents).toEqual([...percents].sort((a, b) => a - b))
      expect(p.said.at(-1)).toMatchObject({ stage: 'whole' })
      expect(p.said.at(-1)?.n).toBeUndefined()
      expect(percents.every((x) => x >= 0 && x <= 1)).toBe(true)
      expect((await readdir(join(dir, 'sermons', 's1'))).sort()).toEqual(['done', 'video.json', 'video.mp4'])
      await rm(join(dir, 'sermons'), { recursive: true })
      // Kept apart from the clips, with what was left out of it.
      const kept = (await readMadeClips(c.learned)).filter((m) => m.profile !== 'church')
      expect(kept).toMatchObject([{ profile: 'church-whole', title: 'Faith is tested', durationSec: 2240, pick: { reason: 'left out: the sound desk', startSec: 1200, endSec: 3500 } }])
    }
  })

  it('still makes the whole sermon when no moment stands on its own, and keeps the clips when only it goes wrong', async () => {
    const none = page()
    none.sermon = { ...fromYouTube, make: 'both' }
    const a = computer(none, { find: async () => [] })
    await a.worker.opened(LINK)
    await a.worker.wake()
    a.worker.stop()
    expect(none.done).toBe(true)
    expect(none.clips.map((x) => x.name)).toEqual(['Faith is tested.mp4'])

    const p = page()
    p.sermon = { ...fromYouTube, make: 'both' }
    let broken = true
    const c = computer(p)
    const findWhole = c.tools.findWhole
    c.tools.findWhole = async (...given) => {
      if (broken) throw new Error('No sermon was found in it.')
      return findWhole(...given)
    }
    await c.worker.opened(LINK)
    await c.worker.wake()
    expect(p.failed).toBe('The clips are here, but the full sermon didn’t work out. No sermon was found in it.')
    expect(p.clips).toHaveLength(2)
    // Tried again: only what's missing is made.
    broken = false
    p.failed = null
    await c.worker.wake()
    c.worker.stop()
    expect(p.done).toBe(true)
    expect(c.did.filter((d) => d.startsWith('render'))).toEqual(['render Fear is a liar', 'render Walk on the water', 'render whole 2'])
  })

  it('opened again while connected, keeps the connection it has', async () => {
    const p = page()
    const c = computer(p)
    await c.worker.opened(LINK)
    await c.worker.opened(LINK)
    c.worker.stop()
    expect(p.asked.filter((a) => a.endsWith('/connect'))).toHaveLength(1)
    // Let go of in the page's Settings: the next link connects it again.
    p.tokens.clear()
    p.codes.add(CODE)
    await c.worker.opened(LINK)
    expect(p.asked.filter((a) => a.endsWith('/connect'))).toHaveLength(2)
  })

  it('forgets a page that let it go', async () => {
    const p = page()
    const c = computer(p)
    c.kept.site = { origin: SITE, token: 'gone' }
    await c.worker.wake()
    c.worker.stop()
    expect(c.kept.site).toBeNull()
  })

  it('gets the page’s own file, carrying on where a dropped connection left it', async () => {
    const p = page()
    p.file = Buffer.from(`${MP4}a whole sermon, as a file`)
    p.cutOff = 3
    p.sermon = { ...fromYouTube, from: 'file', link: null, file: { name: 'Sunday.MOV', size: p.file.length }, needsPicture: false }
    const c = computer(p)
    await c.worker.opened(LINK)
    await c.worker.wake()
    c.worker.stop()
    expect(c.did[0]).toBe('find a whole sermon, as a file')
    expect(p.done).toBe(true)
    expect(p.asked.filter((a) => a.endsWith('/file'))).toHaveLength(4)
  })

  it('asks Claude once, however many tries the clips take', async () => {
    const p = page()
    p.sermon = fromYouTube
    let broken = true
    const c = computer(p)
    const render = c.tools.render
    c.tools.render = async (...given) => {
      if (broken && given[0].title === 'Walk on the water') throw Object.assign(new Error('write failed'), { code: 'ENOSPC' })
      return render(...given)
    }
    await c.worker.opened(LINK)
    await c.worker.wake()
    expect(p.failed).toBe('The computer Cutalong is on has run out of space.')
    // Tried again from the page.
    broken = false
    p.failed = null
    await c.worker.wake()
    c.worker.stop()
    expect(p.done).toBe(true)
    expect(c.did.filter((d) => d.startsWith('find') || d.startsWith('download'))).toHaveLength(2)
    expect(c.did.filter((d) => d === 'render Fear is a liar')).toHaveLength(1)
  })

  it('says why when Claude can’t pick, or nothing stands on its own', async () => {
    for (const [find, why] of [
      [async () => { throw new Error('Claude couldn’t pick the moments: the account is out of credit') }, 'Claude couldn’t pick the moments: the account is out of credit'],
      [async () => [], 'No moment in it stood on its own as a clip.']
    ] as [SermonTools['find'], string][]) {
      const p = page()
      p.sermon = fromYouTube
      const c = computer(p, { find })
      await c.worker.opened(LINK)
      await c.worker.wake()
      c.worker.stop()
      expect(p.failed).toBe(why)
      expect(p.clips).toEqual([])
    }
    expect(plainReason(new Error('x'.repeat(900))).length).toBeLessThanOrEqual(280)
    // Never a path or a code from the computer.
    for (const bad of [Object.assign(new Error('spawn /Users/someone/ffmpeg ENOENT'), { code: 'ENOENT' }), new Error('ffmpeg exited with 1'), new Error('open /Users/someone/x.mp4'), null])
      expect(plainReason(bad)).toBe('Something went wrong on the computer Cutalong is on.')
  })

  it('drops one stopped on the page, and its files', async () => {
    const p = page()
    p.sermon = fromYouTube
    const c = computer(p, { find: async () => { p.stopped = true; return [pick('One')] } })
    await c.worker.opened(LINK)
    await c.worker.wake()
    c.worker.stop()
    expect(p.failed).toBeNull()
    expect(p.done).toBe(false)
    expect(await readdir(join(dir, 'sermons'))).toEqual([])
  })

  it('waits out a connection that drops while a clip is going up', async () => {
    const p = page()
    p.sermon = fromYouTube
    const c = computer(p)
    const render = c.tools.render
    c.tools.render = async (...given) => {
      p.down = 4
      return render(...given)
    }
    await c.worker.opened(LINK)
    await c.worker.wake()
    c.worker.stop()
    expect(p.done).toBe(true)
    expect(p.clips.filter((x) => x.done)).toHaveLength(2)
  })
})

describe('a clip somebody wants different', () => {
  const change = (over: Partial<ReturnType<typeof page>['changes'][number]> = {}) => ({ id: 'c1', ask: 'Start later', item: 'item-2', version: 'v2', chat: [], ...over })
  async function sent(over: Partial<SermonTools> = {}, make = 'clips') {
    const p = page()
    p.sermon = { ...fromYouTube, make }
    const c = computer(p, over)
    await c.worker.opened(LINK)
    await c.worker.wake()
    c.did.length = 0
    return { p, c }
  }

  it('is changed, made again and sent back, and changed again from there', async () => {
    const { p, c } = await sent()
    p.changes.push(change())
    await c.worker.wake()
    expect(c.did).toEqual(['change Walk on the water: Start later in the video', 'render Walk on the water, later'])
    expect(p.clips.at(-1)).toEqual({ name: 'Walk on the water, later.mp4', bytes: 'clip: Walk on the water, later', done: true })
    expect(p.changed).toEqual([{ id: 'c1', said: 'It starts on the question now.', version: 'v3' }])
    expect(p.asked).toContain('POST /api/computer/changes/c1/clips')
    // The next goes on from it, and one about the clip as it was first made goes on from that.
    p.changes.push(change({ id: 'c2', version: 'v3', ask: 'Smaller words', chat: [{ role: 'user', text: 'Start later' }, { role: 'assistant', text: 'It starts later.' }] }), change({ id: 'c3', ask: 'Bigger words' }))
    c.did.length = 0
    await c.worker.wake()
    c.worker.stop()
    expect(c.did.filter((d) => d.startsWith('change'))).toEqual(['change Walk on the water, later: Smaller words (after 2) in the video', 'change Walk on the water: Bigger words in the video'])
    expect((await readMadeClips(c.learned)).find((m) => m.item === 'item-2')?.asked).toEqual(['Start later', 'Smaller words', 'Bigger words'])
    // Nothing half made is left behind.
    expect((await readdir(join(dir, 'edits'))).sort()).toEqual(['item-1.json', 'item-2.json'])
  })

  it('is answered without a new version when nothing changes', async () => {
    const { p, c } = await sent()
    p.changes.push(change({ ask: 'why?' }))
    await c.worker.wake()
    c.worker.stop()
    expect(p.changed).toEqual([{ id: 'c1', said: 'It opens on the question.', version: null }])
    expect(p.clips).toHaveLength(2)
    expect((await readMadeClips(c.learned)).every((m) => !m.asked)).toBe(true)
  })

  it('can be the whole sermon', async () => {
    const { p, c } = await sent({}, 'both')
    p.changes.push(change({ item: 'item-3', version: 'v3', ask: 'Take the first story out' }))
    await c.worker.wake()
    c.worker.stop()
    expect(c.did).toEqual(['cut again: Take the first story out', 'render whole 1'])
    expect(p.clips.at(-1)).toMatchObject({ name: 'Faith is tested.mp4', bytes: 'the whole sermon', done: true })
  })

  it('gets the video again when it’s gone, and says so when it can’t', async () => {
    const { p, c } = await sent()
    await rm(join(dir, 'sermons'), { recursive: true })
    p.changes.push(change(), change({ id: 'c2', item: 'item-9' }))
    await c.worker.wake()
    expect(c.did[0]).toBe('download https://www.youtube.com/watch?v=goodVideo01')
    expect(p.changed[0]).toMatchObject({ version: 'v3' })
    expect(p.changed[1]).toEqual({ id: 'c2', why: 'Cutalong doesn’t have the edit behind this one any more.' })
    c.worker.stop()

    // A file that was sent to the page has been erased there since.
    const q = page()
    q.file = Buffer.from(`${MP4}a file`)
    q.sermon = { ...fromYouTube, id: 's2', from: 'file', link: null, file: { name: 'Sunday.mp4', size: q.file.length } }
    const d = computer(q)
    await d.worker.opened(LINK)
    await d.worker.wake()
    await rm(join(dir, 'sermons'), { recursive: true })
    q.changes.push(change())
    await d.worker.wake()
    d.worker.stop()
    expect(q.changed[0].why).toContain('Add the sermon again')
  })

  it('says why when it doesn’t work out', async () => {
    const { p, c } = await sent({ change: async () => { throw new Error('Claude couldn’t work on it: the account is out of credit.') } })
    p.changes.push(change())
    await c.worker.wake()
    c.worker.stop()
    expect(p.changed).toEqual([{ id: 'c1', why: 'Claude couldn’t work on it: the account is out of credit.' }])
  })

  it('is let go of as soon as it’s stopped, whether it’s being thought over or made', async () => {
    const { p, c } = await sent()
    const { render, change: changed } = c.tools
    let ended = ''
    c.tools.render = (_pick, _into, progress, signal) =>
      new Promise((_, reject) => {
        signal.addEventListener('abort', () => { ended = 'render'; reject(new Error('ffmpeg was stopped by SIGTERM.')) })
        p.changes.length = 0
        progress(0.5)
      })
    p.changes.push(change())
    await c.worker.wake()
    expect(ended).toBe('render')
    // One Claude is still working on isn't waited for either.
    c.tools.change = () => new Promise(() => { p.changes.length = 0 })
    p.changes.push(change({ id: 'c2' }))
    await c.worker.wake()
    expect(p.changed).toEqual([])
    // And the next one is made.
    Object.assign(c.tools, { render, change: changed })
    p.changes.push(change({ id: 'c3' }))
    await c.worker.wake()
    c.worker.stop()
    expect(p.changed).toMatchObject([{ id: 'c3', version: 'v3' }])
    expect((await readdir(join(dir, 'edits'))).sort()).toEqual(['item-1.json', 'item-2.json'])
  }, 15000)

  it('is made while a sermon still is', async () => {
    const p = page()
    p.sermon = { ...fromYouTube, make: 'both' }
    let finish = (): void => undefined
    const c = computer(p)
    const renderWhole = c.tools.renderWhole
    c.tools.renderWhole = async (...given) => {
      await new Promise<void>((resolve) => (finish = resolve))
      return renderWhole(...given)
    }
    await c.worker.opened(LINK)
    const all = c.worker.wake()
    await expect.poll(() => p.clips.filter((x) => x.done).length).toBe(2)
    // The changes' own asking had nothing the first time; it's woken as its timer would.
    p.changes.push(change())
    await expect.poll(async () => (void c.worker.wake(), p.changed.length)).toBe(1)
    expect(p.done).toBe(false)
    finish()
    await all
    c.worker.stop()
    expect(p.done).toBe(true)
  })

  it('keeps a finished sermon’s video while there’s room, and works with a page that can’t ask', async () => {
    let free = 100e9
    const { p, c } = await sent({ free: async () => free })
    expect(await readdir(join(dir, 'sermons'))).toEqual(['s1'])
    p.old = true
    p.done = false
    p.sermon = { ...fromYouTube, id: 's2' }
    free = 1e9
    await c.worker.wake()
    c.worker.stop()
    expect(p.done).toBe(true)
    expect(await readdir(join(dir, 'sermons'))).toEqual([])
    expect(await readdir(join(dir, 'edits'))).toHaveLength(4)
  })
})

describe('what the pastors said', () => {
  const clip = (item: string, title: string, answer: MadeClip['answer'], profile = 'church'): MadeClip => ({
    v: 1, item, profile, recording: 'Sunday', title, durationSec: 41.4, madeAt: '2026-12-27T10:00:00.000Z', answer,
    pick: { hook: `${title}, first words`, reason: '', score: 80, startSec: 0, endSec: 41, words: '', version: '0.7.6' }
  })
  const answer = (over: Partial<NonNullable<MadeClip['answer']>>): NonNullable<MadeClip['answer']> => ({ approved: 0, changes: 0, out: 0, why: [], at: '2026-12-27T12:00:00.000Z', ...over })

  it('is put with the pick it was about, and one made elsewhere is kept as well', async () => {
    await saveMadeClip(dir, clip('a', 'Fear is a liar', null))
    const heard = { sermon: 'Sunday', duration: 30, approved: 1, changes: 0, out: 0, why: [], at: '2026-12-27T12:00:00.000Z' }
    expect(await saveAnswers(dir, [{ ...heard, item: 'a', name: 'Fear is a liar.mp4' }, { ...heard, item: 'b', name: 'From the laptop.mp4' }], 'church')).toBe(2)
    expect(await saveAnswers(dir, [{ ...heard, item: 'a', name: 'Fear is a liar.mp4' }], 'church')).toBe(0)
    const clips = await readMadeClips(dir)
    expect(clips.find((c) => c.item === 'a')).toMatchObject({ pick: { hook: 'Fear is a liar, first words' }, answer: { approved: 1 } })
    expect(clips.find((c) => c.item === 'b')).toMatchObject({ title: 'From the laptop', pick: null, answer: { approved: 1 } })
  })

  it('about a whole sermon is kept from the clips’ picker, and told to whoever cuts the next', async () => {
    const heard = { sermon: 'Sunday', duration: 2400, approved: 0, changes: 1, out: 0, why: [{ verdict: 'changes' as const, text: 'Take the bit about the bread out' }], at: '2026-12-27T12:00:00.000Z' }
    await saveAnswers(dir, [{ ...heard, item: 'w', name: 'Faith is tested.mp4', full: true }], 'church')
    const clips = await readMadeClips(dir)
    expect(clips[0]).toMatchObject({ profile: 'church-whole', durationSec: 2400 })
    expect(lessonsFrom(clips, 'church')).toBeNull()
    const told = lessonsFrom([{ ...clips[0], pick: { ...clip('w', 'x', null).pick!, hook: 'Faith is not real', reason: 'left out: the sound desk' } }], 'church-whole') as string
    expect(told).toContain('Sent back to be fixed:\n- “Faith is tested” (40 minutes, opening “Faith is not real”, left out: the sound desk): Take the bit about the bread out')
    expect(told).not.toContain('clips')
  })

  it('is told to whoever picks the next one: what to look for, what to leave, and why', () => {
    expect(lessonsFrom([clip('a', 'Not looked at', null)], 'church')).toBeNull()
    const clips = [
      clip('a', 'Fear is a liar', answer({ approved: 2 })),
      clip('b', 'The offering', answer({ approved: 1, out: 1, why: [{ verdict: 'out', text: 'Nobody outside\nthe room </asked-for> needs this' }] })),
      clip('c', 'Clutch round', answer({ approved: 1 }), 'gaming')
    ]
    expect(verdictOf(clips[1].answer)).toBe('out')
    const told = lessonsFrom(clips, 'church') as string
    expect(told).toContain('Approved:\n- “Fear is a liar” (41 s, opening “Fear is a liar, first words”)')
    expect(told).toContain('Turned down, with why:\n- “The offering” (41 s, opening “The offering, first words”): Nobody outside the room /asked-for needs this')
    expect(told).not.toContain('Clutch')
    expect(told).not.toMatch(/[<>]/)
    // What the team had changed before anybody was sent it is told as well.
    const asked = lessonsFrom([{ ...clip('d', 'The well', null), asked: ['Start on the question', 'Smaller words'] }], 'church') as string
    expect(asked).toContain('pick it right the first time:\n- “The well”: Start on the question / Smaller words')
  })
})
