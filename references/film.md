# Film mode

Film mode records a page once and moves everything afterwards. Set `"motion": "film"` in the recording definition. The browser templates use it; a definition without it is recorded as before.

The recorder walks through the steps without a pointer and without a zoom. It waits off camera until the page has settled and keeps one sharp picture of each state, plus the place and size of every target. A renderer then draws the window, the pointer, and the camera at 60 frames a second, timed by the words of the narration. So:

- **A changed movement, cue, or voice needs no new recording.** Only a changed page, selector, or step does, and film mode finds that out by itself.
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
| `action: "point"` | The pointer goes to an element and does not click. |
| `action: "camera"` | Moves the camera: `"camera": "page"` shows the whole window, `{ "scale": 1.3 }` with a `selector` goes to an element, `{ "to": "stage" }` pulls back until the window floats. |
| `action: "spotlight"` | Darkens the page around the `selector`. It ends with the step's narration, at the phrase in `until`, or after `ms`. Add `camera` to move in on it at the same time. |
| `camera`, `zoom`, `spotlight` on another action | The same, together with that action. `zoom` goes back to the whole window afterwards unless `zoomOut` is `false`. |
| `at` | Where the pointer stops: `{ "x": 0.5, "y": 0.5 }` as shares of the element, or `"beside"` for next to it. `point` uses `"beside"`, so it does not cover the text. |
| `scroll` with `selector` or `to` | Scrolls inside a container by `x` and `y`, or until the element in `to` is comfortably in the picture. Elements outside the picture are scrolled to by themselves; `reveal: false` turns that off. |
| `readySelector` | The step's result is only filmed once this element is visible. |
| `paste` | Text appears at once instead of key by key. |
| `hold` | Milliseconds of rest after the step. |
| `live` | On a `wait`: films the page while it changes, for something that moves by itself. |

Limit camera moves to two in a clip, and let each view stand for two seconds. Use a spotlight only where the narration names one thing. Two moves at the same time are hard to follow.

## Settings

`film` in the definition sets the look and the pace. Everything has a default:

| Setting | Default | Meaning |
|---|---|---|
| `size`, `fps` | `outputSize`, 60 | Size and rate of the video. The width must be divisible by 4. |
| `captureScale` | 1.5 times the video | How much larger the page is filmed than it is laid out |
| `margin`, `radius` | 0.04 of the width, 12 | Space around the window, and its round corners in page pixels |
| `backdrop` | dark blue with a soft light | `color`, `edge`, `glow`, a slowly moving `net`, `parallax`, `border` |
| `bar` | none | A window bar: `{ "url": "Product tour" }` |
| `pointer` | size 28, 700 to 1400 ms, 500 ms rest | `size`, `minMs`, `maxMs`, `restMs`, `rippleMs`, `rippleColor`, `from`; `false` for no pointer |
| `camera` | scale 1.3, 1150 ms, held for 2000 ms | `scale`, `moveMs`, `holdMs`, `within` |
| `push` | 0.025 without camera moves | Slow move in over the whole clip; negative pulls back, 0 is still |
| `enter` | none | The clip opens with the window coming closer: `{ "scale": 0.82, "ms": 1800, "light": "#ffe9b0" }` |
| `timing` | lead 400 ms, tail 3000 ms | `leadMs`, `tailMs`, `holdMs`, `mixMs`, `pageMixMs`, `gapMs` |
| `scroll` | 800 to 1500 ms | `minMs`, `maxMs`, `pixelsPerSecond` |
| `startAt` | top of the page | The clip starts scrolled to this element |
| `css` | none | Styles for the recording only, such as one that hides a development badge |
| `loading` | `aria-busy` and progress bars | More selectors that mean "still loading" |
| `forbid` | none | Words that must not be seen. The recording stops when one is in the picture. |

The `background`, `chrome`, and `stage` settings of a definition count wherever `film` says nothing. In tall and square videos the headline stays where it is and the camera moves inside the window; `camera.within` (`"window"` or `"stage"`) changes that.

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
node "$HOME/.demo_video/scripts/film.mjs" plan demo/tour.film.json
node "$HOME/.demo_video/scripts/film.mjs" build demo/tour.film.json
```

- `voice` speaks the narration of every clip into the last folder of `voices`, and `plan` prints all lengths and warnings without drawing.
- `build` films what is missing, draws what has changed, and encodes the video once, with captions, word times, and chapters beside it. `--only orders,report` works on some scenes, `--record orders` films one again, and `--draft` gives a quick half-size version.
- Paths are relative to the table. A voice file belongs to the scene with its name, such as `orders.wav`.

**Another voice.** Put the new files into the first folder of `voices`. Each one replaces the file of its scene, and scenes without a new file keep theirs. The words of a recorded voice are found by speech alignment, so cues land on them, and lengths follow the new voice. Nothing is filmed again.

A scene also takes `minMs` (shortest length), `leadMs` (when the voice starts), `tailMs`, `transitionMs` (into this scene), `gainDb`, `voice` (a file of its own), and `sounds`: a list of `{ "file", "from", "to", "atMs", "gainDb" }`. For a video, `ms` plays the part in that time without its sound, `smooth: true` draws the frames in between when that slows it down, and `sound: false` leaves its sound out. `film` in the table holds settings for every scene. All sounds are first made equally loud, so `gainDb` is the difference you hear.

## The motion check

Every clip is measured after it is drawn, and the numbers are printed. The check fails when:

- a movement starts or stops hard, or the pointer moves more than 40 page pixels in one frame,
- a frame is missing, doubled while something moves, or jumps,
- the picture strays more than 0.12 pixels from a slow camera move, which is what makes small text tremble.

```bash
node "$HOME/.demo_video/scripts/film.mjs" check demo/<name>.recording.json <video.mp4>
```

A warning such as `step 3 starts 0.9 s after its cue` means that the step before it was still busy. Move the cue to a later word, or take out a camera move.

## How it is drawn

`film-compositor.mjs` runs in the isolated Chromium and draws with WebGL 2. Each frame of the page is resampled at the exact place of the camera, between the pixels. FFmpeg's `zoompan` moves by whole pixels instead: on a slow push of 2.5 percent over ten seconds it strayed 0.67 pixels, the compositor 0.02. Without a graphics card Chromium draws the same picture in software, only slower.
