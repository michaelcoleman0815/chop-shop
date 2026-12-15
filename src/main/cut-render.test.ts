import { execFileSync, spawnSync } from 'child_process'
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { loudnessEnvelope } from './audio-envelope'
import {
  commit,
  createDoc,
  currentCut,
  resolveCut,
  wordsFromTranscript,
  DEFAULT_CAPTIONS,
  DEFAULT_TREATMENT,
  WHIP_SEC,
  whipAt,
  type EditDoc
} from '../shared/edit'
import {
  AS_BT709,
  slideExpr,
  buildRenderArgs,
  captionStyleFor,
  chunkSegments,
  frameRate,
  frameSize,
  framingX,
  inputsFor,
  pictureStopFor,
  renderCut,
  segmentsFor,
  type Beside,
  type RenderSource,
  type Segment,
  TO_RGB,
  TO_YUV,
  TO_YUVA
} from './cut-render'
import { DEFAULT_REFRAME, frameAt, planReframe } from '../shared/edit/reframe'
import { greyShare, probeMedia, sampleColour } from './inspiration/measure'
import { makeColourClip } from './test-media'

function findFfmpeg(): string | null {
  const candidates = [process.env.FFMPEG_PATH, 'ffmpeg']
  try {
    candidates.splice(1, 0, require('ffmpeg-static') as string)
  } catch {
    // Not installed in this checkout; the system one will do.
  }
  for (const bin of candidates) {
    if (!bin) continue
    if (bin !== 'ffmpeg' && !existsSync(bin)) continue
    if (spawnSync(bin, ['-version']).status === 0) return bin
  }
  return null
}

const FFMPEG = findFfmpeg()

describe('render arguments', () => {
  const seg = (over: Partial<Segment> = {}): Segment => ({
    path: '/a.mov',
    startSec: 1,
    durationSec: 2,
    hasAudio: true,
    treatment: { ...DEFAULT_TREATMENT },
    broll: null,
    ...over
  })
  const opts = {
    width: 540,
    height: 960,
    fps: 30,
    assPath: null,
    fontsDir: null,
    loudness: null,
    quality: 'preview' as const,
    outputPath: '/out.mp4'
  }

  it('plays a muted beat with none of its own sound, the next beat heard as before', () => {
    const source = { id: 's1', path: '/take.mov', durationSec: 6, width: 1920, height: 1080, fps: 30 }
    const words = wordsFromTranscript(
      ['One.', 'Two.', 'Three.'].map((text, i) => ({ text, startSec: 0.5 + i * 1.5, endSec: 1 + i * 1.5 })),
      's1'
    )
    const doc = commit(
      createDoc({ id: 'd', title: 't', source, words }),
      [
        { op: 'split', beat: 'b1', at: 'w2' },
        { op: 'treat', beats: ['b1'], set: { mute: true } }
      ],
      'Muted.'
    ).doc
    const cut = currentCut(doc)
    const segments = segmentsFor(cut, resolveCut(cut, doc.words, doc.sources), [{ ...source, hasAudio: true }])
    const of = (beat: string) => segments.filter((_, i) => resolveCut(cut, doc.words, doc.sources).pieces[i].beat === beat)
    expect(of('b1').every((s) => !s.hasAudio && s.audio === null)).toBe(true)
    expect(of('b2').every((s) => s.hasAudio)).toBe(true)
    // Its sound in the graph is silence of its length.
    const graph = buildRenderArgs(segments, opts)[buildRenderArgs(segments, opts).indexOf('-filter_complex') + 1]
    expect(graph).toContain('anullsrc=r=48000:cl=stereo')
  })

  it('cuts the voice from where its read really starts, to the sample, when the picture starts off the millisecond', () => {
    // The news Short: a cutaway's picture brought in two of the recording's frames (59.94 a second) before the
    // speaker's own cut at 2.47 s, its sound still from 2.47. The read starts on a millisecond before the picture.
    const picStart = 2.47 - 2 / 59.94
    const args = buildRenderArgs(
      [seg({ startSec: 2.47, durationSec: 2, picture: { startSec: picStart, durationSec: 2 + 2 / 59.94, outStart: 0 } })],
      opts
    )
    const at = args.indexOf('-ss')
    const seek = Number(args[at + 1])
    expect(seek).toBeLessThanOrEqual(picStart)
    // Never short of the sound's end.
    expect(seek + Number(args[at + 3])).toBeGreaterThanOrEqual(2.47 + 2 - 1e-9)
    const graph = args[args.indexOf('-filter_complex') + 1]
    const trim = /\[0:a\]atrim=start=([\d.]+):duration=([\d.]+)/.exec(graph)
    expect(trim).not.toBeNull()
    // 2.47 s of the recording, measured from the seek as written, not from where the picture asked to start.
    expect(seek + Number(trim![1])).toBeCloseTo(2.47, 6)
    expect(Number(trim![2])).toBeCloseTo(2, 6)
  })

  it('burns captions straight onto the picture tagged BT.709, or in RGB for a colour that needs it', () => {
    const direct = buildRenderArgs([seg()], { ...opts, assPath: '/w/captions.ass' })
    const graph = direct[direct.indexOf('-filter_complex') + 1]
    expect(graph).toContain(`[vcat]${AS_BT709},subtitles='/w/captions.ass'[vsub]`)
    expect(graph).not.toContain(TO_RGB)
    const rgb = buildRenderArgs([seg()], { ...opts, assPath: '/w/captions.ass', captionsInRgb: true })
    expect(rgb[rgb.indexOf('-filter_complex') + 1]).toContain(
      `[vcat]${TO_RGB},format=rgb24,subtitles='/w/captions.ass',${TO_YUV}[vsub]`
    )
  })

  it('lays the graphics the captions stay over (a page, a pop on the chest) on before the captions, the rest after', () => {
    const args = buildRenderArgs([seg()], {
      ...opts,
      assPath: '/w/captions.ass',
      under: [{ path: '/w/under/0.mov', startSec: 1 }],
      overlays: [{ path: '/w/motion/0.mov', startSec: 2 }]
    } as never)
    const graph = args[args.indexOf('-filter_complex') + 1]
    const under = graph.indexOf('[vmu0]')
    const captions = graph.indexOf('subtitles=')
    const over = graph.indexOf('[vmo0]')
    expect(under).toBeGreaterThan(-1)
    expect(under).toBeLessThan(captions)
    expect(captions).toBeLessThan(over)
    expect(args).toContain('/w/under/0.mov')
  })

  it('seeks each piece as its own input and joins them in order', () => {
    const args = buildRenderArgs([seg(), seg({ startSec: 0.5, durationSec: 1 })], opts)
    expect(args.filter((a) => a === '-i')).toHaveLength(2)
    // Read from a hair before the piece, so a frame on its very moment is kept.
    expect(args.slice(args.indexOf('-ss'), args.indexOf('-ss') + 4)).toEqual(['-ss', '0.998', '-t', '2.002'])
    const graph = args[args.indexOf('-filter_complex') + 1]
    // Picture and sound are joined as two tracks, so either can be cut on its own.
    expect(graph).toContain('[v0][v1]concat=n=2:v=1:a=0,settb=1/30[vcat]')
    expect(graph).toContain('[a0][a1]concat=n=2:v=0:a=1[acat]')
    // Each picture is cut to the frames it covers on the output clock: 2 s and 1 s at 30 fps.
    expect(graph).toContain('trim=end_frame=60,')
    expect(graph).toContain('trim=end_frame=30,')
    expect(graph).not.toContain('loudnorm')
  })

  it('keeps the speaker’s window still while the camera glides over a screen recording', () => {
    // A chat recorded wide with the speaker in a box on the right; the camera glides in on a line of the page.
    const screen = {
      everySec: 2,
      samples: [0, 2, 4].map((t) => ({ t, lines: [], window: [0.76, 0.23, 0.23, 0.55] as [number, number, number, number] }))
    }
    const source = { id: 's1', path: '/chat.mov', durationSec: 6, width: 1920, height: 1080, fps: 30, screen }
    const words = wordsFromTranscript(
      ['Starting', 'with', 'the', 'life', 'one.'].map((text, i) => ({ text, startSec: 0.5 + i * 0.4, endSec: 0.8 + i * 0.4 })),
      's1'
    )
    const doc = commit(createDoc({ id: 'c', title: 'Chat', source, words }), [
      { op: 'aspect', aspect: 'original' },
      { op: 'camera', beats: ['b1'], move: { kind: 'focus', regions: [{ at: 0, x: 0.02, y: 0.19, w: 0.6, h: 0.09 }] } }
    ] as never, 'x').doc
    const cut = currentCut(doc)
    const segments = segmentsFor(cut, resolveCut(cut, doc.words, doc.sources), doc.sources.map((x) => ({ ...x, hasAudio: true })))
    expect(segments[0].camera?.keep).toEqual([0.76, 0.23, 0.23, 0.55])
    const graph = buildRenderArgs(segments, { ...opts, width: 1920, height: 1080 })[0 + buildRenderArgs(segments, { ...opts, width: 1920, height: 1080 }).indexOf('-filter_complex') + 1]
    // The moving copy has the window filled in from the page round it; the still one is laid back where it was.
    expect(graph).toMatch(/split\[v0mv\]\[v0st\]/)
    expect(graph).toMatch(/\[v0mv\]delogo=x=\d+:y=\d+:w=\d+:h=\d+,/)
    // A hair from the frame's right side, so the strip beside it is kept still with it, out to the edge.
    expect(graph).toContain('crop=460:594:1460:248[v0k]')
    expect(graph).toContain('[v0m][v0k]overlay=x=1460:y=248,')
  })

  it('counts frames on the shared clock, so short pieces never add up to drift', () => {
    // Twelve pieces of 0.2345 s: 7.035 frames each. Rounded one by one they
    // would make 84 frames; on the shared clock they make round(84.42) = 84
    // with no piece more than half a frame off where it belongs.
    const pieces = Array.from({ length: 12 }, () => seg({ durationSec: 0.2345 }))
    const graph = buildRenderArgs(pieces, opts)[buildRenderArgs(pieces, opts).indexOf('-filter_complex') + 1]
    const frames = [...graph.matchAll(/trim=end_frame=(\d+),/g)].map((m) => Number(m[1]))
    expect(frames).toHaveLength(12)
    expect(frames.reduce((a, b) => a + b, 0)).toBe(Math.round(12 * 0.2345 * 30))
    let at = 0
    frames.forEach((n, i) => {
      at += n
      expect(Math.abs(at - (i + 1) * 0.2345 * 30)).toBeLessThanOrEqual(0.5)
    })
  })

  it('eases the sound in and out over 5 ms where it jumps, and not where one stretch carries on', () => {
    // 1 to 3 s, then 3 to 4 s (the same stretch, split for a graphic), then a cut to 10 s.
    const args = buildRenderArgs(
      [seg(), seg({ startSec: 3, durationSec: 1 }), seg({ startSec: 10, durationSec: 1 })],
      opts
    )
    const graph = args[args.indexOf('-filter_complex') + 1]
    expect(graph).toContain('asetpts=PTS-STARTPTS,afade=t=in:st=0:d=0.005000[a0]')
    expect(graph).toContain('asetpts=PTS-STARTPTS,afade=t=out:st=0.995000:d=0.005000[a1]')
    expect(graph).toContain('asetpts=PTS-STARTPTS,afade=t=in:st=0:d=0.005000,afade=t=out:st=0.995000:d=0.005000[a2]')
  })

  it('leaves the sound alone at a chunk’s edge where the stretch carries on into the next chunk', () => {
    const graphOf = (beside: Beside): string => {
      const args = buildRenderArgs([seg()], { ...opts, beside })
      return args[args.indexOf('-filter_complex') + 1]
    }
    // 1 to 3 s, with the stretch before it ending at 1 s and the one after it starting at 3 s.
    expect(graphOf({ before: seg({ startSec: 0, durationSec: 1 }), after: seg({ startSec: 3 }) })).not.toContain('afade')
    const after = graphOf({ before: seg({ startSec: 0, durationSec: 1 }), after: seg({ startSec: 8 }) })
    expect(after).toContain('asetpts=PTS-STARTPTS,afade=t=out:st=1.995000:d=0.005000[a0]')
    expect(graphOf({})).toContain('afade=t=in:st=0:d=0.005000,afade=t=out:st=1.995000:d=0.005000[a0]')
  })

  it('joins across a transition with xfade and a matching crossfade', () => {
    const args = buildRenderArgs(
      [
        seg({ durationSec: 2, outStart: 0 }),
        seg({ durationSec: 1.5, outStart: 1.6, transition: { kind: 'wipe-left', sec: 0.4 } }),
        seg({ durationSec: 1, outStart: 3.1 })
      ],
      { ...opts, fade: { inSec: 0.5, outSec: 1, color: 'white' } }
    )
    const graph = args[args.indexOf('-filter_complex') + 1]
    // The first run is one piece (60 frames); the second is the wipe's piece and the hard cut after it (45 + 30).
    // Each is told its frame rate again, which ffmpeg 7's xfade needs, and cut back to its frames, as 6.0 adds one.
    expect(graph).toContain('[v0]settb=1/30,fps=30,trim=end_frame=60[vr0]')
    expect(graph).toContain('[v1][v2]concat=n=2:v=1:a=0,settb=1/30,fps=30,trim=end_frame=75[vr1]')
    // The wipe meets the pictures for its 12 frames from 48, between the old picture before and the new one after.
    expect(graph).toContain('[vc1a0]trim=end_frame=48,setpts=PTS-STARTPTS[vc1before]')
    expect(graph).toContain(
      '[vc1a1]trim=start_frame=48:end_frame=60,setpts=PTS-STARTPTS,settb=1/30,fps=30,trim=end_frame=12[vc1under]'
    )
    expect(graph).toContain('[vc1b0]trim=end_frame=12,setpts=PTS-STARTPTS,settb=1/30,fps=30,trim=end_frame=12[vc1over]')
    expect(graph).toContain('[vc1b1]trim=start_frame=12,setpts=PTS-STARTPTS[vc1after]')
    expect(graph).toContain('[vc1under][vc1over]xfade=transition=wipeleft:duration=0.400000:offset=0,format=yuv420p[vc1meet]')
    // Stamped again by frame count, which the join reads exactly on every version.
    expect(graph).toContain('[vc1meet]setpts=N/(30*TB)[vc1meets]')
    expect(graph).toContain(
      '[vc1before][vc1meets][vc1after]concat=n=3:v=1:a=0,settb=1/30,fps=30,trim=end_frame=123[vcat]'
    )
    expect(graph).toContain('[ar0][ar1]acrossfade=d=0.400000:c1=qsin:c2=qsin[acat]')
    expect(graph).toContain('fade=t=in:st=0:d=0.500000:color=white,fade=t=out:st=3.100000:d=1.000000:color=white')
    expect(graph).toContain('afade=t=in:st=0:d=0.500000,afade=t=out:st=3.100000:d=1.000000')
  })

  it('hides a cut in a whip pan as the owner cuts one: each side moved and smeared on its own, nothing overlapping', () => {
    const args = buildRenderArgs(
      [
        seg({ durationSec: 2, outStart: 0 }),
        seg({ durationSec: 2, outStart: 2, transition: { kind: 'whip-left', sec: WHIP_SEC } })
      ],
      opts
    )
    const graph = args[args.indexOf('-filter_complex') + 1]
    // No xfade and no crossfade: the pictures meet at the cut, and the sound cuts there too.
    expect(graph).not.toContain('xfade')
    expect(graph).not.toContain('acrossfade')
    expect(graph).toContain('[ar0][ar1]concat=n=2:v=0:a=1[acat]')
    // The old picture's last four frames and the new one's first six are moved; the rest play as they are.
    expect(graph).toContain('[vw1a0]trim=end_frame=56,setpts=PTS-STARTPTS[vw1before]')
    expect(graph).toContain('[vw1b1]trim=start_frame=6,setpts=PTS-STARTPTS[vw1after]')
    // The frame before the cut has drifted 0.07 of the width left (40 of 540), smeared by how far it moves in a thirtieth of a second.
    const before = whipAt(WHIP_SEC, -1 / 30)
    expect(before.shift).toBeCloseTo(0.074, 3)
    const sigma = ((before.blur * 540) / Math.sqrt(12)).toFixed(6)
    expect(graph).toContain(`hstack=inputs=3,gblur=sigma=${sigma}:sigmaV=0,crop=540:960:${540 + Math.round(before.shift * 540)}:0[vw1o3]`)
    // The new one cuts in from the right, 0.9 of the width off, and lands 0.40 short a frame later.
    expect(graph).toContain(`crop=540:960:${540 - Math.round(0.9 * 540)}:0[vw1i0]`)
    expect(whipAt(WHIP_SEC, 1 / 30).shift).toBeCloseTo(-0.4, 2)
    expect(graph).toContain('concat=n=10:v=1:a=0,setpts=N/(30*TB)[vw1moves]')
    // Exactly as long as the two pictures end to end.
    expect(graph).toContain('[vw1before][vw1moves][vw1after]concat=n=3:v=1:a=0,settb=1/30,fps=30,trim=end_frame=120[vcat]')
  })

  it('only breaks a long cut into passes at a hard cut', () => {
    const plain = (over: Partial<Segment> = {}): Segment => seg({ durationSec: 1, ...over })
    const t = { kind: 'dissolve' as const, sec: 0.3 }
    const chunks = chunkSegments(
      [plain(), plain({ transition: t }), plain({ transition: t }), plain(), plain({ transition: t }), plain()],
      2
    )
    expect(chunks.map((c) => c.length)).toEqual([3, 2, 1])
    for (const c of chunks) expect(c[0].transition).toBeUndefined()
  })

  it('draws the look of each beat', () => {
    const graph = (s: Segment): string => {
      const args = buildRenderArgs([s], { ...opts, loudness: -14 })
      return args[args.indexOf('-filter_complex') + 1]
    }
    expect(graph(seg({ treatment: { ...DEFAULT_TREATMENT, bw: true } }))).toContain('hue=s=0')
    expect(graph(seg({ treatment: { ...DEFAULT_TREATMENT, zoom: 1.2 } }))).toContain(
      'crop=trunc(iw/1.2000/2)*2:trunc(ih/1.2000/2)*2,scale'
    )
    // From the top, keeping heads and leaving out the foot of the picture, where a stream lays its scripture.
    expect(graph(seg({ treatment: { ...DEFAULT_TREATMENT, zoom: 1.45, zoomAt: 0 } }))).toContain(
      'crop=trunc(iw/1.4500/2)*2:trunc(ih/1.4500/2)*2:x=(iw-ow)/2:y=trunc((ih-oh)*0.0000/2)*2,scale'
    )
    // A box on black: the speaker cropped to a square, following them, then set at its height in the tall frame.
    expect(graph(seg({ box: { width: 540, height: 540, y: 182 } }))).toContain('crop=540:540')
    expect(graph(seg({ box: { width: 540, height: 540, y: 182 } }))).toContain(',pad=540:960:0:182:black,')
    expect(graph(seg({ hasAudio: false }))).toContain('anullsrc=r=48000:cl=stereo')
    expect(graph(seg())).toContain('loudnorm=I=-14')
    const split = graph(
      seg({ treatment: { ...DEFAULT_TREATMENT, frame: 'split' }, broll: { path: '/b.mov', startSec: 3 } })
    )
    expect(split).toContain('vstack')
    expect(split).toContain('[1:v]')
    // The footage under the speaker, a green line along the seam (Impaulsive's stack): the speaker's half first.
    const under = graph(
      seg({
        treatment: {
          ...DEFAULT_TREATMENT,
          frame: 'split',
          broll: { path: '/b.mov', inSec: 0, muted: true, below: true, seam: '#36E05A' }
        },
        broll: { path: '/b.mov', startSec: 3 }
      })
    )
    expect(under).toMatch(/\[v0b\]\[v0t\]vstack,drawbox=x=0:y=\d+:w=\d+:h=6:color=0x36E05A:t=fill/)
    expect(split).not.toContain('drawbox')
    // A portrait take under the picture, cropped top and foot: below its head, on even rows, never past its foot.
    const head = graph(
      seg({ treatment: { ...DEFAULT_TREATMENT, frame: 'split' }, broll: { path: '/b.mov', startSec: 3 }, headTop: 0.1312 })
    )
    expect(head).toMatch(/crop=\d+:\d+:x=\(iw-\d+\)\/2:y='trunc\(min\(0\.1312\*ih,ih-\d+\)\/2\)\*2'/)
    expect(split).not.toContain('min(')
    // The head over the seam (Broll.pop): the speaker read 60 rows taller, the 644 under the seam as always, the
    // top 60 laid over the picture through the cut-out of them, from the seam at 316 up.
    const popTreatment = {
      ...DEFAULT_TREATMENT,
      frame: 'split' as const,
      broll: { path: '/b.mov', inSec: 0, muted: true, share: 0.33, pop: true }
    }
    const popSeg = (over: Partial<Segment> = {}): Segment =>
      seg({
        treatment: popTreatment,
        broll: { path: '/b.mov', startSec: 3 },
        headTop: 0.2,
        pop: { band: 60, from: 0.15, mask: '/w/pops/pop-00.mkv' },
        ...over
      })
    const popArgs = buildRenderArgs([popSeg()], opts)
    const popped = popArgs[popArgs.indexOf('-filter_complex') + 1]
    expect(popped).toContain("crop=540:704:x=(iw-540)/2:y='trunc(min(0.1500*ih,ih-704)/2)*2'")
    expect(popped).toContain('[v0tall]crop=540:644:0:60[v0b]')
    expect(popped).toContain('[v0top]crop=540:60:0:0,format=yuva420p[v0hb]')
    expect(popped).toContain('[2:v]format=gbrp,extractplanes=r,setpts=PTS-STARTPTS[v0hm]')
    expect(popped).toContain('[v0hb][v0hm]alphamerge[v0h]')
    expect(popped).toContain('[v0t][v0b]vstack[v0s]')
    expect(popped).toContain('[v0s][v0h]overlay=x=0:y=256:eof_action=pass')
    expect(popArgs).toContain('/w/pops/pop-00.mkv')
    expect(inputsFor(popSeg())).toBe(3)
    // Without its cut-out, under a punch-in, or with the speaker over the picture: under the seam, as before.
    const plain = [
      popSeg({ pop: { band: 60, from: 0.15 } }),
      popSeg({ treatment: { ...popTreatment, zoom: 1.1 } }),
      popSeg({ treatment: { ...popTreatment, broll: { ...popTreatment.broll, below: true } } })
    ]
    for (const s of plain) {
      expect(graph(s)).not.toContain('alphamerge')
      expect(inputsFor(s)).toBe(2)
    }
  })

  it('keeps a logo in its corner and captions in the brand colours', () => {
    const args = buildRenderArgs([seg()], {
      ...opts,
      logo: { path: '/brand/logo.png', corner: 'bottom-right', opacity: 0.8 }
    })
    // Read a second past the end, so the picture ends first.
    expect(args.slice(args.indexOf('/brand/logo.png') - 5, args.indexOf('/brand/logo.png') + 1)).toEqual([
      '-loop',
      '1',
      '-t',
      '3.000',
      '-i',
      '/brand/logo.png'
    ])
    const graph = args[args.indexOf('-filter_complex') + 1]
    // Drawn in RGB, it meets the picture as BT.709, and the picture leaves tagged so.
    expect(graph).toContain(`scale=76:-1,format=rgba,colorchannelmixer=aa=0.80,${TO_YUVA}[logo]`)
    expect(graph).toContain('overlay=x=main_w-overlay_w-24:y=main_h-overlay_h-24:shortest=1[vlogo]')
    expect(graph).toContain(`[vlogo]${AS_BT709}[vout]`)
    expect(args).toContain('[vout]')
    expect(args.join(' ')).toContain('-colorspace bt709 -color_primaries bt709 -color_trc bt709 -color_range tv')
    const style = captionStyleFor({ ...DEFAULT_CAPTIONS }, 1080, { text: '#FAFAFA', accent: '#FF5A36' })
    expect([style.textColor, style.activeColor]).toEqual(['#FAFAFA', '#FF5A36'])
  })

  it('sizes frames by shape and keeps frame rates standard', () => {
    expect(frameSize('vertical', { width: 1920, height: 1080 })).toEqual({ width: 1080, height: 1920 })
    expect(frameSize('vertical', { width: 1920, height: 1080 }, true)).toEqual({ width: 540, height: 960 })
    expect(frameSize('original', { width: 3840, height: 2160 })).toEqual({ width: 1920, height: 1080 })
    expect(frameRate(29.97)).toBe(30)
    expect(frameRate(59.94)).toBe(60)
    expect(frameRate(23.976)).toBe(24)
  })
})

describe('a picture ending on a cut', () => {
  const piece = { srcStart: 29.75, srcEnd: 33.499, outStart: 29.75, outEnd: 33.499 } as Parameters<typeof pictureStopFor>[0]

  it('stops short of a cut the speaker made before the recording came here, as of a camera cut', () => {
    expect(pictureStopFor(piece, { fps: 59.94, cuts: [10.277, 33.5] })).toBeCloseTo(33.4994, 6)
    expect(pictureStopFor(piece, { fps: 59.94, subject: { cuts: [33.5] } })).toBeCloseTo(33.4994, 6)
    expect(pictureStopFor(piece, { fps: 59.94, cuts: [10.277, 34] })).toBeUndefined()
    expect(pictureStopFor(piece, { fps: 59.94 })).toBeUndefined()
  })
})

describe('a crop following the speaker', () => {
  // A preacher pacing for a minute, followed punched in: a path of a couple of hundred keys, nearly all at speed.
  const hz = 4
  const x = Array.from({ length: 240 }, (_, i) => 0.59 - 0.19 * Math.cos((2 * Math.PI * i) / (4 * hz)) + 0.01 * Math.sin(i * 12.9898))
  const keys = planReframe({ hz, x }, { ...DEFAULT_REFRAME, deadzone: 0.0207, smoothing: 1, reach: 0.045 })
  const w = 608

  it('moves on the curve the preview shows, through keys at speed', () => {
    expect(keys.filter((k) => k.v).length).toBeGreaterThan(100)
    const IF = (c: number, a: number, b: number): number => (c ? a : b)
    const LT = (a: number, b: number): number => (a < b ? 1 : 0)
    const CLIP = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v))
    const js = framingX(keys, w).replace(/\bif\(/g, 'IF(').replace(/\blt\(/g, 'LT(').replace(/\bclip\(/g, 'CLIP(')
    const crop = new Function('t', 'iw', 'IF', 'LT', 'CLIP', `return ${js}`) as (
      t: number,
      iw: number,
      ...fns: [typeof IF, typeof LT, typeof CLIP]
    ) => number
    for (let t = 0; t < 60; t += 1 / 30) {
      const want = CLIP(frameAt(keys, t) * 1920 - w / 2, 0, 1920 - w)
      expect(Math.abs(crop(t, 1920, IF, LT, CLIP) - want)).toBeLessThan(0.5)
    }
  })

  it.skipIf(!FFMPEG)('is read by ffmpeg however many keys it has, where it reads no more than about 95 deep', () => {
    const dir = mkdtempSync(join(tmpdir(), 'framing-'))
    try {
      const graph = join(dir, 'graph.txt')
      writeFileSync(graph, `crop=${w}:1080:x='${framingX(keys, w)}':y=0`)
      const run = spawnSync(
        FFMPEG as string,
        ['-v', 'error', '-f', 'lavfi', '-i', 'color=c=red:s=1920x1080:d=0.2', '-filter_complex_script', graph, '-f', 'null', '-'],
        { encoding: 'utf8' }
      )
      expect(run.stderr).toBe('')
      expect(run.status).toBe(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe.skipIf(!FFMPEG)('rendering a cut', () => {
  const ffmpeg = FFMPEG as string
  let dir = ''
  let doc: EditDoc
  let sources: RenderSource[]

  beforeAll(() => {
    dir = mkdtempSync(join(tmpdir(), 'cutalong-render-'))
    const path = join(dir, 'source.mp4')
    execFileSync(ffmpeg, [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'testsrc2=size=640x360:rate=30:duration=6',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=330:sample_rate=48000:duration=6',
      '-c:v',
      'libx264',
      '-preset',
      'ultrafast',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-shortest',
      path
    ])
    const source = { id: 's1', path, durationSec: 6, width: 640, height: 360, fps: 30 }
    sources = [{ ...source, hasAudio: true }]
    // Three one-second shots, played out of order: the last second in black
    // and white, then a punched-in second, then the first second.
    doc = commit(
      createDoc({ id: 'd', title: 'Render', source, words: [] }),
      [
        { op: 'remove', beats: ['b1'] },
        { op: 'insert', to: 0, beat: { source: 's1', inSec: 5, outSec: 6, treatment: { bw: true } } },
        { op: 'insert', to: 1, beat: { source: 's1', inSec: 1, outSec: 2, treatment: { zoom: 1.2 } } },
        { op: 'insert', to: 2, beat: { source: 's1', inSec: 0, outSec: 1 } },
        { op: 'aspect', aspect: 'vertical' }
      ],
      'Out of order.'
    ).doc
  })

  afterAll(() => {
    if (dir) rmSync(dir, { recursive: true, force: true })
  })

  const check = async (out: string): Promise<void> => {
    const info = await probeMedia(ffmpeg, out)
    expect(info.width).toBe(540)
    expect(info.height).toBe(960)
    expect(info.hasAudio).toBe(true)
    expect(Math.abs(info.durationSec - 3)).toBeLessThan(0.15)
    const share = greyShare(await sampleColour(out, { ffmpeg, fps: 6 }))
    expect(share).toBeGreaterThan(0.2)
    expect(share).toBeLessThan(0.45)
  }

  it('renders beats out of order with their looks', async () => {
    const cut = currentCut(doc)
    const resolved = resolveCut(cut, doc.words, doc.sources)
    expect(resolved.durationSec).toBeCloseTo(3)
    const fractions: number[] = []
    const out = await renderCut(cut, resolved, sources, {
      ffmpeg,
      outputPath: join(dir, 'one-pass.mp4'),
      workDir: join(dir, 'work-1'),
      quality: 'preview',
      onProgress: (f) => fractions.push(f)
    })
    await check(out)
    expect(fractions[fractions.length - 1]).toBe(1)
  })

  it('renders long cuts in chunks to the same result', async () => {
    const cut = currentCut(doc)
    const out = await renderCut(cut, resolveCut(cut, doc.words, doc.sources), sources, {
      ffmpeg,
      outputPath: join(dir, 'chunked.mp4'),
      workDir: join(dir, 'work-2'),
      quality: 'preview',
      maxInputs: 1
    })
    await check(out)
  })

  it('whips between two lines that run straight into each other, the picture as long as at a hard cut', async () => {
    // Two seconds of the recording split in the middle: no footage past either side of the cut is free.
    const whipped = commit(
      createDoc({ id: 'w', title: 'Whip', source: doc.sources[0], words: [] }),
      [
        { op: 'remove', beats: ['b1'] },
        { op: 'insert', to: 0, beat: { source: 's1', inSec: 0, outSec: 1 } },
        { op: 'insert', to: 1, beat: { source: 's1', inSec: 1, outSec: 2 } },
        { op: 'transition', beats: ['b3'], kind: 'whip-left', sec: 0.3 },
        { op: 'aspect', aspect: 'vertical' }
      ],
      'Whip.'
    ).doc
    const cut = currentCut(whipped)
    const resolved = resolveCut(cut, whipped.words, whipped.sources)
    expect(resolved.durationSec).toBeCloseTo(2, 9)
    expect(resolved.transitions).toHaveLength(1)
    const out = await renderCut(cut, resolved, sources, {
      ffmpeg,
      outputPath: join(dir, 'whip.mp4'),
      workDir: join(dir, 'work-whip'),
      quality: 'preview'
    })
    const info = await probeMedia(ffmpeg, out)
    expect(Math.abs(info.durationSec - 2)).toBeLessThan(0.05)
    expect(info.hasAudio).toBe(true)
  })

  it('opens on a focus pull over the whole frame: blurred on the first frame, sharp once it is over', async () => {
    const pulled = commit(doc, [{ op: 'fade', blurInSec: 0.5 }], 'Focus pull.').doc
    const cut = currentCut(pulled)
    expect(cut.fade).toEqual({ inSec: 0, outSec: 0, color: 'black', blurInSec: 0.5 })
    const out = await renderCut(cut, resolveCut(cut, pulled.words, pulled.sources), sources, {
      ffmpeg,
      outputPath: join(dir, 'focus.mp4'),
      workDir: join(dir, 'work-focus'),
      quality: 'preview'
    })
    // How sharply the picture changes from one pixel to the next: squared, so a blurred edge counts for less.
    const detail = (t: number): number => {
      const raw = execFileSync(ffmpeg, ['-v', 'error', '-ss', String(t), '-i', out, '-frames:v', '1', '-vf', 'scale=270:480,format=gray', '-f', 'rawvideo', '-'])
      let sum = 0
      for (let y = 0; y < 480; y++) for (let x = 1; x < 270; x++) sum += (raw[y * 270 + x] - raw[y * 270 + x - 1]) ** 2
      return sum / (480 * 269)
    }
    const first = detail(0)
    // The same picture (the last second, in black and white) a second in, its blur long gone.
    const later = detail(0.8)
    expect(first).toBeLessThan(later * 0.25)
    // Coming into focus, not snapping to it: halfway through, sharper than the first frame and not yet sharp.
    const mid = detail(0.2)
    expect(mid).toBeGreaterThan(first * 1.5)
    expect(mid).toBeLessThan(later * 0.9)
    // The picture under it is the same: a frame of it past the pull matches the render without one.
    const plain = await renderCut(currentCut(doc), resolveCut(currentCut(doc), doc.words, doc.sources), sources, {
      ffmpeg,
      outputPath: join(dir, 'unpulled.mp4'),
      workDir: join(dir, 'work-unpulled'),
      quality: 'preview'
    })
    const was = execFileSync(ffmpeg, ['-v', 'error', '-ss', '0.8', '-i', plain, '-frames:v', '1', '-vf', 'scale=270:480,format=gray', '-f', 'rawvideo', '-'])
    const now = execFileSync(ffmpeg, ['-v', 'error', '-ss', '0.8', '-i', out, '-frames:v', '1', '-vf', 'scale=270:480,format=gray', '-f', 'rawvideo', '-'])
    let off = 0
    for (let i = 0; i < was.length; i++) off += Math.abs(was[i] - now[i])
    expect(off / was.length).toBeLessThan(2)
  })

  it('puts each pass on the frames the cut’s clock gives it, one that starts a hair from half a frame too', async () => {
    // Six colours, a beat of each, every cut within a thousandth of a frame of
    // half a frame, where a pass's millisecond timestamps could round either
    // way. In passes of one, every frame shows the beat the clock puts there.
    const hues: [string, number[]][] = [
      ['red', [255, 0, 0]],
      ['blue', [0, 0, 255]],
      ['lime', [0, 255, 0]],
      ['yellow', [255, 255, 0]],
      ['magenta', [255, 0, 255]],
      ['cyan', [0, 255, 255]]
    ]
    const path = makeColourClip(
      ffmpeg,
      join(dir, 'hues.mp4'),
      hues.map(([color], k) => ({ color, hz: 300 + 150 * k, sec: 1.5 }))
    )
    const source = { id: 's1', path, durationSec: 9, width: 320, height: 180, fps: 30 }
    const lengths = [1.01665, 1.03336, 0.93332, 1.03335, 1.00002, 1.1833]
    const hued = commit(
      createDoc({ id: 'h', title: 'Hues', source, words: [] }),
      [
        { op: 'remove', beats: ['b1'] },
        ...lengths.map((l, k) => ({
          op: 'insert' as const,
          to: k,
          beat: { source: 's1', inSec: 1.5 * k + 0.2, outSec: 1.5 * k + 0.2 + l }
        })),
        { op: 'aspect', aspect: 'original' },
        { op: 'loudness', lufs: null }
      ],
      'Hues.'
    ).doc
    const cut = currentCut(hued)
    const resolved = resolveCut(cut, hued.words, hued.sources)
    const halves = resolved.pieces.slice(1).map((p) => Math.abs(((p.outStart * 30) % 1) - 0.5))
    expect(Math.max(...halves)).toBeLessThan(0.002)
    const out = await renderCut(cut, resolved, [{ ...source, hasAudio: true }], {
      ffmpeg,
      outputPath: join(dir, 'hues-passes.mp4'),
      workDir: join(dir, 'work-hues'),
      quality: 'preview',
      maxInputs: 1
    })
    // Every frame as one pixel, in the order it plays.
    const frames = ['-vf', 'scale=1:1:flags=area,format=rgb24', '-fps_mode', 'passthrough', '-f', 'rawvideo', '-']
    const px = execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-i', out, ...frames], {
      maxBuffer: 1 << 20
    })
    const nearest = (i: number): number => {
      const d = hues.map(([, c]) => Math.abs(c[0] - px[i]) + Math.abs(c[1] - px[i + 1]) + Math.abs(c[2] - px[i + 2]))
      return d.indexOf(Math.min(...d))
    }
    const shown = Array.from({ length: px.length / 3 }, (_, i) => nearest(i * 3))
    const meant = Array.from({ length: Math.round(resolved.durationSec * 30) }, (_, i) =>
      resolved.pieces.findIndex((p) => i >= Math.round(p.outStart * 30) && i < Math.round(p.outEnd * 30))
    )
    expect(shown).toEqual(meant)
  })

  it('plays each frame of a recording on its own output frame, wherever in a frame its pieces meet', async () => {
    // A recording whose every frame has its own brightness, cut into pieces of it that follow on, meeting a
    // quarter, a hair under a half (as a sum of word times lands), and three quarters into a frame. A piece
    // that started in the first half of a frame used to play every frame one early: a frame ahead of its sound
    // and of graphics on the output's clock (a creator's own hard cut showed a frame before it was due).
    const path = join(dir, 'ramp.mp4')
    execFileSync(ffmpeg, [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      "nullsrc=s=64x36:r=25:d=3,geq=lum='20+2*N':cb=128:cr=128",
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=440:sample_rate=48000:duration=3',
      '-c:v',
      'libx264',
      '-qp',
      '0',
      '-pix_fmt',
      'yuv420p',
      '-c:a',
      'aac',
      '-shortest',
      path
    ])
    const source = { id: 's1', path, durationSec: 3, width: 64, height: 36, fps: 25 }
    const edges = [0, 0.93, 1.94 - 1e-10, 2.35, 2.96]
    const ramp = commit(
      createDoc({ id: 'r', title: 'Ramp', source, words: [] }),
      [
        { op: 'remove', beats: ['b1'] },
        ...edges.slice(0, -1).map((a, k) => ({ op: 'insert' as const, to: k, beat: { source: 's1', inSec: a, outSec: edges[k + 1] } })),
        { op: 'aspect', aspect: 'original' },
        { op: 'loudness', lufs: null }
      ],
      'Ramp.'
    ).doc
    const cut = currentCut(ramp)
    const resolved = resolveCut(cut, ramp.words, ramp.sources)
    expect(resolved.pieces.map((p) => p.srcStart - p.outStart).every((d) => Math.abs(d) < 1e-6)).toBe(true)
    const out = await renderCut(cut, resolved, [{ ...source, hasAudio: true }], {
      ffmpeg,
      outputPath: join(dir, 'ramp-cut.mp4'),
      workDir: join(dir, 'work-ramp'),
      quality: 'preview'
    })
    // Each frame as one grey level, matched to the recording's own frames.
    const levels = (file: string): number[] =>
      Array.from(
        execFileSync(ffmpeg, ['-hide_banner', '-loglevel', 'error', '-i', file, '-vf', 'scale=1:1:flags=area,format=gray', '-fps_mode', 'passthrough', '-f', 'rawvideo', '-'], {
          maxBuffer: 1 << 20
        })
      )
    const own = levels(path)
    const shown = levels(out).map((v) => own.reduce((best, r, k) => (Math.abs(r - v) < Math.abs(own[best] - v) ? k : best), 0))
    expect(shown).toEqual(shown.map((_, i) => i))
  })

  it('renders shots of many different files, as a vlog has, in passes of a few', async () => {
    // Nine clips of a day, a second of each.
    const clips = Array.from({ length: 9 }, (_, k) => {
      const path = join(dir, `clip-${k}.mp4`)
      execFileSync(ffmpeg, [
        '-hide_banner',
        '-loglevel',
        'error',
        '-y',
        '-i',
        sources[0].path,
        '-t',
        '1.2',
        '-vf',
        `hue=h=${k * 40}`,
        '-c:v',
        'libx264',
        '-preset',
        'ultrafast',
        '-c:a',
        'aac',
        path
      ])
      return { id: `s${k + 1}`, path, durationSec: 1.2, width: 640, height: 360, fps: 30 }
    })
    const day = commit(
      createDoc({ id: 'v', title: 'Day', sources: clips, words: [] }),
      [
        {
          op: 'remove',
          beats: currentCut(createDoc({ id: 'v', title: 'Day', sources: clips, words: [] })).beats.map((b) => b.id)
        },
        ...clips.map((c, k) => ({ op: 'insert' as const, to: k, beat: { source: c.id, inSec: 0, outSec: 1 } }))
      ],
      'The day.'
    ).doc
    const cut = currentCut(day)
    const workDir = join(dir, 'work-day')
    const out = await renderCut(
      cut,
      resolveCut(cut, day.words, day.sources),
      clips.map((c) => ({ ...c, hasAudio: true })),
      {
        ffmpeg,
        outputPath: join(dir, 'day.mp4'),
        workDir,
        quality: 'preview'
      }
    )
    const info = await probeMedia(ffmpeg, out)
    expect(Math.abs(info.durationSec - 9)).toBeLessThan(0.15)
    // Two clips a pass, and the last pass reads the five back as one.
    expect(readdirSync(workDir).filter((f) => f.startsWith('chunk-'))).toHaveLength(5)
  })

  it('renders an image as a card and as a full-frame cutaway', async () => {
    const icon = join(dir, 'icon.png')
    execFileSync(ffmpeg, [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'color=c=red:s=200x200',
      '-frames:v',
      '1',
      icon
    ])
    const broll = { path: icon, inSec: 0, muted: true }
    const withStills = commit(
      doc,
      [
        { op: 'remove', beats: currentCut(doc).beats.map((b) => b.id) },
        { op: 'insert', to: 0, beat: { source: 's1', inSec: 0, outSec: 1, treatment: { frame: 'card', broll } } },
        { op: 'insert', to: 1, beat: { source: 's1', inSec: 1, outSec: 2, treatment: { frame: 'broll', broll } } }
      ],
      'Stills.'
    ).doc
    const cut = currentCut(withStills)
    const out = await renderCut(cut, resolveCut(cut, withStills.words, withStills.sources), sources, {
      ffmpeg,
      outputPath: join(dir, 'stills.mp4'),
      workDir: join(dir, 'work-4'),
      quality: 'preview'
    })
    const info = await probeMedia(ffmpeg, out)
    expect(Math.abs(info.durationSec - 2)).toBeLessThan(0.15)
    const samples = await sampleColour(out, { ffmpeg, fps: 4 })
    // The card is mostly Cutalong's light ground; the cutaway is all red.
    expect(samples[0].luma).toBeGreaterThan(150)
    expect(samples[samples.length - 1].luma).toBeLessThan(110)
    expect(samples[samples.length - 1].sat).toBeGreaterThan(40)
  })

  it('punches in by amounts that do not divide the frame evenly, as /shorts does', async () => {
    // 1.12 crops a 540x960 frame to 482x856, which is not quite 9:16; scaled back
    // up, its pixels are a hair off square, and the join refused the mix.
    const punched = commit(
      createDoc({ id: 'p', title: 'Punch', source: doc.sources[0], words: [] }),
      [
        { op: 'remove', beats: ['b1'] },
        { op: 'insert', to: 0, beat: { source: 's1', inSec: 0, outSec: 1 } },
        { op: 'insert', to: 1, beat: { source: 's1', inSec: 1, outSec: 2, treatment: { zoom: 1.12 } } },
        { op: 'insert', to: 2, beat: { source: 's1', inSec: 2, outSec: 3, treatment: { zoom: 1.08 } } },
        { op: 'aspect', aspect: 'vertical' }
      ],
      'Punched.'
    ).doc
    const cut = currentCut(punched)
    for (const quality of ['preview', 'final'] as const) {
      const out = await renderCut(cut, resolveCut(cut, punched.words, punched.sources), sources, {
        ffmpeg,
        outputPath: join(dir, `punch-${quality}.mp4`),
        workDir: join(dir, `work-punch-${quality}`),
        quality
      })
      expect(Math.abs((await probeMedia(ffmpeg, out)).durationSec - 3)).toBeLessThan(0.15)
    }
  })

  it('exports a recording with no sound at the usual loudness target, in one pass or in chunks', async () => {
    const mute = [{ ...sources[0], hasAudio: false }]
    const cut = currentCut(doc)
    expect(cut.loudness).not.toBeNull()
    for (const maxInputs of [Infinity, 1]) {
      const name = maxInputs === 1 ? 'chunked' : 'whole'
      const out = await renderCut(cut, resolveCut(cut, doc.words, doc.sources), mute, {
        ffmpeg,
        outputPath: join(dir, `mute-${name}.mp4`),
        workDir: join(dir, `work-mute-${name}`),
        quality: 'final',
        maxInputs
      })
      const info = await probeMedia(ffmpeg, out)
      expect(Math.abs(info.durationSec - 3)).toBeLessThan(0.15)
      expect(info.hasAudio).toBe(true)
    }
  })

  it('plays the better sound from another recording, lined up under the picture', async () => {
    // Two seconds of silence, then a tone. The picture starts one second into
    // it, so the first second of the export is quiet and the second is not,
    // where the camera's own sound is a tone all the way through.
    const voice = join(dir, 'voice.wav')
    execFileSync(ffmpeg, [
      '-hide_banner',
      '-loglevel',
      'error',
      '-y',
      '-f',
      'lavfi',
      '-i',
      'anullsrc=r=48000:cl=mono:d=2',
      '-f',
      'lavfi',
      '-i',
      'sine=frequency=880:sample_rate=48000:duration=4',
      '-filter_complex',
      '[0:a][1:a]concat=n=2:v=0:a=1[a]',
      '-map',
      '[a]',
      voice
    ])
    const lined = { ...doc.sources[0], audio: { path: voice, offsetSec: 1 } }
    const two = commit(
      createDoc({ id: 'x', title: 'Lined', source: lined, words: [] }),
      [
        { op: 'remove', beats: ['b1'] },
        { op: 'insert', to: 0, beat: { source: 's1', inSec: 0, outSec: 2 } }
      ],
      'Two seconds.'
    ).doc
    const cut = currentCut(two)
    const out = await renderCut(cut, resolveCut(cut, two.words, two.sources), [{ ...lined, hasAudio: true }], {
      ffmpeg,
      outputPath: join(dir, 'lined.mp4'),
      workDir: join(dir, 'work-lined'),
      quality: 'preview'
    })
    const env = await loudnessEnvelope(ffmpeg, out)
    const mean = (from: number, to: number): number => {
      const part = Array.from(env.db).slice(Math.round(from / env.hopSec), Math.round(to / env.hopSec))
      return part.reduce((n, v) => n + v, 0) / part.length
    }
    expect(mean(0.1, 0.85)).toBeLessThan(-60)
    expect(mean(1.15, 1.9)).toBeGreaterThan(-30)
  })

  it('burns in captions from the words', async () => {
    const words = wordsFromTranscript(
      [
        { text: 'Cut', startSec: 0.1, endSec: 0.4 },
        { text: 'along', startSec: 0.45, endSec: 0.8 },
        { text: 'with', startSec: 1.1, endSec: 1.3 },
        { text: 'this.', startSec: 1.35, endSec: 1.8 }
      ],
      's1'
    )
    const spoken = createDoc({ id: 'c', title: 'Captions', source: doc.sources[0], words })
    // A wide recording starts without captions: these are asked for.
    const cut = { ...currentCut(spoken), captions: { ...currentCut(spoken).captions, on: true } }
    const out = await renderCut(cut, resolveCut(cut, spoken.words, spoken.sources), sources, {
      ffmpeg,
      outputPath: join(dir, 'captions.mp4'),
      workDir: join(dir, 'work-3'),
      quality: 'preview'
    })
    expect(existsSync(join(dir, 'work-3', 'captions.ass'))).toBe(true)
    expect((await probeMedia(ffmpeg, out)).durationSec).toBeGreaterThan(1.5)
  })
})

describe('a split sliding over the speaker', () => {
  it('slides on the output’s clock, where the segment’s first frame falls in its piece, as its strip’s card does', () => {
    // Started 3.3 ms into its piece on a 60 fps grid: 0.4 s before the end of a 2 s piece is t = 1.6 - 0.0033.
    const late = slideExpr({ in: 0, out: 0.4 }, 2, 0.003333)
    expect(late).toContain('if(gt((t+0.003333),1.600000)')
    expect(late).toContain('(2.000000-(t+0.003333))/0.400000')
    expect(slideExpr({ in: 0.4, out: 0 }, 2, -0.002)).toContain('if(lt((t-0.002000),0.400000)')
    expect(slideExpr({ in: 0.4, out: 0 }, 2)).toContain('if(lt(t,0.400000)')
  })
})
