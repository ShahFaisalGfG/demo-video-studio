# Demo Video Studio v1.9.0 - Release Notes

**Status:** Draft · **Platform:** Windows, Linux and macOS · **Agents:** Claude Code, Codex, Cursor and other Agent Skills hosts

---

Demo Video Studio is an Agent Skill that turns a website or desktop workflow into a narrated tutorial, product demo, short, or course lesson, and proves that the final video shows what the narration promises. v1.9.0 makes website videos move like filmed ones: the page is recorded once, and pointer, camera, and timing are drawn afterwards.

---

## Added

- **Film mode.** Set `"motion": "film"` in a recording definition. The pointer lands softly and rests before it clicks, the camera moves in and out without a hard start, and scrolling is eased in the window and inside containers. Everything runs at 60 frames a second, and a zoom stays sharp because the page is filmed larger than the video.
- **The voice leads.** A step is there on the word you name in `arrive`, or sets off on the word in `cue`. A longer voice makes the clip longer. A new voice or another camera move needs no new recording.
- **New steps.** `point` moves the pointer without a click, `camera` moves the view, and `spotlight` darkens everything around one element.
- **Steps before the clip.** `film.before` opens a record or sets a filter off camera, so the clip starts where its words start. A target can also be inside a frame, such as an email preview. After a click that makes the page grow, `to` brings the place you show back to the middle.
- **Evidence while filming.** Film mode checks the `evidence` of a definition on the very pages it films, and keeps no clip that does not show it.
- **Whole videos from one table.** `film.mjs build` joins recorded clips, moving cards, finished videos, and stills with soft dissolves, one sound track at an even loudness, captions, and chapters. A second folder of voice files replaces the first one scene by scene.
- **A flight through the big picture.** A `flight` scene shows how a product works as a whole: the camera flies through a dark space from light to light, and the steps draw themselves on the words that name them. Words, icons, colors, and order come from your definition, the wind is made on your computer, and the same lights serve as chapter cards. At the close, the lines can run together into one light (`meet`), and the next scene opens out of it.
- **Captions by sentence.** `"captions": { "style": "sentences" }` leaves no one or two words over, and a sound with its `text` is captioned too. `film.mjs plan --captions` lists them before anything is drawn.
- **Motion check.** Every film clip is measured for hard starts and stops, jumps, missing or doubled frames, and trembling text. A click that changes nothing on the page is reported.
- **CC-Gen-Ultimate's voices.** Where that app is installed, `engine: "ccgen"` narrates with its voices, and nothing is installed twice. A voice saved from a person needs their consent recorded in the app.
- **Words that must not be seen.** `film.forbid` stops a recording when one of them is on the page.
- **Shared settings.** `"extends"` fills a definition from another file. `locale` and `timezoneId` set the browser's language and time zone.

---

## Changed

- The three browser templates use film mode. Definitions without `"motion": "film"` move as before.
- **1440p is the default.** A wide video that names no size is finished 1440 pixels high, course lessons and the desktop template included. Set `outputSize` for another size. Shorts, feed videos, and GIFs keep theirs.
- In `verify-steps.mjs`, `scroll` can move to an element or inside a container, and in film mode every step waits for its `readySelector`.
- `verify-narration.mjs` reads the table of a film as well, and no longer takes the silence before a word for a late caption.
- A video gets its name only after its checks pass. One that fails is kept as `NAME.rejected.mp4`, so an earlier good video stays.

---

## Fixed

- **Captions in every script.** Chinese, Japanese, and other scripts without spaces are cut into words and lines where they may break. Captions no longer overlap or end before they begin.
- **Shortened silences stay in step.** `compact-silence.mjs` works frame by frame, so voice, picture, and captions stay together however many gaps a video has.
- **Colors and frame rate.** A new encode keeps the colors its source names, and an edited video keeps its frame rate with the FFmpeg for Linux.
- **Music under a silent video.** `deliver-video.mjs` adds it now, where it left the video silent before.
- **Patching a video.** `patch-video-gop.mjs` copies the sound whole, so it can't shift or lose its end.
- **Desktop recording.** On Windows, a step types letters that the keyboard layout doesn't have. The steps stop when the capture stops.
- **Recording your voice on Linux** uses `arecord` from the package `alsa-utils`.
- **Deleting a cloned voice** also removes its preview, its trials, and the clips of a narration that was stopped.
- **Setup and updates.** A download or install that was stopped halfway is noticed and done again. An update is complete before it replaces the working copy.

---

## Security

A recording definition or a voice folder can come from someone else, so they can do less by themselves:

- A definition reads a variable that looks like an account key only when its name begins with `DEMO_` or `DEMO_VIDEO_VARIABLES` allows it.
- `audioMasteringFilter` takes known sound filters only, and none that write a file.
- A picture check sends pictures to a server on the internet only when `DEMO_VLM_BASE_URL` names it.
- Saved voice data is read as plain values and can't run code.

---

## Upgrading

Say yes when your agent offers the update, then run bootstrap from the updated skill. There is nothing new to download. To use film mode for an existing definition, add `"motion": "film"`, and replace `zoom` steps with `camera` or `spotlight` where you want them timed by the voice. See `references/film.md`.

Some mistakes that passed silently before now stop with a message:

- A variable that isn't set. Write `${NAME}` with braces: without them only names that begin with `DEMO_` are read, and other text such as `$USD` stays.
- A `storageState` file that doesn't exist, unless `authRefresh` makes it.
- `quality.requireEvidence` without `evidence` entries.
- A `loudnorm` in `audioMasteringFilter` whose options have no names. Write `loudnorm=I=-18:TP=-2`.

---

## Requirements

The requirements are those of v1.8.0. A graphics card makes film mode faster but is not needed.
