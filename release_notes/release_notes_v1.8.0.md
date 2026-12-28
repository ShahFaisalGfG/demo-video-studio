# Demo Video Studio v1.8.0 - Release Notes

**Released:** December 2026 · **Status:** Stable · **Platform:** Windows, Linux and macOS · **Agents:** Claude Code, Codex, Cursor and other Agent Skills hosts

---

Demo Video Studio is an Agent Skill that turns a website or desktop workflow into a narrated tutorial, product demo, short, or course lesson, and proves that the final video shows what the narration promises. v1.8.0 makes it easy to start: paste one prompt from the README, or say "set up demo-video-studio", and your agent installs everything and shows you a narrated test video made on your computer.

---

## Added

- **One-step setup.** `studio.mjs setup` checks your computer, lists every download with its size, installs what is missing, then records, narrates, renders, and checks a test video of about ten seconds. It is safe to run again. When something goes wrong it says what to do, and the full output is in `~/.demo_video/setup.log`.
- **Your defaults.** `studio.mjs config` keeps your voice, speed, pauses, and other narration settings in `~/.demo_video/config.json`. They apply to every video that does not choose its own value.
- **Voices.** `studio.mjs voices` lists the 54 Kokoro voices, the Piper catalog, TinyTTS, and your cloned voices, by engine or language. `voices preview` speaks a sample, and `voices get` downloads a voice.
- **Guided voice cloning.** `studio.mjs clone` leads through the consent sentence, the two recordings, and the checks, one step at a time. It names the download size and waits for your agreement. Every consent and voice-match check is unchanged.
- **Status.** `studio.mjs status` shows what is installed, what is missing, and the next step. It also works before setup.
- **Transcript corrections.** Fix a word that speech recognition misheard in a cloned voice's sample without recording again.
- **`--base-url`** passes the address of the running app to the recording commands, in any shell.

Every `studio.mjs` command has `--help`, and `--json` for scripts and agents.

---

## Changed

- `install-skill.mjs` installs for the agents it finds on your computer. Use `--host all` for all four. An existing copy no longer stops the others.
- Narration checking listens in the language of the video's voice, so versions in other languages can be checked too.
- The templates no longer repeat built-in voice settings, so your defaults reach new videos. The browser template's pause after each line follows `bufferMs`, which is 450 ms unless you change it (it was 500 ms).
- Commands in the documentation are one line each and run in PowerShell and in Bash.
- Release, signing, and test instructions moved from the README to `docs/development.md`.

---

## Fixed

- `doctor.mjs` stopped with an error before the first setup.
- `install-skill.mjs --help` installed the skill, and `update-skill.mjs --help` ran an update.
- Packages added by a new version were never installed when `~/.demo_video/package.json` already existed.
- Installation failures printed a stack trace; they now give the reason.
- Narration checking failed with `unexpected keyword argument 'metadata_errors'` on new installs, because a new PyAV release no longer fits faster-whisper. Setup now installs a version that does, and replaces the newer one.
- Voice previews and cloning steps never finished when the home folder is a link to another place.
- Kokoro setup failed when the first Python found was 3.14 or newer, even with a suitable version installed beside it.

---

## Upgrading

Say yes when your agent offers the update, then run bootstrap from the updated skill. Existing recording definitions behave as before, and narration made with 1.7 stays valid until you change its definition or a default it uses. Browsers, models, voices, and caches stay where they are.

---

## Requirements

- Node.js 20 or newer
- Python 3.10 to 3.13; newer versions can be installed beside it. OCR checks need 3.12 or older
- Internet access for the first browser and model download, the Piper voice list, and update checks
- About 2 GB of disk space, or 4 GB with narration checking; more when using local VLMs
- For voice cloning: 5 to 8 GB of free space per engine. NeuTTS Air needs a free Hugging Face login to download.
