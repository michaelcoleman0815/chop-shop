# Changelog

What changed in each version of Cutalong, newest first. The app shows this in Settings, under Changelog, and GitHub's release notes use each version's section too.

Changes waiting for the next version go under "Unreleased". When the version goes up, rename that heading to the new version and the day it ships.

## 0.7.10 — 2026-12-29

- Sermon clips have new looks, and the old ones are gone: no more square picture on black with a title over it. On a Mac they come in two designs, mixed across the set: a big word standing behind the speaker on their own stage, or the word that matters in a slanted serif in front of them. The picture fills the frame in natural colour with the stage light taken off the face, every word comes as it is said, and none covers a face. On Windows, clips keep small white words on the chest for now.
- Sermon clips sound like the room they were preached in. Taking the noise down no longer hollows out the voice, the quiet parts come up while the loud ones stay the loud ones, and there is no made-up music underneath.
- Only the strong moments are made, up to five from a sermon: thirty seconds to a minute, or a little longer for a story that earns it, making sense on their own, opening on the line that stops you and ending on the one that lands.
- A verse in a bar along the bottom is framed out, and moments said under one on the screen behind the speaker give way to moments with a clear wall.
- Pauses stay in sermon clips, and a join never jumps inside one picture. A side story in the middle of a good one is left out, and stays in the script to put back.
- A clip's captions read right. Each clip is heard again by the best speech model on your computer, so “the guy kind of veered up” isn't written “beared up”. Something said twice in a row, like “every day, every day”, is written twice, so the word after it no longer shows before it is said.
- A clip opens on its own first word, not on the end of the sentence before, and ends on its own last ones. “You know how a tin can sounds” keeps its “You know”. What only leads up to a line is left off, so “What he showed me was that faith is not real faith…” opens on “Faith is not real faith”.

## 0.7.9 — 2026-12-28

- A clip or a full sermon Cutalong made for a church's review page can be changed by asking for it there, like “start on the question” or “smaller words”. Cutalong changes the edit behind it and sends the new version back to the same place, with no window open. It keeps that edit for 30 days, and the sermon's video for a week when there's room. Clips made before this version can't be changed this way.
- Stopping a sermon or a change on the page stops the work on your computer straight away. It used to finish the video it was on first.

## 0.7.8 — 2026-12-27

- Sermons from a church's review page are made with Cutalong closed. Once the page has connected, Cutalong starts with your computer and waits in the menu bar, or by the clock on Windows, with no window, so a sermon added from a phone just starts. The page's button doesn't bring Cutalong up in front of you any more. Quit it from that icon, or turn it off in Settings, under This Mac or This PC.
- With no window open, Cutalong puts its own updates in, once nothing is being made.

## 0.7.7 — 2026-12-27

- Cutalong makes the full sermon for a church's review page, on its own or with the clips. Choose Full sermon there: Claude finds where the message starts and ends and what has nothing to do with it, and it comes back as one video, as wide as it was filmed, cut in the quiet between words, with the room's hiss taken down and the voice brought up.
- A clip no longer ends a word or two early, on “all things are” where “possible” was said.
- The title card on sermon and podcast clips sits above the speaker's head. It used to open over their face in a close shot.

## 0.7.6 — 2026-12-27

- Cutalong makes clips for a church's review page. Paste a sermon there and press Make clips: Cutalong opens, connects by itself, and sends the clips back as it makes them, for as long as it's open. The page's own Claude key picks the moments.
- Sermon clips are picked with what came back in mind. What the pastors approved, sent back or turned down, and why, is kept on your computer and steers the next sermon, with /clipping too.
- Words stay off the speaker’s face in sermon and podcast clips. In a closer shot they sit lower, and where a face fills the frame the clip takes the square picture with its words underneath.
- Ask for B-roll in plain words, like “find me B-roll of a city at night”, or with /broll, before there's any footage or an edit open. What you pick is saved with its credit, ready to use anywhere.
- With your habits on, /tighten keeps the best take of a line said twice, and cuts pauses to the length you do. It used to leave the retakes in.

## 0.7.5 — 2026-12-19

- Cutalong has a panel inside Premiere Pro, for version 25.6 and newer. Install it in Settings, under This Mac, then open Window, UXP Plugins, Cutalong in Premiere. It works from the sequence you have open: ask for the best takes, tighter pauses, a Short, captions or music, look over the script with what would go crossed out, and the cut opens as a new sequence. Your own sequence is never changed.
- A cut made from the panel is sliced from your own clips, so their colour, effects, titles and microphone tracks stay on, and captions go in as Premiere text on a track of their own, so any of them can be retyped or restyled.
- A Premiere project made with /premiere no longer opens with a red out-of-sync mark on its clips: each clip's sound now starts on the same part of a frame as its picture.
- A camera left running for a while before you start talking is no longer taken for B-roll when you drop it in beside a screen or audio recording of the same take. It's the picture, and the recording goes under it as the sound.

## 0.7.4 — 2026-12-15

- Claude Code can make a whole edit, from your raw files to the finished export, without you setting anything up in Cutalong first. Tell it which videos or folder to use: it starts the chat, works out which file is you talking, which has the better sound and which is B-roll, and makes the first cut. Cutalong needs no AI key for it, and your words are transcribed on your own computer unless you chose a transcription service in Settings.
- Claude Code can run Cutalong's own commands, such as /takes, /tighten, /shorts, /reframe, /length, /music and /all, each as a version you can undo.
- Claude Code can add footage to an edit you have: more talking on the end, better sound under it, B-roll and pictures to place, or another camera of the same take.
- Cutalong and its Claude Code skill can be installed with one pasted line, on a Mac or Windows. It's on cutalong.io, under Edit from Claude Code.
- A whip is now one fast, blurred pan with the cut hidden inside it, and it works at any join, even where you talk straight through.
- The camera no longer punches in during the last second of a shot, or the first second after a transition.
- The circle that points something out is bolder, with a thin white edge, so it shows on a busy page.

## 0.7.3 — 2026-12-13

- An export with video inside a graphic, such as two phone clips side by side, no longer freezes. Each clip was read far ahead of the drawing, which filled the computer's memory and, on a nearly full disk, could stall the export for good; now only a few frames are read ahead.
- Graphics take a third of the disk space while an export runs, so a video with clips in its graphics needs much less room free.
- A phone's HDR video inside a graphic, a Pixel's for one, shows its true colours instead of looking grey and washed out, as it already did as a cutaway.

## 0.7.2 — 2026-12-13

- A vertical video that follows you no longer jolts. The frame used to stop dead at every step as it kept up with you; now it moves on one smooth path, holds still through a nod or a small sway, and speeds up and slows down gently when you really move.
- When you pace, as a preacher does, the frame keeps you near its middle while it moves, even punched in close, instead of letting you drift towards the edge.

## 0.7.1 — 2026-12-13

- Cuts start on your word, not the breath before it. Where a line follows a pause, the click of your lips and the breath in are left out, and a word whose last sound runs on past where it was written down ends where that sound does.
- Numbers you say keep their whole sound. "2025" takes longer to say than to write, and its end is no longer cut off or taken for an "uh".
- Tightening takes the room out where two parts of your edit meet as well as inside them, so a tight cut has no small pauses of nothing between lines. Room you gave a part yourself stays.
- Asking for a running time can drop one line in place of another, where no single line fits what is left to take off.
- A character can act out what you said: a picture of a body with no head, with your channel's picture as its round head, rises in from under the frame on a whoosh, and the next one comes in from the side.
- A caption held over a pause clears when the picture cuts to another shot, instead of hanging over the next one.
- Lower-case captions keep the capital on God, Jesus, Christ, Lord, Father, Holy Spirit and the Bible.
- Plain one-word captions leave out "mm-hmm", as they do "um" and "uh".
- The caption file made for your upload matches the captions in the video where the picture cuts.
- Fixed: an export with music could hang at the very end when the track ran out just after the video did.
- Fixed: a long cut exported in parts could fade its sound out and in again in the middle of a word where two parts met.

## 0.7.0 — 2026-12-10

- Sound effects that sound like a person chose them. The ones Cutalong picks come from your own sound folders, real recordings before anything named synthetic or digital, and peak at -20 dB so they sit under your voice; only a boom or a hit stays up. A list or a set of cards plays a different take for each part where you have several. Where /all finds none of your own for a moment, it leaves it quiet rather than use a made one. /sfx whoosh still gives you a made one when you ask.
- Graphics make a soft sound as they land, but only where three or more things come in one after another, like a list's rows or a set of cards. A title card gets one of its own. /sfx graphics places them, and /sfx graphics off takes them off.
- A sound effect can be just a part of a long recording, such as one pen stroke from a page of writing, in the preview, the export and the Premiere project.
- A music bed that runs as tech channels run theirs: steady under the whole video, louder under your opening hook and up again for the ending. /music stop drops it dead under a line, /music change brings in another track at a section, and /music louder or quieter works on a picked stretch.
- Cuts no longer clip words. Where two words run together, Cutalong finds where one really ends and the next begins from the sound itself, and every jump cut fades over 5 milliseconds so it never clicks.
- Captions, cuts and graphics land on the word, within about a twentieth of a second. Words had been timed up to a third of a second late.
- A video you already cut yourself keeps its own cuts: your camera, a cutaway or a split comes and goes on them.
- A Short opens on your first word and ends on your payoff. /loop makes its end run into its start, and /opener gives it a stacked opening with a title over the seam.
- White one-word captions: lower case, in a bold Helvetica set so tight the letters touch, the same on a Mac and on Windows. Also tech captions (/tech-captions) and seven more small, still looks for tech Shorts.
- Captions come up with the shot they belong to, keep off faces in cutaways as well as yours, and leave out "um", "uh" and the dash after a word you broke off.
- /tech-camera moves your camera as tech videos do: slow pushes, some cuts landing closer, and punch-ins that wait for the word and keep your headroom. Full-screen B-roll then zooms slowly too. Fast moves blur as a camera's shutter sees them.
- On a Mac, B-roll that fills the frame keeps the person in it in the middle as they move.
- A split slides in and out instead of popping on, and switches at once only where your own picture cuts.
- On a Mac, a clip of someone's stream is laid out as streamers' own Shorts are: their camera across the top, the rest of the stream underneath. /clipping does this for clips of your own streams.
- /footage plays someone's TikTok, a screen recording or another channel's clip on a card over grey while you talk.
- Spot blur hides a face, a number plate or an address for as long as you say, and on a Mac it follows the thing as it moves. Type /blur faces, /blur mosaic, or give the box.
- A real article fills the frame, dims everything but the lines you read, and a yellow marker sweeps along the words as you say them. On a Short, the passage is cut from the page and set big enough to read.
- Products, app icons and logos pop in on your chest as you name them, in the apps' own colours. On a Mac, a product photo has its background taken away first. A picture of someone can show as a dark outline with a question mark until you name them.
- Names written in yellow beside someone in your B-roll, with an arrow that follows their face.
- Badges that change as you say each thing (/badge $2, $10, $30), spec cards and benchmark charts that type on (/specs, /bars), a ticked list beside you (/ticks), a card of facts that grows a row at a time, and a like, subscribe and bell.
- Figures that are names, such as 4K and 5G, no longer count up from zero.
- /povs friends edits several players' recordings of one session the way friend groups edit theirs: quick cuts to whoever is talking, a colour each, big captions, and your camera growing on your big reactions.
- Fixed: the checks after planning threw out every graphic that showed one of your own pictures.
- Fixed: on some Macs, a page you added took about a minute to read and then was treated as a photo.
- Fixed: an edit with many blurred camera moves could stop before it started.
- Fixed: caption looks with letters set close together came out of the export at normal spacing.
- Fixed: a clip could run on for seconds after its last word when game sound or music hid the pause after it.

## 0.6.1 — 2026-12-08

- The speech model's download picks up where it stopped when the connection breaks off or goes quiet, up to eight tries, instead of giving up on the first break. On a Windows PC it had stopped at 352 of 488 MB, and the footage came in with no words.
- Footage that still can't be transcribed gets a Try again button instead of a price for an edit with nothing to cut by. What you asked for with it waits and is priced once the words are in, and "try again" typed in the chat does the same.
- A picked kind of video on Start shows what goes at the end of its ask in pale words ("your topic" after "It's about"), so it reads as a blank to fill rather than a prompt cut off. Improve waits until you have filled it, and says so when there is nothing to add rather than seeming to do nothing.
- A long number in a reply's facts, such as 1080×1920, comes down in size to stay on one line instead of breaking in the middle.

## 0.6.0 — 2026-12-04

- Claude Code can edit your chats. In Settings, under This Mac, install Cutalong's skill for Claude Code, then ask Claude Code to tighten an edit, add captions or put a graphic in. It reads the edit as Cutalong's own editor does, makes each change as a new version you see in Cutalong and can undo, looks at stills of the result, and exports. It uses your Claude Code plan, not your Anthropic key. Cutalong keeps the skill up to date each time it updates.
- Start has a row of kinds of video under the box: Talking head, Short, Clips from a long video, Podcast and Vlog. Each writes its ask for you to finish. Improve, beside Send, has Claude write your ask out in full, to read and change before you send it.

## 0.5.0 — 2026-11-25

- Claude looks at frames of your footage before it plans an edit, as well as reading the words.
- Every edit says what it should cost before it starts, and the most it may come to. Anything over 10 cents waits for your OK, and nothing more is started that would go past the most it said. A change soon after an edit costs a few cents. Settings, under AI, has "Tell me the cost first".
- "How hard I work on each edit", in Settings under AI. At Careful and Best, a critic who has not seen the plan scores every graphic and camera move, and what is not good enough is redone. At Best, one graphic is designed for that video alone. Both cost more than Quick, and the price says how much.
- New graphics beside you, along the foot of the frame and across it: figures, lists, quotes, money going from one company to another, timelines and headlines.
- Paper boards that explain an idea, tier lists, a title set behind you, and brand marks in 3D.
- Graphics settle in softly and leave by moving rather than only fading, and one is gone before the next comes in.
- On a Mac, the shot glides over to make room for a graphic and glides back, rather than cutting to a new zoom, and graphics keep clear of your face.
- Each video gets colours and type of its own, unlike your last few.
- A video that was edited before you brought it in keeps its own cuts and its own timing.
- A wide video starts without captions, and they sit small along the bottom when you turn them on. Captions step out of the way of a keyword, and there is a new look for them, Pop (/pop).
- On a Mac, Cutalong reads the lines on a screen recording, and a camera move over one leaves your window where it is.
- Sound effects of your own, in a Sound Effects, Sounds or SFX folder in Music, are used before the made ones.

## 0.4.3 — 2026-11-23

- Every paid call to Claude is now written down against the video it was for, so Cutalong can say what your videos really cost. Settings, under AI, shows the average for a Short and for a long-form video, and the editor's script says what the open video has cost so far.

## 0.4.2 — 2026-11-23

- Settings has one AI section instead of two. Pick Claude or Local AI from the "Edits with" menu, and only what that one needs shows below it.
- Settings has a Changelog that says what changed in each version.
- The first time you open a new version, Settings opens on the Changelog and shows what changed since the version you last opened, however many updates ago that was.

## 0.4.1 — 2026-11-23

- The Windows app is back. 0.4.0's Windows build stopped at its own startup check, so this version ships it.

## 0.4.0 — 2026-11-23

- Layer tracks: clips over and under your edit. They can be video, pictures, words, a solid colour or sound. Each sits on a word or at a time, can have keyframes on any setting, and can be trimmed by hand or by asking.
- Blends that act on your own picture, adjustment clips, and expressions on any keyed setting.
- A Mix tab, with a fader, pan, mute, solo and effects for every sound.
- Particles: snow, sparks, confetti and five more.
- Colour scopes over the preview.
- Masks you draw, mattes cut to the person or an object, and a green-screen key.
- Following an object as it moves and as it changes size.
- 3D: cards, titles with depth, shapes, lights and a moving camera. They look the same in the preview and the export.
- Claude can use all of these when you ask.
- Who is talking is found from their voices, on your computer.
- Podcast clips follow whoever is talking, and an episode can open cold.
- Podcast Shorts are cut the way the most-watched shows cut them, with no flashes at the cuts.
- A quiet sermon is turned up 24 dB at most, and the room is taken down with it.
- A quieter look: no characters, and What I've learned in place of the crew.

## 0.3.9 — 2026-11-22

- Sign in once, and your keys, settings, brands and presets are on every copy of Cutalong.
- Start opens on one question, "What are we editing today?", and the composer.
- Sign-in codes are eight digits.

## 0.3.8 — 2026-11-22

- A clip's first word stays whole.
- A cut after someone starts a line again lands in a pause.

## 0.3.7 — 2026-11-22

- Lines a preacher breaks off and begins again are cut.
- Sermon clips have six more looks.

## 0.3.6 — 2026-11-21

- The editor's chat works again and holds a conversation.
- Glitch, RGB-split and VHS transitions, smooth slow motion, steadying, and graphics pinned to what you hold up.
- Sermon clips read as one piece.
- On a phone, the text box takes the keyboard again when it comes up and goes straight down.

## 0.3.5 — 2026-11-21

- Each clip opens on its line, not on a filler or the run-up before it.
- Captions stay up until the next word, so they never blink off between words.
- Sermon clips have one-word captions in heavy capitals at the middle of the frame.
- A set of sermon clips gets six looks as unlike each other as the churches' own reels.
- A sermon's hook card and title are centred.

## 0.3.4 — 2026-11-21

- Sermon clips are cut to the level of the churches people follow.
- On a phone, listening for ums has a time limit, so it never holds up the transcript.

## 0.3.3 — 2026-11-21

- Cutalong for Windows, beside the Mac.
- Jump cuts are hidden with a punch-in, wide and close in turn.
- Each graphics font shows in its own face on the Brand page.

## 0.3.2 — 2026-11-21

- Every program inside the app keeps working after the app updates itself.

## 0.3.0 — 2026-11-21

- A new look, on set: the welcome, the stage, preset cards and a setup card.
- Choose the AI that edits with you. Settings is regrouped.
- The ums Whisper leaves out are heard.
- You can edit a Premiere sequence by chat and send it back with its cuts untouched.
- Updates download by themselves and say when one is ready.
- B-roll is offered in the chat, and the editor swaps it.
- Several players' views of one gaming session can be cut together.
- Shorts are aimed at your channel's usual length.
- The phone editor has the word track.
- Nothing typed in reply makes, writes or changes anything until its Yes is tapped.

Versions before 0.3.0 are listed on GitHub's releases page.
