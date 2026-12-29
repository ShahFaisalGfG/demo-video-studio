# Demo Video Studio v1.9.0 - Release Notes

**Status:** Draft · **Platform:** Windows, Linux and macOS · **Agents:** Claude Code, Codex, Cursor and other Agent Skills hosts

---

Demo Video Studio is an Agent Skill that turns a website or desktop workflow into a narrated tutorial, product demo, short, or course lesson, and proves that the final video shows what the narration promises. v1.9.0 makes website videos move like filmed ones: the page is recorded once, and pointer, camera, and timing are drawn afterwards.

---

## Added

- **Film mode.** Set `"motion": "film"` in a recording definition. The pointer lands softly and rests before it clicks, the camera moves in and out without a hard start, and scrolling is eased in the window and inside containers. Everything runs at 60 frames a second, and a zoom stays sharp because the page is filmed larger than the video.
- **The voice leads.** A step starts on the word you name in `cue`. A longer voice makes the clip longer. A new voice or another camera move needs no new recording.
- **New steps.** `point` moves the pointer without a click, `camera` moves the view, and `spotlight` darkens everything around one element.
- **Whole videos from one table.** `film.mjs build` joins recorded clips, moving cards, finished videos, and stills with soft dissolves, one sound track at an even loudness, captions, and chapters. A second folder of voice files replaces the first one scene by scene.
- **Motion check.** Every film clip is measured for hard starts and stops, jumps, missing or doubled frames, and trembling text.
- **Words that must not be seen.** `film.forbid` stops a recording when one of them is on the page.
- **Shared settings.** `"extends"` fills a definition from another file. `locale` and `timezoneId` set the browser's language and time zone.

---

## Changed

- The three browser templates use film mode. Definitions without `"motion": "film"` give the same result as before.
- In `verify-steps.mjs`, `scroll` can move to an element or inside a container.

---

## Upgrading

Say yes when your agent offers the update, then run bootstrap from the updated skill. There is nothing new to download. To use film mode for an existing definition, add `"motion": "film"`, and replace `zoom` steps with `camera` or `spotlight` where you want them timed by the voice. See `references/film.md`.

---

## Requirements

The requirements are those of v1.8.0. A graphics card makes film mode faster but is not needed.
