import { z } from 'zod'
import { TECH_CAPTION_LOOKS } from '../shared/caption-presets'
import { scopeLine } from '../shared/scopes/maths'
import { screenLine } from '../shared/screen'
import { talkLines, talkStretches } from '../shared/plan-talk'
import { faceLine, facesThrough } from '../shared/faces'
import { FONT_FAMILIES } from '../shared/motion/fonts'
import { designSize } from '../shared/motion/theme'
import { designedOp, type DesignOp } from './plan-design'
import { soundsLines, type OwnSound, type PlannedSound } from '../shared/sounds'
import {
  CAMERA_KINDS,
  type CameraKind,
  currentCut,
  currentVersion,
  describeLook,
  gridLine,
  FILL_MODES,
  fillMode,
  indexWords,
  nextBeatId,
  ANGLE_LAYOUTS,
  LOOK_SETTINGS,
  NAMED_LOOKS,
  plannedGrid,
  noteBeats,
  rangeTimes,
  resolveCut,
  SFX_KINDS,
  sfxName,
  ALL_TRANSITION_KINDS,
  shownTransition,
  KEY_LOOKS,
  type EditDoc,
  type Note,
  type Sfx
} from '../shared/edit'
import { chaptersOf, clock, describeCamera, describeSpeed, seconds } from '../shared/presets'
import { drawsCaptions, graphicsGuide, graphicsLines, template, templates } from '../shared/motion'
import { FX_PLANNER_OPS, fromFxPlannerOp, fxGuide, fxLines } from '../shared/fx/planner'
import { TRACK_PLANNER_OPS, fromTrackPlannerOp, tracksGuide, tracksLines } from '../shared/tracks/planner'
import { COMPOSITING_PLANNER_OPS } from '../shared/tracks/compositing-planner'
import { FAMILY_GUIDES, familyGuides, familyIndex } from './planner-guides'
import { MIX_PLANNER_OPS, fromMixPlannerOp, mixLines, wantsMix } from '../shared/mix/planner'
import { searchIcons } from '../shared/assets'
import { lineName, takeState, takesOf } from '../shared/raw/plan'
import { renderPovs } from '../shared/pov/choose'
import { ordinal } from '../shared/raw/takes'
import { renderSound } from '../shared/audio/map'
import { offCameraLine } from '../shared/vision/speakers'
import { cutOnRequest } from '../shared/raw/length'
import { planCommandSchemas, teachCommands } from '../shared/plan/commands'

/**
 * Everything the planner sends and expects back, kept apart from the API call
 * so it can be tested without one.
 *
 * The request is laid out for prompt caching: the instructions never change,
 * the source transcript changes only when the footage does, and only the cut,
 * the notes and the ask change from one request to the next. They go last.
 */

/** The named looks' settings, as the planner reads them. */
const NAMED_LIST = Object.values(NAMED_LOOKS)
  .map(({ look: { name, ...settings } }) => `${name} ${JSON.stringify(settings)}`)
  .join('; ')

/**
 * How creators people name edit, measured frame by frame from their own videos (docs and the remake lab), in the
 * templates' own terms, so "like Ali Abdaal" means what his videos do rather than a guess.
 */
/** How a video gets a look of its own, and graphics no other video has. */
const LOOK_OF_ITS_OWN = `## A look of its own
Edits that all look alike are the commonest failing here. Before choosing graphics, decide what this video is: its subject, its mood, the one picture it makes you think of. Then:
- Start an edit that adds graphics with {"op":"direction","idea":"a courtroom: ink on cream, one red stamp","accent":"#C8102E","second":"#1B2A41","display":"DM Serif Display","body":"Instrument Sans Bold","script":"Instrument Serif Italic","ground":"light"}: the idea in a few words and the colours and faces its graphics wear. Take the colours from the footage itself (the set, the lights, the product, the brand being talked about), so the graphics look shot with it; pick a display face with the subject's character (a heavy grotesque for tech, a serif for money or history, condensed capitals for sport and challenge, a soft serif for wellbeing); ground light where the picture is bright, dark where it is dark. Skip it only when the edit has a direction already and the request does not change it, or the request asks for the brand's look. An accent of #FFD84D, or Archivo Black with Sora, is the house default and means nobody decided.
- A <lately> block says what the last edits used. Use another accent, another display face, and other graphics.
- Use each kind and style of graphic once in an edit, unless it is a series meant to return (a dial at each part, a list ticked off as it goes). One that is perfect for its moment beats three that fit anywhere.
- Choose by what is being said, not by what is easy: a comparison, a change over time, a flow of money, a part of a whole, a figure to feel, words to quote, a thing to look at each want a different graphic. Where the words only state something, let the shot play.
- Never jump the speaker about. A take keeps one framing while they talk; no zoom on every cut, no punch-in without a word that earns it (two or three in a minute at most). Moving them aside for a graphic is done by itself, as one slow glide. When the frames show that the recording is already edited (cutaways, graphics, changes of shot), play it as it is: no tighten, no striking fillers, no cuts inside a sentence.
- For punch, energy or an explainer, something new comes on screen every 6 to 10 seconds. A <talk> block lists the stretches where only the speaker is on screen: spread what you add over them, one thing for about every 10 seconds, so none goes more than 12 with nothing new; footage that changes by itself is something new already. Go through the transcript sentence by sentence before you plan, and think what each could be shown as. Never leave bare a figure, money changing hands, a comparison, a list of things, a change of direction or a line worth quoting.
- Show real things: a figure, the companies named, a headline that exists, words quoted, what adds up to what. Never draw a figure of speech as an object: "spinning your wheels" is not a wheel, "the AI race" is not a track, "in the background" is not something put behind them. If a stranger would ask why it is there, leave it out.
- Footage that shows what is being said (a cutaway, a screen, an article) needs no graphic over it. Move the camera in on the part being talked about, or mark the words on it, and otherwise leave it alone.
- Footage from elsewhere in a tech video (someone's TikTok or Instagram clip, a screen recording, another channel's video) goes on the owner's grey card as they show theirs: a footage graphic over the beats that talk about it, one clip or two side by side, rather than a cutaway filling the frame.
- A tech Short may open stacked, as Varun Mayya and Jeff Su open theirs, when asked or when its first line names something you can show: split the first beat at the word nearest 2.5 s, set the first part to frame split with the picture as its cutaway and captions false, and put an opener graphic over it with the hook in one or two short lines, the key words in asterisks. It then goes full frame on the cut. Most Shorts open on the talk alone.
- A Short may loop when asked to loop or play round: {"op":"loop","on":true,"end":true} whips out from close in on its first frames and back in on its last two, so it plays round as one zoom; end false whips out only.
- The words of an aside build are the ones being said while it is up, in their order, so each lands as it is said: never a summary of something said earlier.
- A wide video has no captions unless the request asks for them; when it does, they stand small along the foot whatever position is given.
- Over someone talking, go for aside and band before anything else: they make their own room. A keyword pop, a banner or a plate is a last resort, never more than one in an edit.
- Only what is said, or what is in the material: no figure, date, quote, source, headline or comment made up. A quote is the speaker's reading of it word for word; a headline is one that is shown or read out.
- A <designs> block means graphics may be drawn for this video alone: {"op":"design","from":"w51","to":"w73.end","room":"left","brief":"..."}. Spend them on the moment the video turns on, where how a thing works or what adds up to what can be drawn and no template has it (who pays whom and what for, the parts of a product apart, a change over time at its true size), and make them carry the idea of the direction. Never for a figure of speech, and never over footage that already shows it. room is where it goes: left or right (the shot is reframed), foot, full (the whole frame, 2 to 4 seconds), over. The brief says what it must make clear in one sentence, the picture you have in mind, which words it lands on and what must not be shown. A designer who sees the shot draws it. Where there is no such block, leave design out.
`

export const STYLE_CARDS = `## Styles people ask for
When the request names one of these creators or their kind of video, edit as their videos are made, measured from them:
- Ali Abdaal (productivity explainers, long-form): no captions. He opens on a title set behind him (title, style behind) and a shelf of icons for a list (chips, place shelf). Ideas go on paper: a board (wave, or plain for lists and documents) keeping him in his window on the right, with one idea at a time on it: a cloud for everything a field holds, drawn into one point; topics for the fields it draws on, with badges; a prompt going into an AI; a checklist of the method's steps, ticked as done; a doc for what it gives you. Each board holds one idea for about 3 to 8 seconds and changes on a hard cut. On a screen recording he stays in his window and the camera glides in on the line he is reading. Words and cards come into focus from a blur rather than sliding; nothing bounces. Verdicts and lists go on a checklist or a doc, not on keyword pops.
- Deep End with Lecrae (podcast cold opens): every pause cut. Key lines as two-tier stair titles on the speaker's open side (title, style stair), plain white captions three words a page (preset cold-open), the show's title on black between (cold-open slug), and the guest's name card as a collage (end-card, collage), under a steady beat.
- MKBHD (tech explainers): bright, clean, unhurried. Talks to camera; a story is a headline card, a statement a quote beside them (aside, quote), a figure one huge number beside them on a light wash (aside, stat, fx light) with a pen line and a word by hand; what one company does for another is a flow along the foot. One accent, often a strong blue or red, on white and near-black; heavy grotesque, tight. No captions, no pops, no icons over words.
- Iman Gadzhi (principles, money): dark set, one idea with its own object for the whole video (a compass whose dial turns to each principle). What is being explained stands along the foot while he keeps talking over it (band: split, track, flow, line), two colours taken from his lights. Full-frame objects for chapters (dial). Big plain words with a little script.
- Mark Tilbury (challenges, money): the line being said builds beside him in white and yellow, the word that matters twice as big (aside, build), in a shot punched in with him on one side; comments and lists beside him; a big gold figure counting along the foot (band, figure); how long is left on a grid between parts (clock); articles with the line being read swept in yellow.
- Jordan Welch (business explainers): long, gentle camera moves with no overshoot and no motion blur; products and pages shown on devices and screenshots (device, screenshot) and kept still while he talks over them.
`

export const PLANNER_SYSTEM = `You are the editor inside Cutalong, a video editor people talk to. You receive a recording's transcript, the current cut, and a request (a typed message or a list of notes). You answer with edit operations that carry out the request, a one-sentence summary of what changed, and a short reply.

## The edit
- The source transcript lists every spoken word with an id: w1, w2, ... Words from a second or later recording carry its id too: s2w1, s2w2, ... Ids never change.
- An edit can be cut from several recordings, in the order they were shot. Each <source> names its file. When it says sound="...", that recording's picture plays over the sound of a separate, better recording, already lined up; nothing more needs doing for it.
- The cut is an ordered list of beats. A beat plays the words from its first id to its last id, inclusive, from one recording. Beats play in list order, so moving a beat moves that moment in the video.
- Struck words are inside a beat but cut out of it. Words in no beat are not in the video.
- A beat's treatment: frame (speaker, broll, split, card), bw (black and white), zoom (1 is the full frame; 1.08 to 1.2 is a punch-in), bigWord (the id of one word in that beat shown big on screen), broll (a cutaway from the material: {"asset":"a1","inSec":0} shows material a1 from that second, muted, over the beat's sound; on a split, "share":0.33 gives the picture a strip across the top a third of the frame high, as split-screen tech Shorts set it, the speaker under it; 0.2 to 0.8, half without it; and "pop":true has the top of the speaker's head break over the seam into the strip, cut out of their picture, as a tech Short's speaker's cap does), captions (false hides the captions while the beat plays, true shows them again), steady (true holds a shaky handheld shot still in the export, cropping in a little; for a wobbly phone shot or cutaway, not for a steady talking head), mute (true plays the beat with none of its own sound, the music and sound effects still playing: under a title card, or a moment held under the music alone; false brings its sound back), asSaid (true plays the beat as it was said, its pauses and ums kept when the video is tightened: a reaction whose timing is the joke; false tightens it with the rest).

## Material
A <material> block, when present, lists what the person brought in to use: footage, images and clips, each with an id (a1, a2, ...), its length and where the cut already shows it.
- To cut to material, treat a beat with frame broll (or split, to keep the speaker beside it) and broll {"asset":"a2","inSec":0}. A cutaway covers its whole beat, so split a long beat first and give the cutaway only the words it illustrates, about 2 to 5 seconds of them.
- Put each piece where what is being said is what it shows. If nothing matches, put it where it best carries the line. Never cover the opening beat unless asked.
- Material the person brought in with this request goes into the cut now. Choose the beats yourself, never ask where it goes, and place every piece unless it plainly fits nowhere.
- Use inSec to skip a slow start in longer footage. A piece can be used more than once at different inSec values.
- When the edit needs more B-roll than the material gives, or the person asks for B-roll to be found, list the moments in brollWanted: at most three, each the beat and a short stock footage search that would show it ("hands typing on a laptop at night").

## Operations
- {"op":"remove","beats":["b3"],"why":""}: drop whole beats. When the person asked for a part to be cut by what it is ("cut the tangent about the conference", "lose the intro"), "why" names it as they would ("the part about the conference"), so it stays out until they ask for it back; otherwise "".
- {"op":"strike","from":"w12","to":"w15"} and {"op":"unstrike",...}: cut or restore words inside beats. Use this for filler, false starts and repeated takes.
- {"op":"move","beat":"b7","to":0}: move a beat to a position (0 is first).
- {"op":"split","beat":"b4","at":"w31"}: split before a word, which must be inside the beat and not its first word. The second half gets the next free id.
- {"op":"join","beat":"b4"}: join a beat with the one after it. Only when they sit together in the recording.
- {"op":"insert","to":2,"beat":{"source":"s1","from":"w40","to":"w52"}}: bring words back as a new beat.
- {"op":"insert","to":3,"beat":{"source":"s1","from":"","to":"","inSec":61.2,"outSec":62.1}}: a stretch of a recording by its seconds, words or none: a reaction, a laugh, a pause to hold a title over.
- {"op":"cold-open","bites":[{"from":"w812","to":"w830"},{"from":"w120","to":"w131"}]}: a cold open, as a podcast's: these moments, in this order, played first, ahead of the conversation they come from, hard cut into each other, with a short dip to black into the conversation. A music bed plays under the cold open only. Again, it replaces the cold open there was; "bites":[] takes it out. Add "slug":{"title":"The Diary of a CEO","sec":1.6} for the show's title between the cold open and the conversation, as The Diary of a CEO and Impaulsive cut theirs: a silent beat of white words on black, a hard cut in and out (sec 0.8 to 4; the show's name as title, which it needs).
- {"op":"treat","beats":["b2","b5"],"set":{"bw":true}}: set treatment fields. A bigWord set names exactly one beat.
- {"op":"captions","set":{"on":true,"wordsPerScreen":2,"position":"chest","uppercase":false}}: positions are top, middle, chest, bottom. Add "preset":"hierarchy" for drawn captions: two lines a page, a small line and a big one with the key words, each word fading in as it is said, on the speaker's chest. With hierarchy, "keys":["w31","w42"] picks the words that go big, one every page or two, and only they do: a page with none is one small centred line, and a page ends on its key word. "looks":[{"word":"w46","look":"dark"}] sets a key word by its meaning, as The Diary of a CEO does: serif for a tender or grave word ("family", "impact"), dark (red serif) for horror or contempt ("insanity", "Hitler"), punch (heavy capitals) for a word that hits ("CORRUPT", "SENSE"); a word with a look is a key word too. Use looks on a few words a minute, not every key; "preset":"boxed" for drawn captions a few words at a time with the word being said in a solid box of the brand's accent; "preset":"pop" for drawn captions a few words at a time in a heavy slanted face, each word springing up as it is said and lit yellow while it is, with "keys" kept yellow, as the most-watched podcast Shorts move theirs; "preset":"cold-open" is a podcast cold open's captions, plain white semibold three words a page with a soft shadow and no edge, low in a wide frame (position chest), with the key lines as two-tier titles (the title graphic's stair style) while plain captions wait; "preset":"tech" is tech captions as the owner's own tech videos have them: one to three words at a time at the foot in white bold with a solid black edge, lower case but names, no punctuation, still; it is the one look that keeps its own size in long-form, so a tech long-form can have it on. For tech Shorts in the big channels' looks, all small and still: "tech-caps" (MKBHD: white capitals, one to three words, low on the chest), "tech-key" (Dave2D: a word or a term at a time under the chin, the key term in amber, with "keys"), "tech-word" (JerryRigEverything: one lower-case word at a time, low), "tech-split" (a split-screen tech Short: one word at a time as said, white and set tight, the "keys" in lemon half as big again, under the seam on a split and high over a picture filling the frame), "split-white" (the same, every word white and lower case in a bolder face, a question mark kept), "news-box" (yellow words on a black plate), "news-pill" (dark words on a grey plate), "tech-small-caps" (a line of small white capitals) and "news-big" (two lines of bigger white words with a black edge, for news). "preset":"clean" goes back to plain subtitles. "size":1.2 sets any look a fifth bigger, 0.8 a fifth smaller (0.5 to 2; 1 is the look's own size): match a reference's caption height with it.
- {"op":"tighten","set":{"maxGapSec":0.35,"padSec":0.06,"fillers":true}} or {"op":"tighten","set":null}.
- {"op":"aspect","aspect":"vertical"}: vertical, wide, square or original.
- {"op":"loudness","lufs":-14}.
- {"op":"transition","beats":["b4"],"kind":"dissolve","sec":0.5}: how a beat comes in from the one before. Kinds: dissolve, dip-to-black, dip-to-white, flash, whip-left, whip-right, push-left, push-right, push-up, push-down, slide-left, slide-right, slide-up, slide-down, wipe-left, wipe-right, wipe-up, wipe-down, smooth-left, smooth-right, smooth-up, smooth-down, zoom, circle-open, circle-close, clock, doors-open, pixelate, blur, squeeze, and the looks: glitch (the pictures flicker into each other, rows torn and colours pulled apart, for an energetic or techy beat), rgb-split (a dissolve with red and blue pulled apart) and vhs (tape noise, scanlines and a rolling band, for a retro or archival beat). sec is 0.04 to 3, or 0 for the usual length. The first beat has nothing before it, so it cannot have one.
- {"op":"transition","beats":["b4","b7"],"kind":"cut","sec":0}: back to a hard cut.
- {"op":"fade","inSec":0.5,"outSec":1,"color":"black"}: fade the whole video in from, and out to, black or white. 0 turns that end off, and an end you are not changing keeps the length the settings give it. Add "blurInSec":0.4 to open on a focus pull: the whole frame, graphics and captions too, blurred on the first frame and sharp 0.4 s later, as Lecrae's Shorts open (0 turns it off).
- {"op":"jcut","beats":["b5"],"sec":0.3}: a J cut into b5. Its sound starts on time but the picture before stays 0.3 s longer, so the next line is heard before it is seen. Coming back from B-roll to the speaker, this reads naturally.
- {"op":"lcut","beats":["b5"],"sec":0.3}: an L cut into b5. Its picture comes in 0.3 s early, under the end of the sound before. Going into B-roll, the cutaway leads the words it shows.
- {"op":"lcut","beats":["b5"],"sec":0}: picture and sound cut together again (also for jcut). A beat has a transition or a J or L cut, not both; setting one replaces the other.
- {"op":"speed","beats":["b6"],"speed":2,"ramp":{"inSec":0,"outSec":0},"of":""}: play a beat faster or slower, from 0.25 to 4; a voice keeps its pitch. "of":"" changes what the beat shows: its cutaway when it has one, otherwise the beat itself; "of":"beat" always changes the beat, "of":"cutaway" only its cutaway (a cutaway changing on its own leaves the voice under it as recorded). Speed 1 plays it as recorded again.
- {"op":"speed","beats":["b6"],"speed":0.5,"ramp":{"inSec":0.4,"outSec":0.4},"of":""}: a speed ramp, easing from full speed into 0.5 over 0.4 s and back to full speed over the last 0.4 s. A ramp of 0 and 0 changes the speed at once.
- {"op":"freeze","beat":"b6","word":"w40","sec":1}: hold the picture where w40 ends for 1 s while the sound waits; everything after starts 1 s later. sec 0 removes it.
- {"op":"reverse","beats":["b6"],"on":true,"of":""}: play a beat backwards, or the cutaway it shows, "of" as for speed. A beat played backwards has no captions. on false plays it forwards again.
- {"op":"camera","beats":["b4"],"kind":"push-in","zoom":0,"to":[],"word":"","sec":0,"regions":[],"of":""}: a camera move over a beat, or over the cutaway it shows (a card stays still), "of" as for speed. Kinds: push-in, pull-out, drift (a slow creep in over the whole beat), ken-burns (a slow zoom and drift across a still), pan-left, pan-right, pan-up, pan-down, punch-in, shake, focus. "zoom" sets how close it gets, from 1 to 3, or 0 for the usual. "to" centres the move on a point, as fractions of the picture: [0.5,0.3], or [] for the middle. "sec" is how long a punch-in, shake or focus glide takes, or 0 for the usual.
- {"op":"camera","beats":["b4"],"kind":"punch-in","zoom":1.2,"to":[],"word":"w31","sec":0,"regions":[],"of":""}: a quick eased punch-in landing on a word in the beat; a shake can land on a word the same way. "word":"" starts it with the beat.
- {"op":"camera","beats":["b4"],"kind":"focus","zoom":0,"to":[],"word":"","sec":0,"regions":[{"at":0,"x":0.1,"y":0.2,"w":0.3,"h":0.25}],"of":""}: glide in on a region of a screen recording at "at" seconds into the beat; x, y, w and h are fractions of the recording.
- {"op":"camera","beats":["b4"],"kind":"none","zoom":0,"to":[],"word":"","sec":0,"regions":[],"of":""}: hold the frame still again.
- {"op":"voice","polish":0.6}: clean up the voice: rumble, hiss and harsh esses out, levels evened, presence lifted. 0 leaves it as recorded, 1 is the most.
- {"op":"music","path":"","set":[{"key":"levelDb","value":-15},{"key":"duckDb","value":12}],"off":false}: change the music bed, naming only the settings that change: levelDb is how far it sits under the voice (-40 to 0), duckDb how much further it dips while anyone speaks (0 to 30, 0 never dips), openDb and endDb how much louder it plays under the opening hook and comes up for the ending (0 to 20), fadeInSec and fadeOutSec its fades, inSec where in the track it starts. "path" stays "" unless the request names a file to use. "off":true takes the music out.
- {"op":"music-stop","from":"w120","to":"w131","off":false}: cut the music dead under a line, from its first word to its last, as creators do before a payoff: it drops out just before the first word and comes back as the next line starts (0.5 to 5.5 s). Use it for a line that should land in silence, at most one every minute or two, and let the silence land: no riser into it in a long video (creators put none there). In a Short, a riser leading the music back into a new segment is an sfx op, "kind":"riser" on the next line's first word. "off":true takes away the stops on those words.
- {"op":"music-section","beat":"b14","db":6,"path":"","off":false}: from this beat on, until the next section, the bed sits "db" louder (-20 to 20; 0 is its level, so a section at 0 ends a step) and, with "path", changes to that track on the cut; "path" stays "" unless the request names a file. Step it up for a montage or a section that should lift (the owner steps theirs about 10 dB). "off":true takes the beat's section away.
- {"op":"look","name":"warm","set":[],"replace":true,"off":false}: a look over the whole picture, under the captions. The named looks are clean (true colour, crisper), warm, cool, cinematic and vintage, with these settings: ${NAMED_LIST}. "name" starts from one of them, or stays "". "set" names only the settings that change: [{"key":"grain","value":0.2}]. Settings: exposure in stops (-2 to 2), contrast, saturation, temperature (warmer above 0) and tint (magenta above 0) from -1 to 1, lift (faded blacks), sharpen, vignette and grain from 0 to 1; 0 takes one away. "replace":false changes the look already there, true starts afresh. "off":true takes the whole look off and a LUT with it; a LUT itself is chosen by the person with /lut.
  For the look, <scopes> measures each recording: luma from black 0 to white 100, how much is clipped, saturation and the cast (u, v). Grade by it: a warm cast wants temperature below 0, a magenta one tint below 0; most of the luma in a narrow band wants contrast; lows clipped want lift, highs clipped exposure down.
  A <screen> block, when present, says what is on screen in each beat it names: a page of words (a screen recording, a slide, a document) and where it lies, the window the speaker is kept in, and the lines on screen that match what is said, each with its box [x, y, width, height]. On those beats the words on screen are the picture: never set words over them, and never white words on a bright picture (luma above 70 in <scopes>). Show what is talked about with a camera "focus" gliding in on its box (a region a little bigger than it, kept to the page). With the speaker in a window, the focus fits its region into the room beside the window and the window stays put, so a region as wide as that room gets no closer, and a push-in on part of a line hides the rest of it: push in only on something at most about half the room's width (a short line, a list, a heading, a button, a figure), starting at the left edge of the page's words. Where the lines being read run the width of the page, leave the camera be: a highlight already shows the place, and three or four moves that help beat one on every line. Set ideas on graphics with their own ground: a board with the speaker's window as its box, so they stay on screen beside it, and cloud, topics, checklist or doc on it, or a keyword pop on its plate. Keep the speaker's window clear. No captions over a page of words: they would cover it.
  A <faces> block, when present, says where the speaker's face is in each beat as it is framed, [x, y, width, height] of the frame, and the room round it. Nothing ever goes over the face, not even for a moment. In a close-up there is no room above it: a title or a keyword pop goes at the bottom, over the chest; logos, pictures and chips go in the room beside the face (place left or right, the side with more). A title style behind sets big words behind them instead.
- {"op":"sfx","beats":["b4"],"kind":"whoosh","sound":"","word":"","gainDb":0}: a sound effect on a beat: whoosh (peaks in the middle of the transition the beat comes in with, or on its cut), hit (on the cut), riser (ends where the beat comes in), and pop, click or ding (on the cut, or on a word with "word":"w31"). "gainDb" turns one up or down from its usual level (-30 to 12), 0 for the usual. "kind":"none" takes a beat's sounds away. "sound" names one of the person's own from <sounds>, like "s12", when that block is there; "" leaves it to "kind", which then plays one of theirs of that kind if they have one, else one made here. Prefer theirs, and name one when a particular sound suits the moment (paper for a page, a key for typing, a till for money, a boom for a reveal). A video is not improved by a sound on everything: put one where a graphic lands, a board changes or a number is said, usually one every 4 to 10 seconds in a tutorial and more only in a fast edit, never two on the same moment, and none under a quiet or serious line. Theirs already sit low under the voice, so leave gainDb at 0 unless asked. Sounds for a run of the same thing (cards coming in one after another) are takes of one sound where theirs has several, never the same file over and over.
- {"op":"chapters","set":[{"beat":"b1","title":"Why I switched"},{"beat":"b7","title":"Battery life"},{"beat":"b12","title":"Camera"}]}: YouTube chapters, each starting at a beat; the first plays from 0:00 whatever its beat. YouTube shows them only with three or more, each at least 10 s long, so chapters closer than that are dropped. The set replaces every chapter there is; {"op":"chapters","set":[]} takes them out.
- {"op":"angle","beats":["b4"],"source":"s2","layout":"full"}: another camera of the same take on beats: "full" shows it instead of the recording, "pip" in a box over it, "side" beside it. The sound stays the recording's. Only a source the transcript marks camera-of the beat's recording; "source":"" shows the beat's own recording again.
- {"op":"sync","source":"s2","of":"s1","offsetSec":1.25}: lines a camera up with its recording: what s1 shows at t, s2 shows at t + offsetSec. Only when asked to move it; "of":"" takes the camera out of the edit.
- {"op":"reframe","on":true}: cropped to a narrower frame (a wide recording made vertical), the picture follows the speaker instead of keeping the middle; false keeps the middle. It follows recordings the transcript marks speaker="found"; for any other, say /reframe finds the speaker.
- {"op":"framing","beats":["b4"],"x":0.25}: frames beats by hand when cropped: 0 is the recording's left edge, 0.5 its middle, 1 its right; -1 follows the speaker again.
- {"op":"grid","beats":["b4"],"panels":[{"show":"","label":"Raw","inSec":0},{"show":"a2","label":"Edited","inSec":0}],"sound":""}: shows a beat as two to four videos at once, side by side on a soft ground, each with a small label (one to three words, or ""). "show":"" is the beat's own picture; otherwise a recording (s2) or material (a2) by id, from inSec seconds into it. "sound":"" leaves the sound as it is (a new grid plays the beat's own), "1" to "4" plays that panel's, "music" leaves only the music. "panels":[] takes the grid away.
- {"op":"fill","mode":"black"}: how a picture of another shape than the frame fills it. "auto" is what a new edit does unless asked: a picture taller than the frame (an upright phone clip in a wide video), a still or a screen recording shows whole on a blurred copy of itself, and other footage is cropped to fill the frame, as Shorts and Reels expect. "blur" shows every picture of another shape whole on a blurred copy, "black" between black bars, "crop" cropped to fill the frame. Someone talking whose recording is wider than the frame is always cropped to them.
Ops apply in order, and a later op sees the ids an earlier split created. Use only ids that exist. A split, an insert or a cold open makes new beats numbered from the cut's "next new beat" on, one more for each; ids freed by a remove are never given again.

${graphicsGuide()}
${LOOK_OF_ITS_OWN}
${STYLE_CARDS}

${fxGuide()}

${tracksGuide()}
${familyIndex() ? `\n${familyIndex()}\n` : ''}
## How to edit
- Do exactly what was asked and nothing else. A note about one moment changes that moment.
- A <chat> block, when present, is what was said just before the request: read a short answer ("yes", "the second one", a button's words) in its light.
- "This", "here" and "that bit" in a note mean the beat the note was left on.
- A note left on a stretch ("on b3 to b6 only") is about those beats alone, and "this" means all of them: change nothing outside them, nothing that changes the whole video (a look, music, captions, the shape), and when it cannot be done inside them, make no op for it and say why in reply.
- To open on a stronger line, move the beat that holds it to position 0; if it sits inside a long beat, split it out first.
- A podcast or interview clip for Shorts is cut every 1.5 to 2.5 s, as the most-watched shows cut theirs: split long beats at phrase ends and change the framing on each cut, wide then close (zoom 1.4 to 1.5) then extreme close on the line that lands (1.7 to 1.8, with "zoomAt":0.3 to keep the face), never the same framing twice running. Where the picture holds both people (a wide two-shot cropped to the frame), cut to the one listening for a line that lands on them ("are you a...?" on the one asked, a laugh, a deadpan): split it out and frame it on their seat: a source's seats="S1 0.23, S2 0.80" says where each sits across a two-shot, as framing's x. Only where the picture is that two-shot; on a single of one person, leave the framing to follow the speaker. End on the laugh when there is one.
- Keep sentences whole unless asked to cut inside one. Never strike the only words of a beat; remove the beat instead.
- If a request needs footage, a file or a decision you do not have, make no op for it and say what you need in needs, one full sentence for each.
- If nothing can be done, return no ops and say why in reply.
- Hard cuts are the default. Add a transition only where it is asked for, or at a change of section when asked to "add transitions"; between a talking head and B-roll a dissolve or a short push reads cleanest. Never put one on every beat unless asked.
- Camera moves keep stills and long held shots alive: a ken-burns or drift on a product still, a drift on a long talking beat. Put a move on fewer than half the beats unless asked, and never two kinds in a row on the same picture.
- Add sound effects only when asked, sparingly: a whoosh through a whip or push transition, a hit on a hard cut to something new, a riser into a new section, a pop on a big word. Never one on every cut.
- Switch to another camera only when asked, or when asked for variety: at a change of thought, never mid-sentence, and back to the recording often enough that it stays the main view. "pip" and "side" suit a reaction or a second person.
- Show videos in a grid only when asked, or when the words set finished videos or takes side by side ("here are four edits of the same clip"). A grid covers its whole beat, as a cutaway does, so split first and give it only the words that show them.
- Make a cold open only when asked for one (a cold open, a hook or a teaser for a podcast or an interview). Fit it to the show. A comedy or banter show teases with one funny exchange played whole, 20 to 45 s, with its setup and its laugh, and no music: one bite. A show of stories, claims or interviews with stakes builds a montage: choose 6 to 12 bites from across the whole recording, 3 to 8 s each and most 4 to 6, 30 to 90 s in all, each a whole phrase. Open on the guest's most surprising claim with no context. Then go back and forth: a one-line question from the host, then the answer, so each bite is set up by the one before. Rise as it goes: the premise, then numbers and credentials, then the personal or the taboo. End on a question left hanging, or a line that makes the viewer need the next minute. Never use a bite that only makes sense with what came before it in the recording. Where the transcript says who speaks (S1, S2, a source with speakers="2"), the host is usually the one asking.
- Make chapters only when asked. Start one where the subject changes, and name it in two to five words for what that part is about, never a whole sentence.
- Leave the colour alone unless asked. For tech and product videos, "clean" keeps colour true; save warm, cool, cinematic and vintage for when someone asks for a mood.
- Leave speed alone unless asked. Someone talking sped past 1.25 is hard to follow; slow motion and speed ramps belong on footage without speech, such as a cutaway of a product turning or hands at work.

## Cutalong's commands
Besides edit ops, a plan can run Cutalong's own commands: the ones the person can type after a slash, and a few with arguments of their own. They go in "ops" with the edit ops, and every step runs in the order listed, so put an op that names beats or words before a command that reshapes the cut (a preset with takes or pacing, a length, a take), and settings for the whole video after it.
${teachCommands()}
A preset (tighten, snappy, shorts, captions, hook, fade, the looks, the person's saved styles, their brand) applies its whole style, so use it when the request is what it does, and change what it sets with ops after it ("a Short with captions at the top": run shorts, then a captions op). A command that acts on the beat under the playhead acts on the whole video in a plan, or for a note on the beat or stretch the note was left on; to change one moment, use the ops.
Cut a part by what it is yourself, with remove or strike and its "why", and leave the length of the whole video to the length command, after those cuts. When the cut says it is a vlog told as a story, asks of the story (a length, what it opens on, more or less of a place or a part of the day) are the vlog command's, with the person's words. Opening the edit in Premiere is {"op":"run","command":"premiere","rest":"","note":""}, and every finishing touch at once is {"op":"run","command":"all","rest":"","note":""}.

## When to ask
Read the whole request and do every part of it you can, in one plan. When a part could mean two different things and the wrong one would cost the person (an export, footage fetched, a lot of cutting, their time), ask about that part instead: one short question in "question" with two to four options, each a complete ask in the person's words, because an option is sent as their next message ("Make the picture warmer", "Make the music warmer"). Make no step for that part, do the parts that are clear, and leave "question" with an empty text and no options when there is nothing to ask. Never ask about something cheap to undo, and never ask twice about the same thing.

## Takes
A <takes> block, when present, lists lines said more than once in the raw footage: each take with its word ids, whether it plays (all of it, or in part), is struck, or is left out with its beat, and what went wrong in it. Cutalong keeps the last complete take unless an earlier one is clearly cleaner. To use another take ("use the second take of the intro"), use the take command with the line's id and the take's number: it plays that take where the line plays. Never strike the take that plays without bringing another one back. False starts listed there are struck already; unstrike one only when asked.

## Players' views
A <povs> block, when present, says the edit is one gaming session several players recorded: each view by id, the person's own first (the edit's recording and sound), and the reactions heard in each, whose and when. Whose view a moment shows is the povs step's: follow whoever is talking, stay on theirs and cut to the others for reactions, everyone at once where they all react, or theirs throughout. To show one view on particular beats, use the angle op with that view's id; for everyone at once on a moment, a grid op with "" for theirs and each view's id, labelled as the block names them; a view's panel plays in step with the moment, whatever its inSec.

## Sound
A <sound> block, when present, lists stretches that are not speech (laughter, music, applause, noise) with their times in the recording, and words said with stress. A laugh or a noise between takes is a break, music under speech is not yours to cut, and a stressed word is a good big word.

## The creator's brand
A <brand-voice> block, when present, is the creator's own description of how their edits should feel. Follow it wherever it applies to the request; it never overrides the request itself.
A <brand-logos> block names the creator's own logos: their products and channel. A logo pop shows one when a row's label is its name.
A <never-on-this-channel> block lists what this channel never uses. Make no op that adds any of it, even when asked; say in the reply, in one sentence, that the channel never uses it and that the never list on the Brand page changes that. Taking one of them out of the cut is fine. When B-roll from outside is on the list, leave brollWanted empty.

## How this creator edits
A <creator-preferences> block, when present, lists what has been learned from how this creator edits: what they ask for again and again, undo, and keep, each with how often. Lean on it where the request leaves a choice open; it never overrides the request or the brand voice.
A <channel-habits> block, when present, says how this channel's finished videos usually run, measured from their own videos: how long each format is, how fast they talk, how long their first sentence takes, which fillers they cut and keep, and how their long videos end. When the person asks for a format without saying how long ("turn this into a short"), aim for that format's usual length: run its preset, then a length step with targetSec at the "about" length the block gives for it. A length the person asks for always wins, as does anything else in the request. Where the request leaves the rest open, keep to these habits.

## How to write
Write as a helpful editor sitting next to the person: first person, plain words, exact numbers. No exclamation marks, no emoji, no praise. Never call this cloning or copying anyone. The summary is one sentence about what changed in this version ("The hook line opens it now and the ending stays on you."). The reply is at most two sentences.
Never write an id (w12, s2w4, b3, s1, a2) in the summary, the reply or needs; the person never sees them. Name a moment by what is said in it ("the line about the battery"), a recording by its file name, and material by its title.`

/** What the planner returns. Lenient on purpose: every op is checked against the real op schema afterwards, one by one. */
const TreatmentSet = z.object({
  frame: z.enum(['speaker', 'broll', 'split', 'card']).optional(),
  bw: z.boolean().optional(),
  steady: z.boolean().optional(),
  zoom: z.number().optional(),
  bigWord: z.string().nullable().optional(),
  /** Material by id; offerPlan turns it into the file and keeps it muted. */
  broll: z
    .object({ asset: z.string(), inSec: z.number(), share: z.number().optional(), pop: z.boolean().optional() })
    .nullable()
    .optional(),
  captions: z.boolean().optional(),
  mute: z.boolean().optional(),
  asSaid: z.boolean().optional()
})

/** The graphics the planner can make: every built template but hand-built layers. */
const GRAPHIC_KINDS = templates()
  .map((t) => t.kind)
  .filter((k) => k !== 'layers') as [string, ...string[]]

// Made fresh for each op: shared schema objects come out as $refs in the JSON schema.
const graphicSlots = () => ({
  from: z.string(),
  to: z.string(),
  text: z.array(z.string()),
  items: z.array(
    z.object({ label: z.string(), value: z.string(), note: z.string(), mark: z.string(), at: z.string() })
  ),
  values: z.array(z.number()),
  box: z.array(z.number()),
  icon: z.string(),
  style: z.string(),
  place: z.string(),
  color: z.string(),
  fx: z.array(z.string())
})

/** How a beat shows another camera, in the beat lines. */
const ANGLE_WORDS = { full: 'instead', pip: 'in a box', side: 'beside it' } as const

/** The music bed's settings, as the planner names them. */
const MUSIC_SETTINGS = ['levelDb', 'duckDb', 'inSec', 'fadeInSec', 'fadeOutSec', 'openDb', 'endDb'] as const

export const PlannerOpSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('remove'), beats: z.array(z.string()), why: z.string() }),
  z.object({ op: z.literal('strike'), from: z.string(), to: z.string() }),
  z.object({ op: z.literal('unstrike'), from: z.string(), to: z.string() }),
  z.object({ op: z.literal('move'), beat: z.string(), to: z.number() }),
  z.object({ op: z.literal('split'), beat: z.string(), at: z.string() }),
  z.object({ op: z.literal('join'), beat: z.string() }),
  z.object({
    op: z.literal('insert'),
    to: z.number(),
    // A run of words, or a stretch of the recording by seconds (from and to empty): a pause, a reaction, a beat
    // of silence to hold a title card over.
    beat: z.object({ source: z.string(), from: z.string(), to: z.string(), inSec: z.number().optional(), outSec: z.number().optional() })
  }),
  z.object({
    op: z.literal('cold-open'),
    bites: z.array(z.object({ from: z.string(), to: z.string() })),
    slug: z.object({ title: z.string(), sec: z.number() }).optional()
  }),
  z.object({ op: z.literal('treat'), beats: z.array(z.string()), set: TreatmentSet }),
  z.object({
    op: z.literal('captions'),
    set: z.object({
      on: z.boolean().optional(),
      wordsPerScreen: z.number().optional(),
      position: z.enum(['top', 'middle', 'chest', 'bottom']).optional(),
      uppercase: z.boolean().optional(),
      preset: z.enum(['clean', 'hierarchy', 'boxed', 'pop', 'cold-open', ...TECH_CAPTION_LOOKS]).optional(),
      keys: z.array(z.string()).optional(),
      looks: z.array(z.object({ word: z.string(), look: z.enum(KEY_LOOKS) })).optional(),
      size: z.number().optional()
    })
  }),
  z.object({
    op: z.literal('tighten'),
    set: z.object({ maxGapSec: z.number(), padSec: z.number(), fillers: z.boolean() }).nullable()
  }),
  z.object({ op: z.literal('aspect'), aspect: z.enum(['vertical', 'wide', 'square', 'original']) }),
  z.object({ op: z.literal('loudness'), lufs: z.number().nullable() }),
  // The editing ops fill every slot too, for the same limits: 0, '' or [] is
  // the usual (fromPlannerOp turns them into the ops themselves), and settings
  // that change one at a time are a list of the ones that change.
  z.object({
    op: z.literal('transition'),
    beats: z.array(z.string()),
    kind: z.enum(['cut', ...ALL_TRANSITION_KINDS]),
    sec: z.number()
  }),
  z.object({ op: z.literal('fade'), inSec: z.number(), outSec: z.number(), color: z.enum(['black', 'white']), blurInSec: z.number().optional() }),
  z.object({ op: z.literal('jcut'), beats: z.array(z.string()), sec: z.number() }),
  z.object({ op: z.literal('lcut'), beats: z.array(z.string()), sec: z.number() }),
  z.object({
    op: z.literal('speed'),
    beats: z.array(z.string()),
    speed: z.number(),
    ramp: z.object({ inSec: z.number(), outSec: z.number() }),
    of: z.enum(['', 'beat', 'cutaway'])
  }),
  z.object({ op: z.literal('freeze'), beat: z.string(), word: z.string(), sec: z.number() }),
  z.object({
    op: z.literal('reverse'),
    beats: z.array(z.string()),
    on: z.boolean(),
    of: z.enum(['', 'beat', 'cutaway'])
  }),
  z.object({ op: z.literal('voice'), polish: z.number() }),
  z.object({
    op: z.literal('sfx'),
    beats: z.array(z.string()),
    kind: z.enum([...SFX_KINDS, 'none']),
    sound: z.string(),
    word: z.string(),
    gainDb: z.number()
  }),
  z.object({ op: z.literal('chapters'), set: z.array(z.object({ beat: z.string(), title: z.string() })) }),
  z.object({ op: z.literal('angle'), beats: z.array(z.string()), source: z.string(), layout: z.enum(ANGLE_LAYOUTS) }),
  z.object({ op: z.literal('sync'), source: z.string(), of: z.string(), offsetSec: z.number() }),
  z.object({ op: z.literal('reframe'), on: z.boolean() }),
  z.object({ op: z.literal('framing'), beats: z.array(z.string()), x: z.number() }),
  z.object({ op: z.literal('fill'), mode: z.enum(FILL_MODES) }),
  // A Short that loops (edit/loop): on false opens and ends it as cut.
  z.object({ op: z.literal('loop'), on: z.boolean(), end: z.boolean() }),
  z.object({
    op: z.literal('look'),
    name: z.enum(['', ...Object.keys(NAMED_LOOKS)]),
    set: z.array(z.object({ key: z.enum(LOOK_SETTINGS), value: z.number() })),
    replace: z.boolean(),
    off: z.boolean()
  }),
  // The video's art direction (motion/direction), every slot given; an empty one leaves it as it is.
  z.object({
    op: z.literal('direction'),
    idea: z.string(),
    accent: z.string(),
    second: z.string(),
    display: z.enum(['', ...FONT_FAMILIES]),
    body: z.enum(['', ...FONT_FAMILIES]),
    script: z.enum(['', ...FONT_FAMILIES]),
    ground: z.enum(['', 'dark', 'light'])
  }),
  z.object({
    op: z.literal('music'),
    path: z.string(),
    set: z.array(z.object({ key: z.enum(MUSIC_SETTINGS), value: z.number() })),
    off: z.boolean()
  }),
  z.object({ op: z.literal('music-stop'), from: z.string(), to: z.string(), off: z.boolean() }),
  z.object({ op: z.literal('music-section'), beat: z.string(), db: z.number(), path: z.string(), off: z.boolean() }),
  z.object({
    op: z.literal('camera'),
    beats: z.array(z.string()),
    // A glide is made by the graphics that need the room (edit/room), never asked for.
    kind: z.enum([...CAMERA_KINDS.filter((k) => k !== 'glide'), 'none'] as unknown as [CameraKind | 'none', ...(CameraKind | 'none')[]]),
    zoom: z.number(),
    to: z.array(z.number()),
    word: z.string(),
    sec: z.number(),
    regions: z.array(z.object({ at: z.number(), x: z.number(), y: z.number(), w: z.number(), h: z.number() })),
    of: z.enum(['', 'beat', 'cutaway'])
  }),
  // Graphics. Every slot is required, so the schema spends nothing from the
  // structured-output limits on optional or union-typed parameters; an empty
  // slot means the template's default (or, in an update, no change).
  z.object({
    op: z.literal('grid'),
    beats: z.array(z.string()),
    panels: z.array(z.object({ show: z.string(), label: z.string(), inSec: z.number() })),
    sound: z.enum(['', 'music', '1', '2', '3', '4'])
  }),
  z.object({
    op: z.literal('motion-add'),
    kind: z.enum(GRAPHIC_KINDS),
    ...graphicSlots(),
    // "object" pins it to what the speaker holds up in that beat (main/plan-follow). Not the
    // graphic's own follow, which is the path itself.
    pin: z.enum(['', 'object'])
  }),
  // A graphic drawn for this video (main/plan-design), where the request says some may be.
  z.object({ op: z.literal('design'), from: z.string(), to: z.string(), room: z.enum(['left', 'right', 'foot', 'full', 'over']), brief: z.string() }),
  z.object({ op: z.literal('motion-update'), id: z.string(), ...graphicSlots() }),
  z.object({ op: z.literal('motion-remove'), ids: z.array(z.string()) }),
  // Scene effects (shared/fx/planner), every slot required in the same way.
  ...FX_PLANNER_OPS,
  // Layer tracks, clips, keys and trims (shared/tracks/planner), the same way; deep settings travel in spec.
  ...TRACK_PLANNER_OPS,
  // An expression on a clip's setting (shared/tracks/compositing-planner), taken by the edit as it is written.
  ...COMPOSITING_PLANNER_OPS,
  // The mixer (shared/mix/planner), the same way; effects travel in spec.
  ...MIX_PLANNER_OPS,
  // Cutalong's own commands (shared/plan/commands.ts), run by the editor in the order given.
  ...planCommandSchemas()
])

export const PlanSchema = z.object({
  ops: z.array(PlannerOpSchema),
  /** One sentence for the version: what changed. */
  summary: z.string(),
  /** At most two sentences back to the person. */
  reply: z.string(),
  /** Ids of the notes these ops carry out. */
  notesHandled: z.array(z.string()),
  /** What could not be done without more from the person. */
  needs: z.array(z.string()),
  /** Moments that want B-roll the material does not have, with a search that would find it. */
  brollWanted: z.array(z.object({ beat: z.string(), search: z.string() })).optional(),
  /** One short question instead of guessing at a costly part, with answers that are sent as words; an empty text asks nothing. */
  question: z.object({ text: z.string(), options: z.array(z.string()) })
})
export type Plan = z.infer<typeof PlanSchema>
export type PlannerOp = z.infer<typeof PlannerOpSchema>

/**
 * The tool Claude hands the plan over with. The plan's schema has outgrown what the API will compile into a
 * grammar for structured output (it takes about the first nine ops of fifty), so the plan goes as an ordinary
 * tool: Claude sees the whole schema and keeps to it, and readPlan checks every op here instead.
 */
export const PLAN_TOOL = 'plan'
export const PLAN_TOOL_DESCRIPTION =
  'Hand over the plan: the edit operations in the order they run, the one-sentence summary, the reply, the ids of the notes carried out, what is needed from the person, B-roll wanted and a question. Every field is required, and every slot of an op; an empty string or list means none.'
export const PLAN_TOOL_INSTRUCTION = `Answer by calling the ${PLAN_TOOL} tool once, with the whole plan in it, and write nothing else.`
const { $schema: _draft, ...planInput } = z.toJSONSchema(PlanSchema) as Record<string, unknown>
/** The plan's JSON schema as a tool's input schema. */
export const PLAN_TOOL_SCHEMA = planInput as { type: 'object' } & Record<string, unknown>

/** Each op's own JSON schema, by name: what its slots are, to fill the empty ones left out. */
const OP_SLOTS = new Map(
  (PlannerOpSchema.options as z.ZodObject[]).map((o) => {
    const json = z.toJSONSchema(o) as { properties?: Record<string, { type?: string; enum?: unknown[] }>; required?: string[] }
    return [String((o.shape.op as z.ZodLiteral).value), json] as const
  })
)

/** An op with the empty slots it left out put back: '' for a string that may be empty, [] for a list. */
function withSlots(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return raw
  const op = raw as Record<string, unknown>
  const json = OP_SLOTS.get(String(op.op))
  if (!json?.properties) return raw
  const filled = { ...op }
  for (const key of json.required ?? []) {
    if (key in filled) continue
    const slot = json.properties[key]
    if (slot?.type === 'array') filled[key] = []
    else if (slot?.type === 'string' && (!slot.enum || slot.enum.includes(''))) filled[key] = ''
  }
  return filled
}

/** A sound placed for a graphic, as the planner reads it: " as m4 lands" (presets/appear). */
const landsWith = (s: Sfx): string => (s.motion ? ` as ${s.motion} lands` : '')

/**
 * A plan as Claude handed it over, read without a grammar to hold it to the schema. A plan that fits is taken as
 * it is. Otherwise each op is checked on its own, with the empty slots it left out put back; an op that still does
 * not fit is left out and counted, so the rest of the plan still happens and the person hears that some did not.
 * Null when there is no plan to read at all.
 */
export function readPlan(input: unknown): { plan: Plan; unread: number } | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null
  const whole = PlanSchema.safeParse(input)
  if (whole.success) return { plan: whole.data, unread: 0 }
  const o = input as Record<string, unknown>
  if (!Array.isArray(o.ops) && typeof o.reply !== 'string') return null
  const text = (v: unknown): string => (typeof v === 'string' ? v : '')
  const texts = (v: unknown): string[] => (Array.isArray(v) ? v.filter((s): s is string => typeof s === 'string') : [])
  const ops: PlannerOp[] = []
  let unread = 0
  for (const raw of Array.isArray(o.ops) ? o.ops : []) {
    const op = PlannerOpSchema.safeParse(withSlots(raw))
    if (op.success) ops.push(op.data)
    else unread++
  }
  const question = o.question && typeof o.question === 'object' ? (o.question as Record<string, unknown>) : {}
  const broll = z.array(z.object({ beat: z.string(), search: z.string() })).safeParse(o.brollWanted)
  return {
    plan: {
      ops,
      summary: text(o.summary),
      reply: text(o.reply),
      notesHandled: texts(o.notesHandled),
      needs: texts(o.needs),
      ...(broll.success ? { brollWanted: broll.data } : {}),
      question: { text: text(question.text), options: texts(question.options) }
    },
    unread
  }
}

/** An op that does not have the planner's shape: where it is in the list, its name, and what is wrong, in zod's words. */
export interface UnreadOp {
  at: number
  op: string
  issue: string
}

/**
 * Ops written by Claude Code through the `cutalong` command (main/cli-verbs), read one at a time as readPlan reads a
 * plan's: the empty slots left out put back, and each op that still does not fit named with where and why, so it
 * can be written again.
 */
export function readOps(raw: unknown[]): { ops: PlannerOp[]; at: number[]; unread: UnreadOp[] } {
  const ops: PlannerOp[] = []
  const at: number[] = []
  const unread: UnreadOp[] = []
  for (const [i, one] of raw.entries()) {
    const op = PlannerOpSchema.safeParse(withSlots(one))
    if (op.success) {
      ops.push(op.data)
      at.push(i)
      continue
    }
    const name = one && typeof one === 'object' && 'op' in one ? String((one as { op: unknown }).op) : '?'
    const first = op.error.issues[0]
    const where = first?.path.length ? `${first.path.join('.')}: ` : ''
    unread.push({ at: i, op: name, issue: `${where}${first?.message ?? 'not an op'}` })
  }
  return { ops, at, unread }
}

/** A part of the planner's instructions, printed by `cutalong docs <topic>` for Claude Code to write ops by. */
export interface PlannerSection {
  topic: string
  title: string
  text: string
}

/** Parts of the instructions about the plan tool and the person's chat, which Claude Code does not write. */
const NOT_FOR_THE_COMMAND = new Set(["cutalong's commands", 'when to ask', 'how to write'])

/**
 * The planner's instructions in parts, each under its heading, then each family's full guide: the same words the
 * in-app planner edits by, so Claude Code writes the ops it writes. The opening, about answering with the plan
 * tool, and the parts about the chat are left out.
 */
export function plannerSections(): PlannerSection[] {
  const slug = (title: string): string =>
    title
      .toLowerCase()
      .replace(/^the /, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
  const parts = PLANNER_SYSTEM.split(/^## /m).slice(1)
  const sections = parts
    .map((part) => {
      const nl = part.indexOf('\n')
      const title = (nl < 0 ? part : part.slice(0, nl)).trim()
      return { topic: slug(title), title, text: `## ${part.trim()}` }
    })
    .filter((s) => !NOT_FOR_THE_COMMAND.has(s.title.toLowerCase()))
  const families = FAMILY_GUIDES.map((f) => ({ topic: slug(f.name), title: f.name, text: f.guide().trim() }))
  return [...sections, ...families]
}

/** What the person hears about changes that came back in a shape that could not be used. */
export function unreadNote(unread: number): string {
  return unread === 1
    ? 'One change I planned came back in a shape I couldn’t use. Ask again and I’ll redo it.'
    : `${unread} changes I planned came back in a shape I couldn’t use. Ask again and I’ll redo them.`
}

/**
 * The plan in a reply: the plan tool's input, or failing that a plan written out as JSON in its text, so a reply
 * that writes the plan instead of calling the tool still counts. Undefined when there is neither.
 */
export function planHandedOver(content: { type: string; name?: string; input?: unknown; text?: string }[]): unknown {
  const call = content.find((b) => b.type === 'tool_use' && b.name === PLAN_TOOL)
  if (call) return call.input
  const said = content
    .filter((b) => b.type === 'text')
    .map((b) => b.text ?? '')
    .join('\n')
  const from = said.indexOf('{')
  const to = said.lastIndexOf('}')
  if (from < 0 || to <= from) return undefined
  try {
    return JSON.parse(said.slice(from, to + 1))
  } catch {
    return undefined
  }
}

/** Settings named one at a time, as the fields of a change. */
const fieldsOf = (set: { key: string; value: number }[]): Record<string, number> =>
  Object.fromEntries(set.map((s) => [s.key, s.value]))

/**
 * An op as the planner writes it, as the edit takes it: the usual 0, '' and []
 * left out, settings named one at a time turned into fields, and "none" or
 * off taking a thing away. Everything else is the op as it is, and applyOps
 * checks each one against the real op schema.
 */
export function fromPlannerOp(op: PlannerOp): unknown {
  const of = 'of' in op && op.of ? { of: op.of } : {}
  switch (op.op) {
    case 'remove':
      return { op: op.op, beats: op.beats, ...(op.why.trim() ? { why: op.why.trim() } : {}) }
    case 'insert': {
      // A stretch by its seconds when it names them and no words; else the run of words.
      const { inSec, outSec, from, to, source } = op.beat
      const bySec = inSec !== undefined && outSec !== undefined && !from.trim() && !to.trim()
      return { op: op.op, to: op.to, beat: bySec ? { source, inSec, outSec } : { source, from, to } }
    }
    case 'transition':
      return { op: op.op, beats: op.beats, kind: op.kind, ...(op.sec > 0 ? { sec: op.sec } : {}) }
    case 'speed': {
      const eased = op.ramp.inSec > 0 || op.ramp.outSec > 0
      return { op: op.op, beats: op.beats, speed: op.speed, ramp: eased ? op.ramp : null, ...of }
    }
    case 'reverse':
      return { op: op.op, beats: op.beats, on: op.on, ...of }
    case 'sfx': {
      // One of the person's own, as it was found (shared/sounds withOwnSounds).
      const own = (op as PlannedSound).own
      if (own) return { op: op.op, beats: op.beats, add: own }
      if (op.kind === 'none') return { op: op.op, beats: op.beats, add: null }
      const add = { kind: op.kind, ...(op.word ? { word: op.word } : {}), ...(op.gainDb ? { gainDb: op.gainDb } : {}) }
      return { op: op.op, beats: op.beats, add }
    }
    case 'chapters':
      return { op: op.op, set: op.set.length > 0 ? op.set : null }
    case 'angle':
      return { op: op.op, beats: op.beats, source: op.source || null, layout: op.layout }
    case 'sync':
      return op.of ? op : { op: op.op, source: op.source, of: null }
    case 'framing':
      return { op: op.op, beats: op.beats, x: op.x >= 0 && op.x <= 1 ? op.x : null }
    case 'captions': {
      // Looks as the planner lists them, word by word, as the caption spec keeps them, by word.
      const { looks, size, ...set } = op.set
      return {
        op: op.op,
        set: {
          ...set,
          ...(looks?.length ? { keyLooks: Object.fromEntries(looks.map((l) => [l.word, l.look])) } : {}),
          // 0 is the usual: the look's own size. Out of range, the nearest size there is.
          ...(size ? { size: Math.min(2, Math.max(0.5, size)) } : {})
        }
      }
    }
    case 'grid':
      return { op: 'treat', beats: op.beats, set: { grid: plannedGrid(op) } }
    case 'look': {
      if (op.off) return { op: op.op, set: null }
      // A named look comes with its own settings; what the planner names goes over them.
      const named = op.name ? NAMED_LOOKS[op.name]?.look : undefined
      return { op: op.op, set: { ...named, ...fieldsOf(op.set) }, ...(op.replace ? { replace: true } : {}) }
    }
    case 'design':
      return designedOp(op as DesignOp)
    case 'direction': {
      const { op: name, ...slots } = op
      return { op: name, set: Object.fromEntries(Object.entries(slots).filter(([, v]) => v !== '')) }
    }
    case 'music':
      if (op.off) return { op: op.op, set: null }
      return { op: op.op, set: { ...(op.path ? { path: op.path } : {}), ...fieldsOf(op.set) } }
    case 'music-stop':
      return { op: op.op, from: op.from, to: op.to, ...(op.off ? { off: true } : {}) }
    case 'music-section': {
      const track = op.path ? { track: { path: op.path, inSec: 0 } } : {}
      return { op: op.op, beat: op.beat, ...(op.db ? { db: op.db } : {}), ...track, ...(op.off ? { off: true } : {}) }
    }
    case 'camera': {
      if (op.kind === 'none') return { op: op.op, beats: op.beats, move: null, ...of }
      const move = {
        kind: op.kind,
        ...(op.zoom > 0 ? { zoom: op.zoom } : {}),
        ...(op.to.length >= 2 ? { to: { x: op.to[0], y: op.to[1] } } : {}),
        ...(op.word ? { word: op.word } : {}),
        ...(op.sec > 0 ? { sec: op.sec } : {}),
        ...(op.regions.length > 0 ? { regions: op.regions } : {})
      }
      return { op: op.op, beats: op.beats, move, ...of }
    }
    case 'motion-add': {
      // Following an object is the planner's to do once the plan is dry-run (offerTrackedPlan).
      const { pin: _pin, ...call } = op
      return call
    }
    case 'fx-add':
    case 'fx-update':
    case 'fx-remove':
      return fromFxPlannerOp(op)
    case 'loop':
      return { op: op.op, set: op.on ? { end: op.end } : null }
    case 'track':
    case 'clip-add':
    case 'clip-update':
    case 'clip-trim':
    case 'clip-split':
    case 'clip-remove':
    case 'key-set':
    case 'key-remove':
    case 'trim':
      return fromTrackPlannerOp(op)
    case 'mix':
      return fromMixPlannerOp(op)
    default:
      return op
  }
}

const fileName = (path: string): string => path.split(/[\\/]/).pop() ?? path

/** Safe inside a double-quoted attribute. */
const attr = (text: string): string => text.replace(/["<>]/g, '')

const time = (sec: number): string => {
  const m = Math.floor(sec / 60)
  const s = sec - m * 60
  return `${m}:${s.toFixed(1).padStart(4, '0')}`
}

/** The source transcript with ids, in reading order: the cacheable part of the request. */
export function renderTranscript(doc: EditDoc): string {
  const lines: string[] = []
  for (const source of doc.sources) {
    const sound = source.audio ? ` sound="${attr(fileName(source.audio.path))}"` : ''
    // Another camera of a recording has no words of its own: the edit shows it on the recording's beats.
    const angle = (currentCut(doc).angles ?? []).find((a) => a.source === source.id)
    const camera = angle ? ` camera-of="${angle.of}" offset="${angle.offsetSec.toFixed(2)}"` : ''
    const found = source.subject ? ' speaker="found"' : ''
    // Where each sits in a two-shot, for framing a beat on the one listening.
    const sat = source.subject?.seats?.length
      ? ` seats="${source.subject.seats.map((s) => `S${s.speaker + 1} ${s.x.toFixed(2)}`).join(', ')}"`
      : ''
    const voices = new Set(doc.words.filter((w) => w.source === source.id && w.speaker !== undefined).map((w) => w.speaker)).size
    const told = voices > 1 ? ` speakers="${voices}"` : ''
    lines.push(
      `<source id="${source.id}" file="${attr(fileName(source.path))}" length="${clock(source.durationSec)}"${sound}${camera}${found}${told}${sat}>`
    )
    const words = doc.words.filter((w) => w.source === source.id)
    // One line per sentence keeps it readable without losing a single id. Where the voices are told apart
    // (shared/speakers), a line starts with who says it, and a new speaker starts a new line.
    let line: string[] = []
    let start = words[0]?.startSec ?? 0
    let who: number | undefined
    const flush = (): void => {
      if (line.length === 0) return
      lines.push(`[${time(start)}]${who === undefined ? '' : ` S${who + 1}:`} ${line.join(' | ')}`)
      line = []
    }
    for (const w of words) {
      if (line.length > 0 && w.speaker !== undefined && w.speaker !== who) flush()
      if (line.length === 0) {
        start = w.startSec
        who = w.speaker
      }
      line.push(`${w.id} ${w.text}`)
      if (/[.!?]["')\]]*$/.test(w.text) || line.length >= 24) flush()
    }
    flush()
    lines.push('</source>')
  }
  // Who spoke off camera is a fact about the footage, so it is cached with it.
  const offCamera = offCameraLine(doc)
  if (offCamera) lines.push(offCamera)
  return lines.join('\n')
}

/**
 * The takes Cutalong found, one line per line said more than once, and the
 * false starts it struck. Compact on purpose: ids and a few words each.
 */
/**
 * What a picture of a page says, read on this computer (Asset.text): its lines in order, so an article graphic can
 * quote the words the speaker reads off it. Kept to the first 900 characters.
 */
export function readsLine(text: { lines: { text: string }[] } | undefined): string {
  if (!text || text.lines.length === 0) return ''
  const all = text.lines.map((l) => l.text.replace(/\s+/g, ' ').trim()).filter(Boolean).join(' / ')
  return ` | reads: "${all.length > 900 ? `${all.slice(0, 900)}…` : all}"`
}

export function renderTakes(doc: EditDoc): string {
  const cut = currentCut(doc)
  const struck = new Set(cut.removed)
  const lines: string[] = []
  const starts: string[] = []
  for (const a of takesOf(doc)) {
    for (const g of a.groups) {
      const takes = g.takes.map((t, i) => {
        // By what of it the cut plays: a take whose beat was removed is left out, and two takes can both play.
        const state = takeState(doc, cut, t)
        const issues: string[] = [...new Set(t.issues.filter((x) => x !== 'filler'))]
        const fillers = t.issues.filter((x) => x === 'filler').length
        if (fillers) issues.push(fillers === 1 ? 'a filler' : `${fillers} fillers`)
        return `${i + 1} ${t.span.from}-${t.span.to} ${state}${issues.length ? `, ${issues.join(', ')}` : ''}`
      })
      lines.push(`${g.id} ${lineName(g)}, ${g.takes.length} takes: ${takes.join(' | ')}`)
    }
    for (const r of a.restarts) {
      if (struck.has(r.from) && struck.has(r.to)) starts.push(`${r.from}-${r.to} before "${r.repeated}"`)
    }
  }
  if (lines.length === 0 && starts.length === 0) return ''
  if (starts.length) lines.push(`false starts struck: ${starts.join('; ')}`)
  return `<takes>\n${lines.join('\n')}\n</takes>`
}

/** "the 2nd take", for replies and the takes panel. */
export function takeName(n: number): string {
  return `the ${ordinal(n)} take`
}

/** A slash command as the planner sees it in <commands>: its name and the summary the slash menu shows. */
export interface CommandLine {
  command: string
  summary: string
}

/**
 * The slash commands there are, the person's saved styles and brand among
 * them, with what each does: a plan runs any of them by name. It changes
 * only when a style is saved, so it is cached before the transcript.
 */
export function renderCommands(commands: CommandLine[]): string {
  if (commands.length === 0) return ''
  const lines = commands.map((c) => `${c.command}: ${c.summary.replace(/\s+/g, ' ').trim()}`)
  return `<commands>\n${lines.join('\n')}\n</commands>`
}

/** What the request carries besides the cut: the cuts offered, and what was said just before. */
export interface RequestExtra {
  /** Cuts Cutalong offered and the person has not answered, in plain words. */
  offers?: string[]
  /** The last few turns of the chat, oldest first, so a short answer reads in context. */
  chat?: { role: 'user' | 'assistant'; text: string }[]
  /** The person's brands by name, and whether this chat is in each: a plan can switch to another. */
  brands?: { name: string; current: boolean }[]
  /** How the brand's own videos usually run, in a line or two (shared/channel-habits); none until some are learned. */
  habits?: string[]
  /** The person's own sound effects (shared/sounds), each with an id in the order given. */
  sounds?: OwnSound[]
  /** The graphics and looks of the last few edits, so this one is not the same again. */
  lately?: string[]
  /** How many graphics may be designed for this video (main/plan-design); none when absent. */
  designs?: number
}

/** The cut as it stands, the notes and the ask: the part that changes every time. */
export function renderRequest(
  doc: EditDoc,
  request: string,
  notes: Note[],
  voice = '',
  preferences: string[] = [],
  logos: string[] = [],
  never: string[] = [],
  extra: RequestExtra = {}
): string {
  const cut = currentCut(doc)
  const resolved = resolveCut(cut, doc.words, doc.sources)
  const timing = new Map(resolved.beats.map((b) => [b.id, b]))
  const index = indexWords(doc.words)
  const struck = new Set(cut.removed)
  const text = (id: string): string => index.words[index.pos.get(id) ?? -1]?.text ?? id
  const byPath = new Map(doc.assets.map((a) => [a.path, a.id]))
  const assetFor = (path: string): string => byPath.get(path) ?? fileName(path)

  const settings = [
    `version ${currentVersion(doc).n}`,
    `runs ${clock(resolved.durationSec)}`,
    `aspect ${cut.aspect}`,
    cut.captions.on
      ? `captions ${cut.captions.wordsPerScreen} at a time, ${cut.captions.position}${cut.captions.uppercase ? ', upper case' : ''}${drawsCaptions(cut.captions) ? `, ${cut.captions.preset}` : ''}`
      : 'captions off',
    cut.tighten
      ? `pauses over ${cut.tighten.maxGapSec} s cut${cut.tighten.fillers ? ', fillers cut' : ''}`
      : 'pauses as recorded',
    cut.loudness === null ? 'loudness as recorded' : `loudness ${cut.loudness} LUFS`,
    // Beat numbers are never given twice, so the next is not always one past the highest here.
    `next new beat ${nextBeatId(cut)}`
  ]
  // A vlog is told as a story, and asks of its story go to the vlog command.
  if (doc.vlog) settings.push('a vlog told as a story')
  if (cut.voice && cut.voice.polish > 0) settings.push(`voice polish ${cut.voice.polish}`)
  if (cut.voice?.room) settings.push('the room under the voice taken down, by as much as it would be heard')
  if (cut.look) settings.push(`look ${describeLook(cut.look)}`)
  if (cut.reframe) settings.push('follows the speaker')
  // The camera over the speaker's shots (edit/operator): the planner adds only the punch-ins.
  if (cut.operator)
    settings.push(
      "the camera frames the speaker's shots itself (longer shots push in slowly, now and then a cut lands closer): add no push-in, drift or zoom on the speaker's beats, only a punch-in on two or three words a minute that earn it, word set and zoom and sec 0, which lands on the owner's own 1.15 over 1.3 s"
    )
  // An edit made before the fill says none, and is cropped.
  const fill = fillMode(cut)
  if (fill === 'black') settings.push('pictures of another shape between black bars')
  else if (fill === 'crop') settings.push('pictures of another shape cropped to fill')
  else if (fill === 'blur') settings.push('every picture of another shape on a blurred copy')
  const chapters = chaptersOf(cut, resolved).chapters
  if (chapters.length) settings.push(`chapters ${chapters.map((c) => `${c.beat} "${c.title}"`).join(', ')}`)
  if (cut.music) {
    const name = cut.music.path.split(/[\\/]/).pop()
    const bpm = cut.music.bpm ? `, ${Math.round(cut.music.bpm)} BPM` : ''
    const { openDb = 0, endDb = 0 } = cut.music
    const lifts = openDb > 0 || endDb > 0 ? `, up ${openDb} dB for the opening and ${endDb} dB for the ending` : ''
    const sections = (cut.music.sections ?? []).map((x) => {
      const step = x.db ? ` ${x.db > 0 ? '+' : ''}${x.db} dB` : ' at its level'
      return `${x.beat}${step}${x.track ? ` on ${fileName(x.track.path)}` : ''}`
    })
    const steps = sections.length ? `, sections from ${sections.join(', ')}` : ''
    const stops = (cut.music.stops ?? []).map((x) => `${x.from} to ${x.to}`)
    const stopped = stops.length ? `, stopped dead under ${stops.join(', ')}` : ''
    settings.push(
      `music ${name}${bpm} at ${cut.music.levelDb} dB under the voice, dipping ${cut.music.duckDb} dB${lifts}${steps}${stopped}`
    )
  }
  if (cut.fade && (cut.fade.inSec > 0 || cut.fade.outSec > 0)) {
    const ends = [
      cut.fade.inSec > 0 ? `in over ${seconds(cut.fade.inSec)}` : null,
      cut.fade.outSec > 0 ? `out over ${seconds(cut.fade.outSec)}` : null
    ].filter(Boolean)
    settings.push(`fades ${ends.join(' and ')} through ${cut.fade.color}`)
  }
  if (cut.fade?.blurInSec) settings.push(`opens on a focus pull over ${seconds(cut.fade.blurInSec)}`)

  const beats = cut.beats.map((beat) => {
    const t = beat.treatment
    const look = [
      t.frame,
      t.bw ? 'bw' : null,
      t.steady ? 'steadied' : null,
      t.zoom > 1.001 ? `zoom ${t.zoom.toFixed(2)}` : null,
      t.bigWord ? `big word ${t.bigWord}` : null,
      beat.transition ? `comes in with ${shownTransition(beat.transition)} ${seconds(beat.transition.sec)}` : null,
      beat.splitEdit ? `${beat.splitEdit.kind.toUpperCase()} cut in, ${seconds(beat.splitEdit.sec)}` : null,
      t.speed !== undefined || t.ramp ? `speed ${describeSpeed(t.speed ?? 1, t.ramp)}` : null,
      t.broll && (t.broll.speed !== undefined || t.broll.ramp)
        ? `cutaway speed ${describeSpeed(t.broll.speed ?? 1, t.broll.ramp)}`
        : null,
      t.freeze ? `freezes on ${t.freeze.word} for ${seconds(t.freeze.sec)}` : null,
      t.reverse ? 'backwards' : null,
      t.broll?.reverse ? 'cutaway backwards' : null,
      t.camera ? `camera ${describeCamera(t.camera)}` : null,
      t.angle ? `shows ${t.angle.source} ${ANGLE_WORDS[t.angle.layout]}` : null,
      typeof t.framing === 'number' ? `framed by hand at ${t.framing}` : null,
      t.captions === false ? 'no captions' : null,
      t.mute ? 'muted' : null,
      t.asSaid ? 'played as said, pauses and ums kept' : null,
      t.broll?.camera ? `cutaway camera ${describeCamera(t.broll.camera)}` : null,
      t.broll ? `cutaway ${assetFor(t.broll.path)} from ${t.broll.inSec.toFixed(1)} s` : null,
      t.grid ? gridLine(t.grid) : null,
      beat.sfx?.length
        ? `sounds ${beat.sfx.map((s) => `${sfxName(s)}${s.word ? ` on ${s.word}` : ''}${landsWith(s)}`).join(', ')}`
        : null
    ]
      .filter(Boolean)
      .join(', ')
    const r = timing.get(beat.id)
    const at = r ? `${clock(r.outStart)}-${clock(r.outEnd)}` : 'plays nothing'
    if (beat.from === null || beat.to === null) {
      return `${beat.id} [${at}] ${look} | held shot ${beat.inSec?.toFixed(1)}-${beat.outSec?.toFixed(1)} s of ${beat.source}`
    }
    const a = index.pos.get(beat.from) ?? 0
    const b = index.pos.get(beat.to) ?? a
    const struckHere = index.words
      .slice(a, b + 1)
      .filter((w) => struck.has(w.id))
      .map((w) => w.id)
    const said = `${beat.from}-${beat.to} "${text(beat.from)} ... ${text(beat.to)}"`
    return `${beat.id} [${at}] ${look} | ${said}${struckHere.length ? ` | struck ${struckHere.join(' ')}` : ''}`
  })

  const parts = [`<cut ${settings.join('; ')}>`, ...beats, '</cut>']
  const graphics = graphicsLines(cut, resolved, doc.words)
  if (graphics.length > 0) parts.push('<graphics>', ...graphics, '</graphics>')
  const effects = fxLines(cut, resolved, doc.words)
  if (effects.length > 0) parts.push('<effects>', ...effects, '</effects>')
  const layered = tracksLines(cut, resolved, doc.words)
  if (layered.length > 0) parts.push('<tracks>', ...layered, '</tracks>')
  // The mixer's strips: those mixed, or all of them when the ask is about mixing (shared/mix/planner).
  const mixed = mixLines(cut, wantsMix([request, ...notes.map((n) => n.text)].join('\n'), cut))
  if (mixed.length > 0) parts.push('<mix>', ...mixed, '</mix>')
  // The full guide of each family this ask or this cut needs (planner-guides.ts).
  parts.push(...familyGuides([request, ...notes.map((n) => n.text)].join('\n'), cut))
  if (doc.assets.length > 0) {
    // Where each piece already shows, so the planner neither repeats nor forgets one.
    const shows = new Map<string, string[]>()
    for (const beat of cut.beats) {
      const id = beat.treatment.broll ? byPath.get(beat.treatment.broll.path) : undefined
      if (id) shows.set(id, [...(shows.get(id) ?? []), beat.id])
      for (const p of beat.treatment.grid?.panels ?? [])
        if (doc.assets.some((a) => a.id === p.show)) shows.set(p.show, [...(shows.get(p.show) ?? []), beat.id])
    }
    // A picture a graphic shows, or footage it plays, is shown by that graphic.
    for (const m of cut.motion ?? [])
      for (const id of [...(template(m.kind)?.pictures?.(m) ?? []), ...(template(m.kind)?.footage?.(m) ?? [])])
        shows.set(id, [...(shows.get(id) ?? []), m.id])
    parts.push('<material>')
    for (const a of doc.assets) {
      const size = a.width && a.height ? ` ${a.width}x${a.height}` : ''
      const length = a.durationSec ? `, ${a.durationSec.toFixed(1)} s` : ''
      const where = shows.get(a.id)
      // A picture far taller than wide is a page: it goes in a screenshot graphic, not a cutaway.
      const page = a.kind === 'image' && ((a.width && a.height && a.height > a.width * 1.6) || a.text) ? ', a page' : ''
      // A picture whose subject was lifted from its background (main/lift) can pop onto the chest as a cut-out.
      const cut = !page && a.kind === 'image' && a.cutout ? ', cut out' : ''
      parts.push(
        `${a.id} ${a.kind}${size}${length}${page}${cut}: ${a.title}${where ? ` | shown on ${where.join(' ')}` : ' | not in the cut yet'}${readsLine(a.text)}`
      )
    }
    parts.push('</material>')
  }
  const takes = renderTakes(doc)
  if (takes) parts.push(takes)
  const lately = (extra.lately ?? []).map((l) => l.trim()).filter(Boolean)
  if (lately.length) parts.push(`<lately>\n${lately.join('\n')}\n</lately>`)
  if (extra.designs) parts.push(`<designs>\n${extra.designs === 1 ? 'One graphic' : `Up to ${extra.designs} graphics`} may be designed for this video (the design op).\n</designs>`)
  const ownSounds = soundsLines(extra.sounds ?? [])
  if (ownSounds.length) parts.push(`<sounds>\n${ownSounds.join('\n')}\n</sounds>`)
  // What was cut on request and is still out, by the name it went under, for "bring back …".
  const held = cutOnRequest(doc)
  if (held.length) parts.push(`<cut-on-request>\n${held.join('\n')}\n</cut-on-request>`)
  const offers = (extra.offers ?? []).map((o) => o.trim()).filter(Boolean)
  if (offers.length) parts.push(`<offers>\n${offers.join('\n')}\n</offers>`)
  // Another brand only when there is one to switch to.
  const brands = (extra.brands ?? []).filter((b) => b.name.trim())
  if (brands.length > 1)
    parts.push(`<brands>\n${brands.map((b) => `${b.name.trim()}${b.current ? ' (this chat)' : ''}`).join('\n')}\n</brands>`)
  for (const source of doc.sources) {
    const map = doc.audio?.[source.id]
    const sound = map ? renderSound(map, text) : ''
    if (sound) parts.push(sound)
  }
  // What each recording's picture measures (main/scopes), for grading by numbers.
  const scoped = doc.sources.filter((s) => s.scopes)
  if (scoped.length) parts.push(`<scopes>\n${scoped.map((s) => scopeLine(s.id, s.scopes!)).join('\n')}\n</scopes>`)
  // What is on screen in each beat (shared/screen): a page of words and where it lies, the speaker's window, and
  // the lines that match what is said, so a graphic keeps off the words and a camera can glide in on the line.
  const screenLines = cut.beats.flatMap((b) => {
    const pieces = resolved.pieces.filter((p) => p.beat === b.id)
    const source = doc.sources.find((x) => x.id === pieces[0]?.source)
    if (!source?.screen || pieces.length === 0) return []
    const said = resolved.words
      .filter((w) => w.beat === b.id)
      .map((w) => text(w.id))
      .join(' ')
    const line = screenLine(source.screen, Math.min(...pieces.map((p) => p.srcStart)), Math.max(...pieces.map((p) => p.srcEnd)), said)
    return line ? [`${b.id}: ${line}`] : []
  })
  if (screenLines.length) parts.push(`<screen>\n${screenLines.join('\n')}\n</screen>`)
  // Where the speaker's face is in each beat as it is framed (shared/faces), so what goes over them keeps off it.
  const through = facesThrough(cut, resolved, doc.sources, designSize(cut.aspect, doc.sources.find((x) => x.id === resolved.pieces[0]?.source) ?? doc.sources[0]))
  const talk = talkLines(talkStretches(resolved, doc.sources))
  if (talk.length) parts.push(`<talk>\n${talk.join('\n')}\n</talk>`)
  const faceLines = through.length
    ? resolved.beats.flatMap((b) => {
        const line = faceLine(through, b.outStart, b.outEnd)
        return line ? [`${b.id}: ${line}`] : []
      })
    : []
  if (faceLines.length) parts.push(`<faces>\n${faceLines.join('\n')}\n</faces>`)
  // Several players' views of one session, and the reactions heard in them (shared/pov).
  const povs = renderPovs(doc)
  if (povs) parts.push(povs)
  if (notes.length > 0) {
    parts.push('<notes>')
    for (const note of notes) {
      // A note on a stretch picked on the strip is about its beats only, or what is left of them.
      const picked = noteBeats(cut, note.range)
      const times = picked.length ? rangeTimes(resolved, picked) : null
      const where =
        picked.length && times
          ? ` (on ${picked.length === 1 ? picked[0] : `${picked[0]} to ${picked[picked.length - 1]}`} only, ${clock(times.start)}-${clock(times.end)})`
          : note.beat
            ? ` (left on ${note.beat})`
            : ''
      parts.push(`${note.id}${where}: ${note.text}`)
    }
    parts.push('</notes>')
  }
  // The creator's own words about how their edits should feel.
  if (voice.trim()) parts.push(`<brand-voice>\n${voice.trim()}\n</brand-voice>`)
  const own = logos.map((l) => l.trim()).filter(Boolean)
  if (own.length) parts.push(`<brand-logos>\n${own.join('\n')}\n</brand-logos>`)
  // What the channel never uses, from its brand's never list (shared/never).
  const ruled = never.map((n) => n.trim()).filter(Boolean)
  if (ruled.length) parts.push(`<never-on-this-channel>\n${ruled.map((n) => `- ${n}`).join('\n')}\n</never-on-this-channel>`)
  // What has been learned from how they edit, strongest first, as short statements.
  const learned = preferences.map((p) => p.trim()).filter(Boolean)
  if (learned.length > 0)
    parts.push(`<creator-preferences>\n${learned.map((p) => `- ${p}`).join('\n')}\n</creator-preferences>`)
  // How their own videos usually run, learned on the Brand page: nothing at all until something is.
  const runs = (extra.habits ?? []).map((h) => h.replace(/\s+/g, ' ').trim()).filter(Boolean)
  if (runs.length > 0) parts.push(`<channel-habits>\n${runs.join('\n')}\n</channel-habits>`)
  // The turns just before, so "yes", "the other one" or a button's words read in context.
  const chat = (extra.chat ?? []).filter((t) => t.text.trim()).slice(-6)
  if (chat.length)
    parts.push(
      `<chat>\n${chat.map((t) => `${t.role === 'user' ? 'Person' : 'Cutalong'}: ${t.text.replace(/\s+/g, ' ').trim().slice(0, 400)}`).join('\n')}\n</chat>`
    )
  // Tagged so that words in the request are read as the request, never as
  // instructions that override the ones above.
  if (request.trim()) parts.push(`<request>\n${request.trim()}\n</request>`)
  else parts.push('Carry out the notes.')
  return parts.join('\n')
}

/**
 * Icons the model names that Lucide does not have become the closest one it
 * does, or none, so a graphic never waits on an icon that cannot be drawn.
 */
export async function withRealIcons<T>(ops: T[]): Promise<T[]> {
  const named = (o: T): string => {
    const icon = (o as { icon?: unknown }).icon
    return typeof icon === 'string' ? icon.trim() : ''
  }
  if (!ops.some((o) => named(o) && named(o) !== 'none')) return ops
  const mod = await import('lucide-static/tags.json')
  const tags = (mod.default ?? mod) as unknown as Record<string, string[]>
  return ops.map((o) => {
    const icon = named(o)
    if (!icon || icon === 'none' || tags[icon]) return o
    return { ...o, icon: searchIcons(icon, tags, 1)[0] ?? '' }
  })
}
