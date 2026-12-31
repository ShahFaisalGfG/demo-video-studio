<div align="center">

# Demo Video Studio

**An Agent Skill that turns websites and desktop apps into narrated tutorials, product demos, Shorts, and course lessons - framed, captioned, and verified.**

[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)
[![Platform](https://img.shields.io/badge/Platform-Windows%20%7C%20Linux%20%7C%20macOS-0078D4.svg)](#platform-coverage)
[![Latest Release](https://img.shields.io/github/v/release/ShahFaisalGfG/demo-video-studio?color=brightgreen&label=Latest%20Release)](https://github.com/ShahFaisalGfG/demo-video-studio/releases/latest)
[![Agents](https://img.shields.io/badge/Agents-Claude%20Code%20%7C%20Codex%20%7C%20Cursor-8A2BE2.svg)](#supported-agents)
[![Node.js](https://img.shields.io/badge/Node.js-20%2B-339933.svg?logo=nodedotjs&logoColor=white)](#requirements)

</div>

---

Demo Video Studio (skill name `demo-video-studio`, formerly `demo-video`) is a **free, open-source**, portable [Agent Skill](SKILL.md) that turns a website or desktop workflow into a polished MP4. Your agent writes a recording definition, records the flow through Playwright or native screen capture with a cursor that moves like a hand, narrates it with a local Kokoro voice (or your own cloned voice), checks that narration with speech recognition, adds synchronized captions, and checks the encoded video for the evidence the narration promises. One preset turns the same workflow into a YouTube tutorial, a vertical short for Shorts, TikTok, and Reels, a square feed post, or a course lesson. Everything runs on your machine, in an isolated runtime that never touches the project being demonstrated.

> *Show it. Say it. Prove it.*

---

## Table of Contents

- [Demo Video Studio](#demo-video-studio)
  - [Table of Contents](#table-of-contents)
  - [Set Up](#set-up)
  - [Short Requests](#short-requests)
  - [Ready-Made Prompts](#ready-made-prompts)
  - [Who Is This For?](#who-is-this-for)
  - [Why Demo Video Studio?](#why-demo-video-studio)
  - [Features](#features)
  - [Install by Hand](#install-by-hand)
    - [Supported agents](#supported-agents)
    - [Requirements](#requirements)
    - [Updates](#updates)
  - [How It Works](#how-it-works)
  - [Your Defaults](#your-defaults)
  - [Platform Coverage](#platform-coverage)
  - [Application Coverage](#application-coverage)
  - [Local Models](#local-models)
  - [Security](#security)
  - [Contributing](#contributing)
  - [Changelog](#changelog)
    - [v1.9.0 - *next*](#v190---next)
    - [v1.8.0 - December 2026 *(current)*](#v180---december-2026-current)
    - [v1.7.1 - December 2026](#v171---december-2026)
    - [v1.7.0 - December 2026](#v170---december-2026)
    - [v1.6.1 - November 2026](#v161---november-2026)
    - [v1.6.0 - November 2026](#v160---november-2026)
    - [v1.5.0 - October 2026](#v150---october-2026)
  - [License \& Credits](#license--credits)
  - [Support the Project](#support-the-project)

---

## Set Up

Paste this into Claude Code, Codex, Cursor, or another agent that can run commands on your computer:

```text
Install Demo Video Studio from https://github.com/ShahFaisalGfG/demo-video-studio and set it up:
1. Clone the repository into a new temporary folder and run: node demo-video-studio/scripts/install-skill.mjs
   If it says a copy is already installed, ask me before you run it again with --force.
2. Open SKILL.md in the installed folder and follow its "Set up" section. Tell me what will be downloaded and how
   large it is before you start.
3. When setup finishes, show me the test video and suggest what I can ask for next.
Do not install voice cloning. If Node.js or Python is missing, tell me how to install it.
```

Already installed the skill? Say **"set up demo-video-studio"**.

Setup checks your computer, installs everything into `~/.demo_video`, and proves it with a narrated test video of about ten seconds. It needs [Node.js](https://nodejs.org/) 20 or newer and [Python](https://www.python.org/downloads/) 3.10 to 3.13, and about 2 GB of disk space, or 4 GB with narration checking. Voice cloning is a separate choice, and nothing for it downloads until you ask.

---

## Short Requests

| Say | You get |
| --- | --- |
| "Set up demo-video-studio" | Everything installed and tested |
| "Is Demo Video Studio ready?" | What is installed and what is missing |
| "List the voices" or "List the Spanish voices" | Kokoro, Piper, TinyTTS, and your cloned voices |
| "List the CC-Gen voices" | The voices of [CC-Gen-Ultimate](https://github.com/ShahFaisalGfG/CC-Gen-Ultimate), when it is installed |
| "Let me hear af_heart" | A spoken sample |
| "Use af_heart for my videos" | A new default voice |
| "Show my video defaults" | Your voice, speed, and other settings |
| "Clone my voice" | A guided recording, with your spoken consent |
| "List my cloned voices" | The voices you made |

---

## Ready-Made Prompts

Replace the words in capitals and paste. In Claude Code you can start with `/demo-video-studio`, and in Codex with `$demo-video-studio`.

**Product demo**

```text
Make a 60-second product demo of FEATURE at http://localhost:3000 with Demo Video Studio. Show the problem, the steps, and the result. Give me a clean version and a captioned version.
```

**YouTube tutorial**

```text
Make a YouTube tutorial with Demo Video Studio that teaches beginners how to TASK on WEBSITE. Add chapters, captions, a thumbnail, and an intro card with the title "TITLE".
```

**Short, TikTok, or Reel**

```text
Make a vertical short under 45 seconds with Demo Video Studio that shows how to TASK in three steps. Put a headline above the window and use word-highlight captions.
```

**Course lesson**

```text
Make a course lesson with Demo Video Studio about TOPIC, using APP. Start with the goal, explain each step slowly, and end with a recap. Add chapters.
```

**Desktop app**

```text
Record a tutorial of the desktop app APP NAME with Demo Video Studio: open FILE, do TASK, and show the result. Tell me before you take over the mouse and keyboard.
```

**Fix one line**

```text
In the video VIDEO NAME, change the narration line "OLD LINE" to "NEW LINE". Keep the rest as it is, update the captions, and check the narration again.
```

**Change the voice**

```text
Let me hear three calm female voices, then remake VIDEO NAME with the one I pick.
```

**Add a language**

```text
Make a Spanish version of VIDEO NAME: translate the narration and captions, suggest a Spanish voice, and show me the script before you record.
```

---

## Who Is This For?

- **Developers** who need a demo of the feature they just shipped, without opening a video editor
- **Product teams** producing release walkthroughs, onboarding videos, and how-to guides
- **Agencies and freelancers** delivering client demos with clean and captioned versions
- **Trainers and support teams** who keep tutorials current as the product changes
- **Content creators** making YouTube tutorials, Shorts, TikTok and Reels how-tos, and course lessons with word-highlight captions, music, and their own voice

---

## Why Demo Video Studio?

Screen recordings drift out of date, and redoing one by hand means recording, narrating, captioning, and editing all over again. Demo Video Studio makes the video a file your agent can rerun.

- 🎬 **Recorded from a definition** - verified selectors and actions, so the next release is one command away
- 🗣️ **Local narration** - natural Kokoro voices (Piper as the second engine) run offline, cached per sentence, with pronunciation rules for product names
- 🖱️ **Human cursor** - curved, eased reaches timed like a hand, in browser and desktop recordings
- 👂 **Heard, not assumed** - speech recognition checks every narration line and the finished soundtrack against the script
- 💬 **Captions that match the speech** - timed from the narration's own word timings, with word-highlight captions for short-form video, in ASS and SRT
- 📱 **Every format** - 16:9 tutorials, 9:16 shorts, 1:1 feed posts, and course lessons from presets, recorded natively at full resolution
- ✅ **Proof, not hope** - DOM, OCR, and image checks confirm the encoded frames show what the narration says
- 🧪 **Isolated runtime** - browsers, models, and Python environments live under `~/.demo_video`, never in your project

---

## Features

- **Website recording** through Playwright with verified DOM selectors and state-aware actions: `check`, `uncheck`, `clickResponse`, `assert`, `if`, and `upload`
- **Native desktop recording** on Windows, Linux X11, and macOS, with coordinate, ratio, and image-based actions
- **Film mode** - the page is filmed once; pointer, camera, scrolling, and transitions are drawn afterwards at 60 frames a second, start and stop softly, and follow the words of the narration. A new voice or another camera move needs no new recording
- **Whole videos from one table** - recorded clips, moving cards, finished videos, and one voice file for each scene, joined with soft dissolves, captions, chapters, and even loudness
- **Motion check** - every film clip is measured for hard starts, jumps, missing or doubled frames, and trembling text
- **Presentation stage** - a dark stage with window chrome, a large cursor, click ripples, controlled scrolls, and focus zooms, rendered at 2560x1440 for client demos
- **Sharp capture** - the page renders at the output resolution and goes into one near-lossless intermediate, so small text stays crisp (SSIM 0.998 against 0.90 for the previous capture path on a text-heavy page)
- **Creator presets** - `product-demo`, `youtube-tutorial`, `short-vertical`, `square-social`, `course-lesson`, and `app-preview` set the size, stage, captions, loudness, and length limits for each platform
- **Creator delivery** - word-highlight captions, platform loudness, dual-mono stereo for course platforms, a music bed that ducks under the voice, intro and outro cards, chapters for the MP4 and the YouTube description, thumbnails, and 9:16 or 1:1 conversion of finished masters
- **Your own voice** - optional voice cloning with Qwen3-TTS (GPU) or NeuTTS Air (CPU), both Apache-2.0, from a reference recording and a verified consent recording; installs only when you use it
- **Human cursor motion** - curved arcs, minimum-jerk speed, Fitts-law timing, and a small overshoot on long reaches; drawn in the page for browser recordings (no move limit) and driven through the system pointer for desktop recordings, with human typing rhythm and a foreground-window guard
- **Kokoro narration** with the full-precision model and the `am_michael` voice by default, Piper as the second engine, automatic voice selection, tested pronunciation rules, per-step spoken overrides, audio mastering, and a cache that reuses unchanged clips
- **Narration verification** - faster-whisper transcribes every clip and the final soundtrack, compares the words with the captions, measures caption offsets, and lists heteronyms with their phonemes
- **Captions** cut from Kokoro's word timings, or aligned to speech with faster-whisper for other voices
- **Paired delivery** - clean MP4, captioned MP4, ASS, and SRT from one timeline that stays synchronized after cuts and speed changes
- **Fast revisions** - replace audio without re-recording, cut intervals, change speed, and patch a short section of a long H.264 video without a full re-encode
- **Evidence gates** - DOM evidence, OCR and reference-image checks on final frames, and optional semantic checks through a local Qwen3-VL endpoint
- **Quality checks** - blank and loading frame detection, single-frame flash detection, an optional deglitch pass for desktop captures, pacing analysis, whole-number silence compaction, lossless merging of split recordings, and stream checks on the final MP4
- **Hardware encoding** with NVENC, Quick Sync, AMF, or VideoToolbox when it preserves detail, and `libx264` otherwise

---

## Install by Hand

Clone the repository, or download `demo-video-studio_<version>_skill.zip` from the [latest release](https://github.com/ShahFaisalGfG/demo-video-studio/releases/latest), check it against its `.sha256` file, and unzip it. The zip holds one `demo-video-studio` folder.

```bash
git clone https://github.com/ShahFaisalGfG/demo-video-studio.git
```

Install it for every supported agent on this computer:

```bash
node demo-video-studio/scripts/install-skill.mjs
```

Then ask your agent to "set up demo-video-studio", or run the setup yourself:

```bash
node demo-video-studio/scripts/studio.mjs setup
```

`--host codex`, `claude`, `cursor`, or `agents` installs for one agent, `--host all` for all four, and `--destination <folder>` into another skill folder. An existing copy is kept unless you add `--force`, which moves it to `~/.demo_video/backups/` first. Agents load every skill in their skill folder, so backups stay outside it. A copy installed under the skill's former name, `demo-video`, moves to the backups too.

### Supported agents

The skill follows the Agent Skills `SKILL.md` format:

| Agent | Skill folder |
| --- | --- |
| Claude Code | `~/.claude/skills/demo-video-studio` |
| Codex | `~/.codex/skills/demo-video-studio` (or `$CODEX_HOME/skills`) |
| Cursor | `~/.cursor/skills/demo-video-studio` |
| Shared Agent Skills location | `~/.agents/skills/demo-video-studio` |

### Requirements

- Node.js 20 or newer
- Python 3.10 to 3.13. Newer versions can be installed beside it; the skill finds one that fits. OCR checks need 3.12 or older
- Internet access for the first model and browser download
- About 2 GB of disk space, or 4 GB with narration checking, and 1 GB to spare while installing; more when using local VLMs
- For voice cloning (optional): 5 to 8 GB of free space per engine, and an NVIDIA GPU for the fastest engine; NeuTTS Air runs on the CPU

### Updates

`bootstrap.mjs` checks once a day for a newer release and prints one line when there is one, naming the update command. Your agent passes that line on and updates only when you agree; the skill never updates itself. To update yourself:

```bash
node <installed-skill>/scripts/update-skill.mjs
```

The update downloads `skill-manifest.json` and accepts it only when its signature matches a release public key built into the skill. It then checks the archive against the manifest's SHA-256, unpacks it into a new empty folder, and installs it into every supported skill folder that holds an older copy. Each host keeps only its newest backup in `~/.demo_video/backups/<host>/`. Run `bootstrap.mjs` again from the updated skill afterward.

Copies installed as `demo-video` (1.7.0 and earlier) update the same way: their update reads `release-manifest.json`, installs the skill as `demo-video-studio`, and moves the old folder to `~/.demo_video/backups/<host>/`. The runtime keeps its folder, `~/.demo_video`, so browsers, models, voice profiles, and caches carry over.

The check result is kept in `~/.demo_video/update-check.json`, and `studio.mjs status` reports it. A failed check stays silent and never stops bootstrap. Set `DEMO_VIDEO_NO_UPDATE_CHECK=1` to turn the check off.

---

## How It Works

1. You describe the video. The agent follows [SKILL.md](SKILL.md) and confirms the flow, the format, and the voice.
2. It writes a recording definition from a template ([browser](template.recording.json), [short](template.short.recording.json), [course](template.course.recording.json), or [desktop](template.desktop-recording.json)) and checks every step against the running app.
3. It narrates, records, and renders the video, listens to the result with speech recognition, and checks the final frames.
4. It exports the clean and captioned versions. Later changes reuse whatever did not change.

For a new guide, the agent follows the [tutorial direction](references/tutorials.md), for movement and videos of several clips the [film mode guide](references/film.md), for social formats and courses the [creator guide](references/creator.md), and for final files and revisions the [delivery workflow](references/delivery.md). [reference.md](reference.md) holds the schemas and advanced options.

---

## Your Defaults

Your agent changes these when you ask. The same commands work in PowerShell and in Bash:

```bash
node "$HOME/.demo_video/scripts/studio.mjs" config
node "$HOME/.demo_video/scripts/studio.mjs" voices --language english
node "$HOME/.demo_video/scripts/studio.mjs" voices preview af_heart
node "$HOME/.demo_video/scripts/studio.mjs" config set voice af_heart
node "$HOME/.demo_video/scripts/studio.mjs" config reset
```

Defaults are kept in `~/.demo_video/config.json` and apply to every video that does not choose its own value. Each command takes `--help`, and `--json` for scripts.

---

## Platform Coverage

| Capability | Windows | Linux | macOS |
|---|---|---|---|
| Website recording | Supported | Supported | Supported |
| Electron/WebView through a debug URL | Supported | Supported | Supported |
| Native desktop capture | `gdigrab` | X11 `x11grab` | `avfoundation` |
| Native input automation | PyAutoGUI | PyAutoGUI on X11 | PyAutoGUI |
| Hardware video encoding | NVENC, Quick Sync, AMF | NVENC, Quick Sync | VideoToolbox |
| CPU fallback | `libx264` | `libx264` | `libx264` |

Linux Wayland capture varies by compositor and security policy. Use an X11 session, OBS or portal capture, or pass a verified silent recording through `compile-video.mjs --reuse-video`.

macOS native capture requires Screen Recording permission. Native automation requires Accessibility permission. Native UI layouts must remain stable during coordinate or image-based automation.

---

## Application Coverage

- Websites and browser applications use verified DOM selectors and receive the strongest automation and evidence checks.
- Electron, Tauri, and embedded-WebView applications should expose a development or remote-debug URL when possible, allowing the website recorder to use DOM selectors.
- Native Windows, Linux X11, and macOS applications use the desktop recording definition in `template.desktop-recording.json`.
- Mobile applications can be demonstrated through a desktop mirror, emulator, or supplied silent capture.
- Applications protected against capture or automation require a user-supplied recording.

---

## Local Models

- Kokoro v1.0 is the primary narration engine. Its full-precision model and voices (354 MB) download once from the timed `model-files-v1.1` export, are checked against pinned SHA-256 digests, and remain cached; `kokoroPrecision` selects the smaller `fp16` or `int8` model.
- Voice cloning is optional and installs per engine on first use: Qwen3-TTS (about 2.5 GB) or NeuTTS Air (about 3 GB, Hugging Face login required), plus about 4 GB for PyTorch and its libraries and a 400 MB speaker-check model. XTTS-v2 and OmniVoice are available as fallbacks whose weights forbid commercial use. See [references/voice-cloning.md](references/voice-cloning.md).
- Piper is the second engine (`engine: "piper"`, default voice `en_US-ryan-medium`). Engine failures stop the render; another engine runs only when `fallbackEngine` names it.
- faster-whisper aligns captions to speech, scores voice pronunciation, and verifies narration (`large-v3-turbo` by default for verification).
- Qwen3-VL semantic evidence works through an OpenAI-compatible local endpoint. Set `DEMO_VLM_BASE_URL` and optionally `DEMO_VLM_MODEL`.

No remote semantic endpoint is contacted unless `quality.semanticEvidence` is configured.

---

## Security

- Keep credentials in environment variables, never in recording definitions. A definition can read a variable whose name looks like an account key only when you allow it in `DEMO_VIDEO_VARIABLES`.
- Treat recording definitions as executable UI automation and review them before running.
- Use dedicated test accounts and non-production data.
- Use local semantic endpoints for confidential screens.
- Review third-party model licenses before client use.
- Check release checksums before distribution. `update-skill.mjs` installs a release only after its signed manifest and archive checksum match.

See [SECURITY.md](SECURITY.md) for reporting a vulnerability.

---

## Contributing

Contributions are welcome - bug reports, fixes, new capture sources, voices, or a clearer sentence in the docs.

1. **Fork** the repository and clone your fork
2. Create a feature branch: `git checkout -b feature/your-feature`
3. Make your changes and run the checks in the [developer guide](docs/development.md)
4. Commit with a clear message and open a **Pull Request** targeting `main`

Keep credentials, client recordings, and generated media out of commits. For significant changes, please [open an issue](https://github.com/ShahFaisalGfG/demo-video-studio/issues) first to discuss the approach.

---

## Changelog

### v1.9.0 - *next*
- 🎥 **Film mode** - the page is filmed once and moved afterwards: a calm pointer, an eased camera, spotlights, and soft scrolling at 60 frames a second
- 🗣️ **The voice leads** - actions start on the words that name them, and a clip is as long as its voice
- 🎞️ **Whole videos from one table** - clips, moving cards, finished videos, and voices, with a second folder that replaces voices scene by scene
- 🔗 **CC-Gen-Ultimate's voices** - narrate with the voices of the subtitle and dubbing app when it is installed
- 📏 **Motion check** - measures every clip for hard starts, jumps, and trembling text

### v1.8.0 - December 2026 *(current)*
- 🚀 **One-step setup** - say "set up demo-video-studio" to install everything and get a narrated test video
- 🎚️ **Your defaults** - choose a voice, speed, and other settings once for every video
- 🔊 **Voice list and previews** - find Kokoro, Piper, TinyTTS, and cloned voices by language, and hear them first
- 🧭 **Guided voice cloning** - one step at a time, with the same consent and voice checks
- 🪟 **Commands that work everywhere** - the same lines run in PowerShell and in Bash
- 🌍 **Narration checking in the video's language**, not only in English

### v1.7.1 - December 2026
- 🏷️ **Renamed to `demo-video-studio`** - the skill name, folder, release files, and repository now match Demo Video Studio
- 🔄 **Automatic move** - copies installed as `demo-video` update to `demo-video-studio` through their usual update, keeping every model and cache

### v1.7.0 - December 2026
- 🎬 **Demo Video Studio** - the skill's new display name; the skill name stays `demo-video`
- 🔍 **Sharp capture** - native-resolution frames and one near-lossless intermediate replace the VP8 and VP9 passes
- 📱 **Creator presets** for YouTube tutorials, Shorts, TikTok, Reels, feed posts, course lessons, and app previews
- 💬 **Word-highlight captions** timed from Kokoro's own word timings
- 🎵 **Creator delivery** - loudness targets, ducked music, cards, chapters, thumbnails, and 9:16 or 1:1 conversion
- 🗣️ **Your own voice** - optional voice cloning with consent checks, speaker checks, and a watermark

### v1.6.1 - November 2026
- 🔔 **Update notices** - bootstrap checks once a day for a newer release and prints one line naming the update command
- 🔏 **Signed updates** - `update-skill.mjs` installs a release only when its manifest signature and archive checksum match, after you agree
- 🗂️ **Every installed copy updated** across Claude Code, Codex, Cursor, and the shared skill folder, keeping the newest backup of each
- 🩺 **Update status** in `doctor.mjs`, and `DEMO_VIDEO_NO_UPDATE_CHECK=1` to turn the check off

### v1.6.0 - November 2026
- 🗣️ **Kokoro narration by default** with the full-precision model and the `am_michael` voice; Piper is the second engine
- 🖱️ **Human cursor motion** in browser and desktop recordings, with no cursor move limit in the browser
- 👂 **Narration verification** with speech recognition, caption offsets, and heteronym phonemes
- 🔤 **Tested pronunciation rules** - plain capitals, hyphenated letters, audible plurals, and per-step `spokenNarration`
- 🎞️ **Flash detection** in final QA, an optional desktop deglitch pass, and whole-number silence compaction
- 🛡️ **Safer captures** - a foreground-window guard for desktop input, and refusal of recordings whose post-processing failed

### v1.5.0 - October 2026
- 🎓 **Tutorial direction** for demos, how-to guides, and training videos
- 🎞️ **Paired delivery:** clean and captioned MP4s with synchronized ASS and SRT captions from one timeline
- ✂️ **Fast revisions:** replace audio without re-recording, cut intervals, and change speed
- 🗣️ **Cached Piper narration** with working speed control; Piper stays the default and a fallback engine must be configured explicitly
- 🛡️ **Stale-audio detection** and **offline capture reuse** with `--reuse-video`
- 📦 Release archives named `demo-video_<version>_skill.zip`, with a checksum and manifest

[Full release notes →](release_notes/)

---

## License & Credits

Released under the [MIT License](LICENSE) - free to use, modify, and distribute. The skill downloads or invokes third-party tools and models, each under its own license; see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). A tool's license and the license of the media it generates are separate questions, so review the model card of every voice and model before client delivery.

Built with Playwright, testreel, FFmpeg, Kokoro, Piper, faster-whisper, RapidOCR, and PyAutoGUI.

Built with ❤️ by **Shah Faisal** · [Portfolio](https://shahfaisalgfg.github.io/) · [shahfaisalgfg@gmail.com](mailto:shahfaisalgfg@gmail.com)

---

## Support the Project

Demo Video Studio is free and will always stay free. If it saved you an afternoon of recording and editing, here are a few ways to give back:

- ⭐ **Star the repo** - it helps others find the project
- 🐛 **Report a bug** - a flow that won't record is worth an issue
- 💡 **Suggest a feature** - a new capture source, voice, or delivery format
- 🔁 **Share it** - tell a friend or a team that ships demos
- 🛠️ **Contribute code** - see [Contributing](#contributing)

**[★ Star Demo Video Studio on GitHub](https://github.com/ShahFaisalGfG/demo-video-studio)**

---

*Show it. Say it. Prove it.* 🎬
