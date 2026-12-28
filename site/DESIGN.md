# The Cutalong site: design

One page in four parts, and nothing else on it: the line with the download and a Short made in Cutalong; the app, with
the three things to know before downloading; the lines for Claude Code; the download again. It was cut down to this on
2026-12-28 because the owner found the page before it had too much going on. Before adding anything, ask what a visitor
would do differently after reading it, and leave it out if the answer is nothing.

References, through OpenUI: Granola (one line, one button, the product), Cursor (short words beside a large, real
window; a closing line with one button).

## Pictures

The only pictures are real ones: the owner's Short, and the app as it is in the release people download. Never a drawn
stand-in for the app, a badge, a character or a coloured card. README, "The app's picture", says how it is taken.

## Colour

A neutral page and ink. Coral is the accent and does one job each time it shows: the mark, the playhead in the app's
picture, and the one button to press. Its text is dark, because white on coral is too faint to read. Tokens are in
`src/css/tokens.css`, in light and dark.

## Type

Figtree for everything: headings at 750, tight; words at 17 px. JetBrains Mono for the commands. Both self-hosted.

## Space and motion

A 1120 px container, 152 px between parts (112 and 88 on narrower windows). The Short plays, without sound, while it
can be seen; nothing else moves. With reduced motion it waits, with the player's own controls.

## Voice

Plain words, short sentences, no praise or hype, no exclamation marks, no dashes in copy. "You" for the creator.
