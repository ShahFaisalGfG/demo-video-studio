# Film mode

Film mode records a page once and moves everything afterwards. Set `"motion": "film"` in the recording definition. The browser templates use it; a definition without it is recorded as before.

The recorder walks through the steps without a pointer and without a zoom. It waits off camera until the page has settled and keeps one sharp picture of each state, plus the place and size of every target. A renderer then draws the window, the pointer, and the camera at 60 frames a second, timed by the words of the narration. So:

- **A changed movement, cue, or voice needs no new recording.** Only a changed step, selector, or other setting that decides about the pictures does, and film mode finds that out by itself. It cannot know that the page itself or a variable has changed: film again with `capture`, or `--record <scene>` for a build.
- **Loading screens never reach the video.**
- **A zoom stays sharp**, because the page is filmed larger than the video.
- **The clip is as long as its voice.** A longer voice moves the actions with its words and holds the last picture.

Film mode is for web pages. Native desktop capture keeps its own recorder.

## One narrated clip

The usual commands work unchanged: `verify-steps.mjs`, `generate-narration.mjs`, then `compile-video.mjs`. Use `film.mjs render` for a silent clip, or for one clip with a voice file:

```bash
node "$HOME/.demo_video/scripts/film.mjs" render demo/<name>.recording.json --base-url <url> --voice voice/<name>.wav
```

The file it writes is silent; `--voice` sets the timing. `--draft` draws at 30 frames a second.

## Steps

All actions of browser recordings work. These fields and actions are for film mode:

| Field or action | What it does |
|---|---|
| `cue` | When the step starts: a phrase of its narration (`"cue": "open"`), or milliseconds after the narration starts. Without it, the step starts with its narration. |
| `arrive` | Instead of `cue`: the phrase at which the step is there. It sets off early enough that the camera shows the place, the pointer stands on it, or the new page is visible when the phrase is spoken. |
| `action: "point"` | The pointer goes to an element and does not click. |
| `action: "camera"` | Moves the camera: `"camera": "page"` shows the whole window, `{ "scale": 1.3 }` with a `selector` goes to an element, `{ "to": "stage" }` pulls back until the window floats. |
| `action: "spotlight"` | Darkens the page around the `selector`. It ends with the step's narration, at the phrase in `until`, or after `ms`. A second spotlight that follows soon moves over from the first one. Add `camera` to move in on it at the same time. |
| `camera`, `zoom`, `spotlight` on another action | The same, together with that action. `zoom` goes back to the whole window afterwards unless `zoomOut` is `false`. |
| `at` | Where the pointer stops: `{ "x": 0.5, "y": 0.5 }` as shares of the element, or `"beside"` for next to it. `point` uses `"beside"`, so it does not cover the text. |
| `scroll` with `selector` or `to` | Scrolls inside a container by `x` and `y`, or until the element in `to` is comfortably in the picture. Elements outside the picture are scrolled to by themselves; `reveal: false` turns that off. |
| `navigate` with `to` | Opens another address with the element in `to` already in the middle of the picture. |
| `click` with `to` | Once the page has settled, the element in `to` is in the middle of the picture. For a click after which the page grows above the place you show. |
| `selector` with ` >>> ` | Steps into a frame: `iframe[title="Preview"] >>> p`. |
| `readySelector` | The step's result is only filmed once this element is visible. Choose something the page did not have before the click. |
| `paste` | Text appears at once instead of key by key. For a date, time, color, or range field use the action `fill` with its whole value, such as `2027-01-31`. |
| `narration` on `assert` or `if` | The line is spoken over the picture that is there. A line inside `then` or `else` is not spoken; put it on the `if`. |
| `hold` | Milliseconds of rest after the step. |
| `live` | On a `wait`: films the page while it changes, for something that moves by itself. |

**What is shown has to be what is said.** Give every step that shows something named `arrive` with the word that names it: "In the middle is what needs a person" needs the middle in the picture at "middle", not a second later. `cue` starts a movement on a word, so it lands after it. `film.mjs plan --steps` prints when every step sets off, when it lands, and its word, and a step that misses its phrase by more than a quarter of a second gives a warning. The rest after a step gives way when the next phrase comes early; a `hold` you set does not. When a step still lands late, there is more to click than there are words for: open the window in `film.before`, shorten the pointer's way, start the voice a little later with `leadMs`, or lengthen the pauses.

Limit camera moves to two in a clip, and let each view stand for two seconds. Use a spotlight only where the narration names one thing. Two moves at the same time are hard to follow.

## Settings

`film` in the definition sets the look and the pace. Everything has a default:

| Setting | Default | Meaning |
|---|---|---|
| `size`, `fps` | `outputSize`, or 1440 pixels high for a wide page; 60 | Size and rate of the video. Width and height must be even. |
| `captureScale` | 1.5 times the video | How much larger the page is filmed than it is laid out |
| `margin`, `radius` | 0.04 of the width, 12 | Space around the window, and its round corners in page pixels |
| `backdrop` | dark blue with a soft light | `color`, `edge`, `glow`, a slowly moving `net`, `parallax`, `border` |
| `bar` | none | A window bar: `{ "url": "Product tour" }` |
| `pointer` | size 28, 700 to 1400 ms, 500 ms rest | `size`, `minMs`, `maxMs`, `restMs`, `rippleMs`, `rippleColor`, `from`; `false` for no pointer |
| `camera` | scale 1.3, 1150 ms, held for 2000 ms | `scale`, `moveMs`, `holdMs`, `within` |
| `push` | 0.025 without camera moves | Slow move in over the whole clip; negative pulls back, 0 is still |
| `enter` | none | The clip opens with the window coming closer: `{ "scale": 0.82, "ms": 1800, "light": "#ffe9b0" }` |
| `timing` | lead 400 ms, tail 3000 ms | `firstMs` (first movement), `leadMs` (voice), `holdMs` (rest after a step), `restMs` (the least of it before an `arrive`), `gapMs`, `mixMs`, `pageMixMs`, `tailMs` |
| `scroll` | 800 to 1500 ms | `minMs`, `maxMs`, `pixelsPerSecond` |
| `before` | none | Steps that are done before the clip starts, such as opening the record it is about |
| `startAt` | top of the page | The clip starts scrolled to this element |
| `css` | none | Styles for the recording only, such as one that hides a development badge |
| `loading` | `aria-busy` and progress bars | More selectors that mean "still loading" |
| `forbid` | none | Words that must not be seen. Every picture is checked, also those of a scroll and of `live`, and the text of frames; text that is part of an image is not. The recording stops when one is found. |

The `background`, `chrome`, and `stage` settings of a definition count wherever `film` says nothing. In tall and square videos the headline stays where it is and the camera moves inside the window; `camera.within` (`"window"` or `"stage"`) changes that.

The `evidence` of a definition is checked while the clip is filmed, at its `afterStep` or at the end. A clip whose page does not show it is not kept.

Several definitions can share settings: `"extends": "shared.json"` fills every field that the definition leaves out.

`locale` and `timezoneId` set the language and the time zone of the browser.

## A whole video from one table

A build table joins recorded clips, moving cards, finished videos, and stills:

```json
{
  "output": "output/tour.mp4",
  "takes": "captures",
  "voices": ["voice/final", "voice/draft"],
  "transitionMs": 250,
  "audio": { "lufs": -14, "peak": -1 },
  "scenes": [
    { "id": "intro", "video": "media/intro.mp4", "from": 0, "to": 6 },
    { "id": "title", "card": { "title": "Orders", "accent": "#38bdf8" }, "ms": 2500 },
    { "id": "orders", "recording": "demo/orders.recording.json", "chapter": "Orders", "minMs": 9000 },
    { "id": "report", "recording": "demo/report.recording.json", "chapter": "Reports" }
  ]
}
```

```bash
node "$HOME/.demo_video/scripts/film.mjs" voice demo/tour.film.json
node "$HOME/.demo_video/scripts/film.mjs" plan demo/tour.film.json --steps
node "$HOME/.demo_video/scripts/film.mjs" build demo/tour.film.json
```

- `voice` speaks the narration of every clip into the last folder of `voices`, and `plan` prints all lengths and warnings without drawing.
- `build` films what is missing, draws what has changed, and encodes the video once, with captions, word times, and chapters beside it. `--only orders,report` works on some scenes, `--record orders` films one again, and `--draft` gives a quick half-size version from the same recordings. One build runs at a time in a folder. When the motion check finds a fault in a clip, the video is still written, and the command ends with an error until the fault is gone.
- `narrationConfig.sentencePauseMs` lengthens the pause after every sentence of the draft voice, such as 500. It gives the picture time to be seen before the next line.
- Paths are relative to the table. A voice file belongs to the scene with its name, such as `orders.wav`.

**Captions by sentence.** `"captions": { "style": "sentences" }` keeps whole sentences together. A long sentence is split at a comma or a clause, never with one or two words left over, and a short one joins its neighbour. A sound of a scene gets captions as well when you give its words: `"sounds": [{ "file": "intro.mp3", "text": "Welcome to the tour." }]`. `film.mjs plan --captions` prints them with their times, without a build.

**Another voice.** Put the new files into the first folder of `voices`. Each one replaces the file of its scene, and scenes without a new file keep theirs. The words of a recorded voice are found by speech alignment, so cues land on them, and lengths follow the new voice. Word times saved for a draft are not used for a recording that took its place. Nothing is filmed again.

A scene also takes `minMs` (shortest length), `leadMs` (when the voice starts), `tailMs`, `transitionMs` (into this scene), `gainDb`, `voice` (a file of its own), and `sounds`: a list of `{ "file", "from", "to", "atMs", "gainDb" }`. For a video, `ms` plays the part in that time without its sound, `smooth: true` draws the frames in between when that slows it down, and `sound: false` leaves its sound out. `film` in the table holds settings for every scene. All sounds are first made equally loud, so `gainDb` is the difference you hear.

## A flight through the big picture

A scene with `flight` is an animated overview: a camera flies through a dark space from light to light, each light opens into its symbol and its name, and its steps draw themselves along a line of light on the words that name them. Use it to show how a product works as a whole, before or after the screens. Nothing in it is a recording, and nothing is fixed: the words, names, colors, icons, and order come from your definition.

```json
{
  "font": "Georgia, serif",
  "colors": { "space": "#0c1838", "line": "#e9b44c", "text": "#fbeccb" },
  "lights": [
    { "id": "plan", "name": "PLAN", "symbol": "lens", "color": "#a9c6ff", "steps": [
      { "text": "The list", "icon": "list" }, { "text": "The\ncheck", "icon": "check" } ] }
  ],
  "parts": [
    { "id": "T1", "show": "gather", "at": "One part", "narration": "This is the work. One part of it, today." },
    { "id": "T2", "show": "plan", "at": "plan", "steps": ["list", "check"], "narration": "First I plan. I read the list, and I check it." },
    { "id": "T3", "show": "circle", "run": "whole", "dive": "start", "to": "plan", "narration": "That is the whole work. Let us start." }
  ]
}
```

- **In the table:** `{ "id": "overview", "flight": "demo/tour.flight.json" }`. Right after a recorded clip, the camera pulls back out of that clip's window, which shrinks into the light in the middle.
- **`parts`** follow each other in one unbroken flight. `gather` lets the lights take their places on the phrase in `at`. The `id` of a light flies there: `at` is the phrase that opens it, and `steps` holds one phrase for each step, or `null` for a step that comes after the voice. `circle` joins all lights, runs a light around them at `run`, and flies into the light `to` at `dive`. With `meet` in place of `dive` and `to`, the gold lines run together into the light in the middle at that phrase, and the flight ends when it is brightest, for a scene that opens out of the light.
- **Each part has its own voice file,** named by its `id`, which holds letters, digits, dashes, underscores, and dots between them. `film.mjs voice` speaks them, and the times follow whatever voice you put in.
- **A chapter card in the same look:** `{ "id": "card-plan", "flight": "demo/tour.flight.json", "light": "plan", "ms": 2500 }`. Right after the flight it goes on from where the camera arrived.
- **Wind:** every flight has a soft wind, made here from noise. `windDb` sets how loud it is against the voice (-10), and `"wind": false` in the scene leaves it out.
- One to five steps to a light, two or three words each. Break a longer one with `\n`. The icons are `lens`, `plane`, `guard`, `seats`, `pulse`, `customer`, `list`, `check`, `people`, `draft`, `approve`, `send`, `reply`, `watch`, `slower`, `reserve`, `stop`, `seat`, `book`, `team`, `rhythm`, `silence`, `tell`, and `call`. All of them move.
- Tall and square videos show the same width as wide ones, with more of the space above and below.
- `film.mjs plan --steps` prints when each light opens and each step lands. A camera that rests or jumps gives a warning.

## The motion check

Every clip is measured after it is drawn, and the numbers are printed. The check fails when:

- a movement starts or stops hard, or the pointer moves more than 40 page pixels in one frame,
- a frame is missing, doubled while something moves, or jumps,
- the picture follows a slow camera move unevenly by more than 0.12 pixels, which is what makes small text tremble.

```bash
node "$HOME/.demo_video/scripts/film.mjs" check demo/<name>.recording.json <video.mp4>
```

A warning such as `step 3 starts 0.9 s after its cue` means that the step before it was still busy. Move the cue to a later word, or take out a camera move. `step 2 changed nothing on the page` means that the picture was taken before the new page came: the `readySelector` is on the old page as well.

**The words.** Give the table to the narration check. It compares the voice of every scene with its script, and the finished sound and captions with all of them in order. What is heard before the first and after the last caption, such as an opening or a song, is left out.

```bash
node "$HOME/.demo_video/scripts/verify-narration.mjs" demo/tour.film.json --video demo/output/tour.mp4 --srt demo/output/tour.srt
```

## How it is drawn

`film-compositor.mjs` runs in the isolated Chromium and draws with WebGL 2. Each frame of the page is resampled at the exact place of the camera, between the pixels. FFmpeg's `zoompan` moves by whole pixels instead: on a slow push of 2.5 percent over ten seconds it strayed 0.67 pixels, the compositor 0.02. Without a graphics card Chromium draws the same picture in software, only slower.
