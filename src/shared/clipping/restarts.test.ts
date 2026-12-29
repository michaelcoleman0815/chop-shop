import { describe, expect, it } from 'vitest'
import { currentCut, currentVersion, resolveCut } from '../edit'
import { clipDoc } from './doc'
import { CLIP_PROFILES } from './profile'
import { cutsOnPauses, heardClosely, heldTooLong, restartsIn, saidAgain, wordedBy } from './restarts'

/**
 * The lines are the owner's own Sunday service, as the close hearing wrote them (docs/research/sermon-clips.md,
 * "Restarts"): what a church's editor cuts, and what he says that way on purpose.
 */

interface Said {
  text: string
  startSec: number
  endSec: number
}

/** Words a third of a second each, a twentieth apart; "|" before a word is a pause of `pauseSec`. */
function line(text: string, pauseSec = 1, at = 0): Said[] {
  let t = at
  return text.split(' ').map((raw) => {
    if (raw.startsWith('|')) t += pauseSec
    const w = { text: raw.replace(/^\|/, ''), startSec: t, endSec: t + 0.3 }
    t += 0.35
    return w
  })
}

/** The line with its struck words in brackets. */
function marked(text: string, pauseSec?: number): string {
  const words = line(text, pauseSec)
  const struck = new Set(restartsIn(words))
  return words.map((w, i) => (struck.has(i) ? `[${w.text}]` : w.text)).join(' ')
}

describe('restarts in a sermon', () => {
  it('cut a broken-off word back to where he begins again', () => {
    expect(marked('God saves people. Religion never- religion never points you to God.')).toBe(
      'God saves people. [Religion] [never-] religion never points you to God.'
    )
    expect(marked('Well, we- we just- we can’t find it, but it’s what we believe.')).toBe(
      'Well, [we-] [we] [just-] we can’t find it, but it’s what we believe.'
    )
    expect(marked('I don’t want- I don’t want what you believe.')).toBe('[I] [don’t] [want-] I don’t want what you believe.')
    expect(marked('And so he was in- in that- in that place of prayer in Gethsemane.')).toBe(
      'And so he was [in-] [in] [that-] in that place of prayer in Gethsemane.'
    )
  })

  it('cut a correction through its "or"', () => {
    expect(marked('till his blood became- or his sweat became as drops of blood.')).toBe(
      'till [his] [blood] [became-] [or] his sweat became as drops of blood.'
    )
  })

  it('cut a broken-off word alone where he goes on with something else', () => {
    expect(marked('if it was God’s will to- that she was to be healed,')).toBe('if it was God’s will [to-] that she was to be healed,')
    expect(marked('You know, there’s- there was a couple that went to church here')).toBe(
      'You know, [there’s-] there was a couple that went to church here'
    )
  })

  it('cut a broken-off word said again whole, and nothing before it', () => {
    expect(marked('I wish it- wish it would, but it- it just don’t get back up in there')).toBe(
      'I [wish] [it-] wish it would, but [it-] it just don’t get back up in there'
    )
    expect(marked('And he said he- he said it would be done')).toBe('And [he] [said] [he-] he said it would be done')
  })

  it('cut a few words said twice straight away, written with commas', () => {
    expect(marked('You ever, you ever studied that scripture where it talks about')).toBe(
      '[You] [ever,] you ever studied that scripture where it talks about'
    )
    expect(marked('So as he is, as he is present, so are we in this world.')).toBe(
      'So [as] [he] [is,] as he is present, so are we in this world.'
    )
    expect(marked('For which I am an ambassador in bond. I am, I am in bond.')).toBe(
      'For which I am an ambassador in bond. [I] [am,] I am in bond.'
    )
    expect(marked('That it’s, it’s gonna be one of those days.')).toBe('That [it’s,] it’s gonna be one of those days.')
    expect(marked('Well, we just, we can’t find it.')).toBe('Well, [we] [just,] we can’t find it.')
  })

  it('leave what he says that way on purpose', () => {
    for (const said of [
      'It says you gotta do this, this, this, this, this, and this.',
      'Well, he did. He did. And I quoted that scripture.',
      'it’s gonna be one of those days, it’s gonna be one of those days, and everything hell’s gonna break.',
      'And he was praying, and he was praying to the Father,',
      'No, no, no. I’m up, hell. You listen to me.',
      'Whatever. Whatever it is. Whatever you wanna name.',
      'never, never give up on what he said.',
      'I’m more than a conqueror. I’m fixing to read the scripture to you. I’m more than a conqueror.',
      'I said one time that that God told us to go heal the sick.',
      // The clip's last word, trailing off: nothing is said after it.
      'and try to fit it, but God-'
    ])
      expect(marked(said)).toBe(said)
  })

  it('leave a word said again after a pause, as a new thought', () => {
    expect(marked('and the, |the people came', 1)).toBe('and the, the people came')
    expect(marked('I am, |I am in bond', 2)).toBe('I am, I am in bond')
    // A phrase begun again after a breath is still a restart.
    expect(marked('Religion never, |religion never points you to God.', 0.8)).toBe(
      '[Religion] [never,] religion never points you to God.'
    )
  })
})

describe('a clip heard again closely', () => {
  // First heard as the fast hearing heard it: the restart smoothed away, a pause where it was said again.
  const first = line('Religion kills people. God saves people. Religion never |points you to God.', 1.2, 100)
  const gap = first.findIndex((w) => w.text === 'points')

  it('stands in for the words first heard when it heard nearly all of them', () => {
    const at = first[gap - 1].endSec
    const close = [
      { text: 'Amen.', startSec: 98, endSec: 98.4 },
      ...first.slice(0, gap - 1),
      { ...first[gap - 1], text: 'never-' },
      { text: 'religion', startSec: at + 0.3, endSec: at + 0.6 },
      { text: 'never', startSec: at + 0.65, endSec: at + 0.95 },
      ...first.slice(gap),
      { text: 'Yes.', startSec: first[first.length - 1].endSec + 0.2, endSec: first[first.length - 1].endSec + 0.6 }
    ]
    const heard = heardClosely(first, close)
    // Only the clip's own words: the "Amen" before it and the "Yes" after are its neighbours'.
    expect(heard?.map((w) => w.text).join(' ')).toBe(
      'Religion kills people. God saves people. Religion never- religion never points you to God.'
    )
  })

  it('keeps the pauses the first hearing had, where it runs a word on into one', () => {
    // "God." runs on through the pause after it, and so does a restart word the first hearing never had.
    const at = gap - 1
    const close = first.map((w, i) =>
      i === 4 ? { ...w, endSec: first[5].startSec - 0.01 } : i === at ? { ...w, text: 'never-', endSec: w.endSec + 3 } : w
    )
    const heard = heardClosely(first, close)!
    expect(heard[4].endSec).toBeCloseTo(first[4].endSec)
    // "never-" is not the "never" first heard: it runs as long as its letters take, and no longer.
    expect(heard[at].endSec - heard[at].startSec).toBeLessThanOrEqual(0.9)
    // The clip opens on its own first word, not the end of the sentence before.
    const before = [{ text: 'know,', startSec: first[0].startSec - 0.24, endSec: first[0].startSec - 0.02 }, ...first]
    expect(heardClosely(first, before)![0].text).toBe('Religion')
    // Nor where its first word was heard again broken off, as "there's-" for "There".
    const broken = [before[0], { ...first[0], text: 'Religion’s-' }, ...first.slice(1)]
    expect(heardClosely(first, broken)!.map((w) => w.text).slice(0, 2)).toEqual(['Religion’s-', 'kills'])
  })

  it('opens on the clip’s first word where it was first placed early, not on the sentence before', () => {
    const first = [{ text: 'So,', startSec: 10, endSec: 10.3 }, ...line('I would text this guy for weeks', 1, 10.6)]
    const close = [{ text: 'to', startSec: 9.4, endSec: 9.6 }, { text: 'follow.', startSec: 9.7, endSec: 9.95 }, { text: 'So,', startSec: 10.85, endSec: 11 }, ...line('I would text this guy for weeks', 1, 11).map((w, i) => ({ ...w, startSec: 11 + i * 0.3, endSec: 11.25 + i * 0.3 }))]
    expect(heardClosely(first, close)?.map((w) => w.text).join(' ')).toBe('So, I would text this guy for weeks')
  })

  it('ends on the clip’s last word where it is heard again half a second off, not on the word before', () => {
    const said = line('With God in the middle of it all things are possible.')
    const last = said.length - 1
    const later = said.map((w, i) => (i === last ? { ...w, startSec: w.startSec + 0.5, endSec: w.endSec + 0.5 } : w))
    const after = [...later, { text: 'Amen.', startSec: later[last].endSec + 0.4, endSec: later[last].endSec + 0.7 }]
    expect(heardClosely(said, after)!.map((w) => w.text).slice(-3)).toEqual(['things', 'are', 'possible.'])
  })

  it('opens and ends on its own words where a laugh put them more than a second off', () => {
    const first = [{ text: 'People', startSec: 50.7, endSec: 51.4 }, ...line('sit on the toilet and look at their phone for hours and he said that we would feast on.', 1, 52.5)]
    const n = first.length
    const close = [
      { text: 'honest.', startSec: 50.3, endSec: 50.6 },
      ...first.map((w, i) => (i === 0 ? { ...w, startSec: 52.1, endSec: 52.4 } : i >= n - 3 ? { ...w, startSec: w.startSec + 1.4, endSec: w.endSec + 1.4 } : w)),
      { text: 'But', startSec: first[n - 1].startSec + 1.8, endSec: first[n - 1].startSec + 2 }
    ]
    const heard = heardClosely(first, close)!.map((w) => w.text)
    expect(heard.slice(0, 2)).toEqual(['People', 'sit'])
    expect(heard.slice(-2)).toEqual(['feast', 'on.'])
  })

  it('is set aside where it heard something else, or a great deal more', () => {
    expect(heardClosely(first, line('When you get to the end of your rope, tie a knot in it and hang on.', 1, 100))).toBeNull()
    const more = line(Array(30).fill('God saves people.').join(' '), 1, 100).filter((w) => w.startSec <= 104)
    expect(heardClosely(first, more)).toBeNull()
    expect(heardClosely([], first)).toBeNull()
  })
})

describe('a phrase said twice and written once', () => {
  const at = (text: string, startSec: number, endSec: number): Said => ({ text, startSec, endSec })
  // As the owner's own sermon was heard: "deposit" was given the second "every day" and showed 0.9 s early.
  const words = [at('up', 20.7, 20.99), at('every', 21.05, 21.4), at('day,', 21.4, 21.96), at('deposit', 21.96, 23.33), at('things,', 23.41, 23.72)]
  const alone = [at('up', 20.7, 21), at('every', 21.05, 21.5), at('day,', 21.5, 21.97), at('Every', 21.97, 22.35), at('day.', 22.35, 22.89), at('deposit', 22.89, 23.23), at('things.', 23.23, 23.7)]

  it('is put back, and the word after it starts where it is said', () => {
    expect(words.map(heldTooLong)).toEqual([false, false, false, true, false])
    const again = saidAgain(words, 3, alone)!
    expect(again.map((w) => w.text)).toEqual(['every', 'day,', 'deposit'])
    expect(again.map((w) => w.startSec)).toEqual([21.96, 22.35, 22.89])
    expect(again.map((w) => w.endSec)).toEqual([22.35, 22.89, 23.33])
  })

  it('is left where the stretch by itself has it once, and never cut as a restart', () => {
    expect(saidAgain(words, 3, [...alone.slice(0, 3), ...alone.slice(5)])).toBeNull()
    expect(restartsIn([...words.slice(0, 3), ...saidAgain(words, 3, alone)!, at('things,', 23.41, 23.72), at('and', 23.8, 24), at('when', 24, 24.3)])).toEqual([])
  })
})

describe('a clip in the wording of a better hearing', () => {
  /** Words every 0.4 s from 10 s. */
  const at = (text: string, from = 10): { text: string; startSec: number; endSec: number }[] =>
    text.split(' ').map((t, i) => ({ text: t, startSec: from + i * 0.4, endSec: from + i * 0.4 + 0.35 }))
  const text = (ws: { text: string }[]): string => ws.map((w) => w.text).join(' ')

  it('takes the right words, and keeps where each was said', () => {
    const close = at('there was five or six of he was in the blind and the guy kind of beared up')
    const better = at('There was five or six of us was in the blind, and the guy kind of veered up.', 10.1)
    const out = wordedBy(close, better)
    expect(text(out)).toBe('There was five or six of us was in the blind, and the guy kind of veered up.')
    expect(out[0].startSec).toBeCloseTo(10.1)
    expect(out[1].startSec).toBeCloseTo(10.4)
    expect(out.map((w) => w.startSec)).toEqual([...out.map((w) => w.startSec)].sort((x, y) => x - y))
  })

  it('leaves out a few words only the fast hearing has, and puts in one it missed', () => {
    const close = at("I knew I didn't have a it was my second opportunity with this gentleman and I appreciate y'all having")
    const right = "I knew I didn't have a second opportunity with this gentleman and I appreciate y'all having me."
    const spread = at(right).map((w, i) => (i < 6 ? w : { ...w, startSec: w.startSec + 1.2, endSec: w.endSec + 1.2 }))
    const first = [...close, { text: 'me.', startSec: 17.6, endSec: 18 }]
    const next = { text: 'So', startSec: 18, endSec: 18.3 }
    expect(text(wordedBy(close, [...spread, next], first))).toBe(right)
  })

  it('lets in the clip’s own first word once, not the same word said just before it', () => {
    const close = [{ text: 'sunrise.', startSec: 11, endSec: 11.6 }, ...at('so it kind of struck me wrong', 12)]
    const better = [...at("Sunrise. I'm sorry.", 10.6).map((w, i) => ({ ...w, startSec: 10.6 + i * 0.12, endSec: 10.7 + i * 0.12 })), { text: 'Sunrise.', startSec: 11.1, endSec: 11.7 }, ...at('So it kind of struck me wrong.', 12)]
    expect(text(wordedBy(close, better))).toBe('Sunrise. So it kind of struck me wrong.')
  })

  it('keeps its last words where the other two agree, and its first where the better one puts it sooner', () => {
    const close = at('People sit on the toilet and he will give you revelation that you will feast on.')
    const better = at('People sit on the toilet, and he will give you revelation that you will Three stone.').map((w, i) => (i === 0 ? { ...w, startSec: 9.6 } : w))
    expect(text(wordedBy(close, better, [...close]))).toBe('People sit on the toilet, and he will give you revelation that you will feast on.')
  })

  it('takes no capital from the better hearing in the middle of a sentence, but a name’s', () => {
    const close = at('that you will feast on but God has given you more')
    expect(text(wordedBy(close, at('That you will Feast on, but God has given you more.')))).toBe('That you will feast on, but God has given you more.')
  })

  it('leaves out a word or two only the better hearing has', () => {
    const close = at('speaking in tongues I mean God the Holy Ghost moved right there')
    const better = at('Speaking in tongues, I mean, the God, the Holy Ghost moved right there.').map((w, i) => (i < 5 ? w : { ...w, startSec: w.startSec - 0.3, endSec: w.endSec - 0.3 }))
    expect(text(wordedBy(close, better))).toBe('Speaking in tongues, I mean, God, the Holy Ghost moved right there.')
  })

  it('keeps a restart the better hearing smoothed away, so it is still cut', () => {
    const close = at('and they just read their word every day, and- and I- I have come in, and I have worked')
    const smooth = close.filter((w) => !/-$/.test(w.text))
    const out = wordedBy(close, smooth)
    expect(text(out)).toBe(text(close))
    expect(restartsIn(out).map((i) => out[i].text)).toEqual(['and-', 'I-'])
  })

  it('keeps a word said short, and the words as they were where the two hardly agree', () => {
    const close = at("you're gonna be healed and it is well with you")
    const better = at("You're going to be healed, and it is well with you.")
    const out = wordedBy(close, better.map((w, i) => (i < 2 ? w : { ...w, startSec: w.startSec - 0.4, endSec: w.endSec - 0.4 })))
    expect(text(out)).toBe("You're gonna be healed, and it is well with you.")
    expect(wordedBy(close, at('something else was said here by somebody who was not even there'))).toEqual(close)
    expect(wordedBy(close, [])).toEqual(close)
  })
})

describe('a sermon clip with restarts', () => {
  const source = { path: '/service.mp4', durationSec: 1400, width: 1920, height: 1080, fps: 30, audio: null }
  const words = line(
    'Religion kills people. God saves people. Religion never- religion never points you to God. Well, we- we just- we can’t find it, but it’s what we believe. Try to fit, but God-',
    1,
    600
  )

  it('strikes them in the finished short, and keeps them in the moment as said', () => {
    const doc = clipDoc({ id: 'r', title: 'Religion', source, words, profile: CLIP_PROFILES.church, variant: 1 })
    const said = doc.versions[0].cut
    expect(said.removed).toEqual([])
    const cut = currentCut(doc)
    const struck = doc.words.filter((w) => cut.removed.includes(w.id)).map((w) => w.text)
    expect(struck).toEqual(['Religion', 'never-', 'we-', 'we', 'just-'])
    // Played, the line is the one he meant.
    const played = resolveCut(cut, doc.words, doc.sources).words.map((w) => w.text)
    expect(played.join(' ')).toContain('God saves people. religion never points you to God. Well, we can’t find it')
    // The last word, trailing off, reads as the word.
    expect(doc.words[doc.words.length - 1].text).toBe('God')
    expect(currentVersion(doc).summary).toContain('2 false starts cut')
  })

  it('leaves them where the kind of clip does not cut them', () => {
    const doc = clipDoc({ id: 'p', title: 'Religion', source, words, profile: CLIP_PROFILES.podcast })
    expect(currentCut(doc).removed).toEqual([])
  })
})


describe('a restart cut', () => {
  /** An envelope at 10 ms a frame: speech at -20 dB, the given stretches quiet at -60, and the room after it. */
  function sound(lengthSec: number, quiet: [number, number][]): { hopSec: number; db: Float32Array } {
    const db = new Float32Array(Math.round(lengthSec * 100) + 200).fill(-60)
    db.fill(-20, 0, Math.round(lengthSec * 100))
    for (const [a, b] of quiet) for (let f = Math.round(a * 100); f < Math.round(b * 100); f++) db[f] = -60
    return { hopSec: 0.01, db }
  }
  const at = (text: string, startSec: number, endSec: number): Said => ({ text, startSec, endSec })

  it('lands in the last pause before the word kept, so none of it is lost', () => {
    // "religion" is said from 0.86 s, after a pause; Whisper put it at 1.13 s, a stop inside the word at 1.12.
    const words = [at('religion-', 0.71, 1.13), at('religion', 1.13, 1.63), at('kills', 1.63, 2.1)]
    const env = sound(3, [[0.72, 0.84], [1.12, 1.14], [1.65, 1.7]])
    const cut = cutsOnPauses(words, env)
    expect(cut[1].startSec).toBeCloseTo(0.82)
    expect(cut[0].endSec).toBeCloseTo(0.82)
    // The words after are untouched.
    expect(cut[2]).toEqual(words[2])
  })

  it('leaves the cut before a restart where Whisper put it', () => {
    const words = [at('Well,', 0.9, 1.3), at('we-', 1.3, 1.55), at('we', 1.62, 1.85), at('can’t', 1.85, 2.2)]
    const cut = cutsOnPauses(words, sound(3, [[0.5, 0.88], [1.4, 1.46], [1.56, 1.61]]))
    expect(cut[0].endSec).toBe(1.3)
    expect(cut[2].startSec).toBeCloseTo(1.59)
  })

  it('never holds a long pause inside a word kept, where the tightening could not cut it', () => {
    // "will", then 1.7 s of quiet, then "to- that she was".
    const words = [at('will', 0.5, 0.8), at('to-', 2.6, 2.75), at('that', 2.75, 3.0), at('she', 3.0, 3.3)]
    const cut = cutsOnPauses(words, sound(4, [[0.85, 2.55], [2.78, 2.84]]))
    expect(cut[0].endSec).toBe(0.8)
    expect(cut[2].startSec).toBeCloseTo(2.75)
  })

  it('stays where Whisper put it with no pause in reach, and leaves a clip without restarts alone', () => {
    const words = [at('Well', 1.0, 1.3), at('we-', 1.3, 1.55), at('we', 1.55, 1.85), at('can’t', 1.85, 2.2)]
    expect(cutsOnPauses(words, sound(3, []))).toEqual(words)
    const plain = [at('we', 1.3, 1.55), at('can’t', 1.55, 2.2)]
    expect(cutsOnPauses(plain, sound(3, [[1.5, 1.6]]))).toBe(plain)
  })

  it('opens the clip in the breath before its first word, not in a stop inside it', () => {
    // "Religion" said from 0.86 s, after a breath; Whisper started it at 1.13 s, by the stop at 1.10 to 1.16.
    const words = [at('Religion', 1.13, 1.63), at('kills', 1.63, 2.1)]
    const opened = cutsOnPauses(words, sound(3, [[0.72, 0.86], [1.1, 1.16]]))
    expect(opened[0].startSec).toBeCloseTo(0.84)
    expect(opened[1]).toEqual(words[1])
    // With only the stop in reach, it opens where Whisper said.
    expect(cutsOnPauses(words, sound(3, [[0.2, 0.5], [1.1, 1.16]]))).toBe(words)
  })
})
