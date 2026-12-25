# Demo Video: review and creator roadmap

December 2026. Scope: the 1.6.1 skill plus commit `aec0839`. This report reviews the current pipeline, compares it with current tools and models, and proposes the next steps.

**Status (2026-12-04):** the owner approved the roadmap, and v1.7.0 implements recommendations 1 to 7, 9, and 11, the small fixes, the creator presets, and the Demo Video Studio display name. Vertical and square videos are recorded natively instead of cropped, and finished masters convert by blur-fill; a cursor-following crop was not needed. Recommendation 8 (camera springs and pan-follow) and recommendation 10 (choosing the encoder and the verification model by measured speed) remain open; the cloning engine already measures its own speed. Voice cloning follows section 5, with one change the owner asked for: XTTS-v2 and OmniVoice are fallbacks that warn on every run that their weights forbid commercial use, without blocking it.

## Summary

- **Biggest quality gain:** sharper capture. Browser takes pass through Playwright's built-in recorder (VP8 at a fixed 1 Mbps) and then a realtime VP9 intermediate before the final H.264 encode, and a 1920x1080 capture is then upscaled to 2560x1440. Measured on a text-heavy page, today's final frames score SSIM 0.90 against a native QHD capture. The proposed chain scores 0.998, and its final encode runs 2.4x faster.
- **Biggest caption gain:** exact word timings from Kokoro itself. The model file the skill pins has no duration output. The newer export of the same English model (`model-files-v1.1`) has one, and the installed `kokoro-onnx` 0.6.1 can already return per-word timings from it. That makes word-level creator captions exact and can make the Whisper alignment pass optional for Kokoro narration.
- **Biggest audience gain:** creator presets. Add 9:16 and 1:1 exports with cursor-following reframing, caption styles with an active-word highlight, platform loudness, user-supplied background music with ducking, title and end cards, and chapters.
- **Voice cloning:** add it as an optional, lazily installed engine. For anything that may be sold, use only permissively licensed weights: Qwen3-TTS Base on GPU and NeuTTS Air on CPU, both Apache-2.0. XTTS-v2 (CPML) and OmniVoice (CC-BY-NC) are non-commercial.
- **Scope:** keep one skill with a shared runtime and split the guidance into modules. Keep the `demo-video` id. Broaden the description and give it the display name "Demo Video Studio".

## 1. Measurements

Reference PC: Intel Core i7-6700 (4 cores, 8 threads, 2015), 32 GB RAM, Intel HD 530 with Quick Sync, no NVIDIA GPU, Windows 11. This is a useful stand-in for a low-end creator PC.

| Check | Result | Time |
|---|---|---|
| `node scripts/bootstrap.mjs` (warm) | pass | 1 s |
| `self-test.mjs` (with alignment environment) | pass, encoder probe selected `h264_qsv` | 28 s idle (209 s under heavy load) |
| `release-test.mjs` (TinyTTS) | pass | 24 s idle |
| `release-test.mjs --with-kokoro` | pass | 28 s idle |
| CI on `aec0839` (Windows, macOS, Linux) | pass | |

### 1.1 Stage benchmarks

These were measured on an idle machine: total CPU was 9-19% before the run and 8-10% after, mostly an open browser. The scripts, a scratch Kokoro and Whisper timer and an FFmpeg capture-chain test, are not part of the skill. Rerun them on other hardware before quoting the numbers as general.

**Narration and speech recognition.** The passage is 44 words of typical tutorial narration, 15.4 s when spoken. RTF is seconds of work per second of audio: lower is faster, and 1.0 means as long as the audio. Synthesis is the best of 3 runs.

| Stage | Model and settings | Load | Work | RTF |
|---|---|---|---|---|
| Narration | Kokoro v1.0 fp32 (326 MB), `am_michael`, CPU | 2.0 s | 7.4 s (7.4-9.2 s) | 0.48 |
| Narration | Kokoro v1.0 fp16 (177 MB), same voice | 1.7 s | 6.8 s (6.8-7.4 s) | 0.43 |
| Alignment | faster-whisper `tiny.en`, int8, CPU | 1.1 s | 1.6 s | 0.10 |
| Verification | faster-whisper `large-v3-turbo`, int8, CPU | 6.8 s | 15.5 s | 1.01 |

For a 5-minute tutorial on this PC:

- **Narration:** about 2.4 minutes with fp32. fp16 saves about 10% of the time and half the download. Before changing the default, compare fp16 against fp32 by listening and with `verify-narration.mjs`.
- **Verification:** `verify-narration.mjs` runs large-v3-turbo over every clip and again over the final soundtrack, about 5 minutes per pass, so 10 minutes or more in total. It is the slowest stage by a wide margin. Recommendation #10 (pick the verification model by measured speed, and check the soundtrack once at the end) targets it.
- **Alignment:** cheap, about 30 s. Recommendation #2 (Kokoro word timings) removes it for Kokoro narration altogether.

**Capture chain.** The test page is a settings-style page with a dark sidebar, a blue button, and 220 paragraphs of 15 px text. It is scrolled at 120 CSS px/s for 12 s at 30 fps, then each step of today's chain is repeated with the skill's own settings. SSIM compares frames by index against a lossless reference: 1.0 is identical, and Y is brightness detail, where text sharpness shows.

| Step | Encode time (12 s clip) | Size | SSIM Y | SSIM all |
|---|---|---|---|---|
| Today 1: Playwright VP8, 1 Mbps, one thread (vs lossless 1080p) | 6.1 s | 1.57 MB | 0.992 | 0.967 |
| Today 2: testreel VP9 CRF 24 realtime (vs lossless 1080p) | 4.1 s | 7.1 MB | 0.992 | 0.967 |
| Today 3: final x264 slow CRF 18, scaled to QHD (vs the lossless 1080p capture scaled the same way) | 17.2 s | 12.4 MB | 0.987 | 0.969 |
| Today 3 (vs a native QHD capture) | | | 0.908 | 0.904 |
| Upscaling alone: lossless 1080p scaled to QHD (vs native QHD) | | | 0.919 | 0.922 |
| Proposed 1: native QHD frames, x264 ultrafast CRF 12 intermediate | 3.1 s | 4.7 MB | 0.99998 | 0.9999 |
| Proposed 2: final x264 slow CRF 18 from it | 7.3 s | 1.51 MB | 0.9996 | 0.998 |

What this shows:

- **Colors suffer first:** the VP8 step mainly costs color detail (chroma SSIM 0.91-0.92), so colored text, links, and buttons blur first.
- **Capture resolution is the larger loss:** a 1920x1080 capture scaled to 2560x1440 never matches a native QHD capture of the same page (0.92), and the lossy steps lower that to 0.90.
- **The proposed chain is close to lossless:** about 0.998 at a smaller final file. Its final encode is also 2.4x faster (7.3 s against 17.2 s), because it no longer decodes VP9, upscales, or encodes codec noise.

This test isolates the codecs and scaling. Playwright's recorder also drops frames under load, and this test does not include that loss.

**Final encoders** on the same native QHD clip, with the settings the skill uses today:

| Encoder | Used by | Time | Speed | Size | SSIM Y | SSIM all |
|---|---|---|---|---|---|---|
| `h264_qsv` faster, global_quality 20 | `encoder: "auto"` on this PC | 3.8 s | 3.2x | 1.33 MB | 0.9991 | 0.9961 |
| `libx264` veryfast CRF 20 | `compile-video.mjs` default | 4.5 s | 2.7x | 1.34 MB | 0.9991 | 0.9935 |
| `libx264` medium CRF 18 | `deliver-video.mjs` | 6.5 s | 1.8x | 1.44 MB | 0.9996 | 0.9981 |
| `libx264` slow CRF 18 | testreel final | 7.9 s | 1.5x | 1.44 MB | 0.9997 | 0.9982 |

On this PC, Quick Sync beats x264 veryfast on both speed and quality at the same size. x264 slow gains almost nothing over medium (0.0001) for 21% more time. Use the probe from recommendation #10 to confirm on other GPUs before changing the browser starter's `libx264` default.

## 2. Review of the current skill

### Strengths worth keeping

- **Cost and setup:** fully local, with no API keys and no per-render fees, and an isolated runtime under `~/.demo_video` that never touches the target project.
- **Verified narration:** a pronunciation layer, speech-recognition verification of every clip and of the final soundtrack, and stale-audio refusal throughout.
- **Cursor and zoom:** a human cursor drawn in the page, with no cap on moves, and pinch zoom that keeps fixed headers and dialogs in place.
- **Fast edits:** GOP-window patching, whole-number silence compaction, paired clean and captioned delivery from one edit map, and narration clip caching.
- **Releases:** signed releases with an update check.

Competing agent tools such as playwright-recast, screenci, and Clipwise rely on cloud TTS or hosted rendering, and none of them verifies narration against the script.

### Findings

1. **Fixed in `aec0839`:** the new spoken-address rewrite also changed ordinary prose. "the dot com boom" became "the.com boom" in captions, and "Type a dot in the name" became "Type a.in the name". Captions come from `narration`, so the writer had no way to opt out. The fix:
   - A spoken address no longer starts on a determiner, and the suffixes "in" and "us" are left out.
   - Each rewrite is reported in `captionChanges`, which `--review` prints.
   - "dot-com" keeps the word.
   - The self-test covers it.

   The same commit also replaced a client project name in a self-test fixture with the fictional brand used elsewhere in the tests, since the repository is public.
2. **Capture quality chain:**
   - The owned adapter records with `recordVideo`, which Playwright encodes as VP8 at a hardcoded 1 Mbps on one thread (microsoft/playwright#31424).
   - testreel then writes a VP9 intermediate (`-crf 24 -deadline realtime -cpu-used 8`) before its final x264 pass (`-crf 18 -preset slow`).
   - A 1920x1080 capture is then scaled to 2560x1440. QHD output cannot restore glyph edges lost in the first two passes.
   - Playwright 1.59+ provides `page.screencast` with an `onFrame` callback that returns frames. The CSS viewport can stay 1920x1080 while `deviceScaleFactor` 4/3 yields true 2560x1440 pixels.
3. **Kokoro timing data is discarded:**
   - The pinned `model-files-v1.0` export has one output (`audio`), checked locally with ONNX Runtime.
   - The `model-files-v1.1` release republishes `kokoro-v1.0.onnx`, fp16 and int8 with a `duration` output.
   - `kokoro-onnx` 0.6.1, already installed in the skill's venv, exposes `create_timed()` and `create(continuous=True)` when that output exists.
4. **Loudness:** mastering targets -18 LUFS with single-pass `loudnorm`. YouTube plays back at about -14 LUFS, so YouTube makes the narration quieter than other videos rather than louder. That is harmless but leaves headroom unused. Creator presets should target -14 LUFS and -1 dBTP with two-pass `loudnorm`.
5. **Piper 1.9** (December 2026) renamed the Python package to `piper_tts` and keeps the old import as an alias until 2.0. The skill installs `piper-tts>=1.6.0` with no upper bound and calls the `piper` console script, so a 2.0 release could break it without warning.
6. **Address timing with a custom pronunciation:** `align-subtitles.py` joins spoken words such as "google dot com" into one written token, but it builds that spoken form from the written address only. A pronunciation entry inside an address (for example "mail.Nuvora.com" spoken "mail dot New Vora dot com") falls back to interpolation inside the cue. Timing stays within the cue, so this is minor.
7. **Voice selection sample:** `selectVoice` scores a sample built from captions, not from `spokenNarration` overrides. This is minor: scoring compares voices on the same text.
8. **MP4 edit lists:** YouTube's upload guidance asks for no edit lists. Stream-copy merges and GOP patches can leave an `elst` box when a part starts with an offset. This is unverified for this pipeline. Add an `ffprobe` or box check to `verify-video.mjs` before claiming YouTube-ready output.

## 3. Research findings

### Local TTS (state as of 2026-12)

- **Kokoro:**
  - Still v1.0 for English (54 voices); v1.1-zh exists for Chinese.
  - `kokoro-onnx` is at 0.6.1 (August 2026) and adds timed synthesis.
  - The PyTorch `kokoro` package has been dormant since April 2025.
  - The int8 export is noticeably lossy (spectral correlation 0.916 with fp32), so fp32 stays the right default and fp16 is the low-end option.
- **Piper:** the maintained fork, OHF-Voice/piper1-gpl, is at v1.9.0. Recent releases added streaming, multithreading, a `sentence_silence` option, and several new phonemizers.

### Voice cloning: what can ship in a product that may be sold

| Model | Weights license | Commercial | Path | Notes |
|---|---|---|---|---|
| Qwen3-TTS 0.6B / 1.7B Base | Apache-2.0 | yes | GPU | about 3 s reference, 10 languages, 2.5 GB / 4.5 GB downloads |
| NeuTTS Air (Q4/Q8 GGUF) | Apache-2.0 | yes | CPU | English, 3-15 s reference plus transcript, faster than playback on recent laptop CPUs, Perth watermark on by default |
| Pocket TTS (Kyutai, 100M) | CC-BY-4.0, gated | yes, with attribution | CPU | 6 languages; acceptable-use policy forbids cloning without consent |
| ZONOS3-Mini | Apache-2.0 | yes | CPU/GPU (GGUF) | published November 2026, vendor numbers only; benchmark before adopting |
| Chatterbox (Turbo, Multilingual) | MIT | yes | GPU | retired by Resemble AI in 2026; code stays public, unsupported |
| XTTS-v2 | CPML | **no** | GPU | Coqui shut down in early 2024, so no commercial license can be bought |
| OmniVoice | CC-BY-NC | **no** | GPU | |
| F5-TTS, Spark-TTS, Fish S2, Higgs v3, IndexTTS2 | NC or custom | no or unclear | GPU | |

CC-Gen-Ultimate ships XTTS-v2 and OmniVoice. Its license gate (`dubbing.*_terms_accepted`) is the right pattern, but both models block commercial use of the output. This matters for CC-Gen's own 1.0 release as well.

### Creator conventions

- **Screen Studio look:**
  - Overdamped camera springs: Cap's "focused" viewport spring is tension 300, mass 6.75, friction 120 (damping ratio about 1.3).
  - A slightly underdamped cursor: tension 170, mass 1, friction 20.
  - Panning only when the cursor leaves the inner 70% of the frame, with targets averaged over the next 0.5 s.
  - Motion blur on camera moves.
- **Creator captions:**
  - Bold sans in capitals (Montserrat Black or similar), white with a black outline, the active word in yellow (#FDE047) with a brief scale pop, 3-5 words per line.
  - Safe area on 1080x1920: keep text out of the top ~15% and the bottom 25-35%, and inside 10-15% side margins.
  - ASS `\k` tags leave spoken words highlighted; the creator look needs one event per active word.
- **Platforms:**
  - YouTube recommends AAC-LC 48 kHz, closed GOPs, faststart, and 4:2:0.
  - Shorts and Reels allow up to 3 minutes; TikTok allows 10 minutes in the app.
  - YouTube chapters need 00:00 first, at least three timestamps, and 10 s minimum per chapter.
  - YouTube asks creators to disclose voice cloning and may apply the label itself.
- **Music:**
  - Ducking with `sidechaincompress` (threshold about 0.02, ratio 4-8, attack 50-200 ms, release 500-1000 ms) under narration.
  - Pixabay's terms forbid redistributing tracks inside a tool, and YouTube Audio Library terms are per track, so the skill should never bundle music.
  - MusicGen weights are non-commercial. ACE-Step v1 is Apache-2.0 if local generation is ever wanted.
- **Competing tools:**
  - Playwright itself now ships `page.screencast` with chapter cards and action callouts.
  - playwright-recast turns traces into video with cloud TTS, ducking, and auto zoom.
  - screenci uses paid hosted rendering. Clipwise does spring zooms but needs your own narration files.
  - Remotion skills make motion graphics but need a paid license above three people.
  - Tella and Clueso run agents against live products through MCP.
  - What sets this skill apart is local, verified narration and desktop capture. It falls behind on vertical formats, creator captions, music, and camera polish.

Sources: the background research notes for this report cite each claim; key ones are listed at the end.

## 4. Ranked recommendations

Impact is for viewers and creators. Effort: S is under a day, M is a few days, L is a week or more. Weight is what it adds to install size and render time for users who do not use the feature.

| # | Change | Impact | Effort | Weight |
|---|---|---|---|---|
| 1 | **Sharp capture:** record browser takes with `page.screencast` frames at `deviceScaleFactor` = output width / viewport width. Write frames by wall-clock time into an x264 `ultrafast` CRF 12 intermediate, or keep testreel's input lossless. Keep `recordVideo` as a fallback. Compare text crops (SSIM on an OCR region) before switching the default. | Very high: every video gets crisper text and cursor | M-L | Light: no new dependencies; more disk during capture |
| 2 | **Exact Kokoro word timings:** move the pinned Kokoro files to the `model-files-v1.1` export with durations (same voices; pin new digests). Return word times from `kokoro-worker.py` via `create_timed`, store them in the manifest, and build captions from them. Keep Whisper alignment for Piper, cloned voices, desktop takes, and as an opt-in check. | High: exact captions, enables #4, saves the alignment pass | S-M | Light: same model size |
| 3 | **Vertical and square delivery:** add `formats: ["16:9", "9:16", "1:1"]` to `deliver-video.mjs`. Reframing modes: `follow` (crop driven by the recorded cursor log through a critically damped spring with a dead zone and 0.5 s look-ahead), `split` (full UI on top, zoomed action below), and `blur-fill`. Respect platform safe zones. | High: opens Shorts, TikTok, Reels | M-L | Light: FFmpeg only |
| 4 | **Caption style presets:** `captionStyle.preset`: `clean` (today's box, default for tutorials), `creator` (bold capitals, outline, active-word highlight with a 90 ms pop, 3-5 words), and `minimal`. Font size and margins adapt to the format and safe zone. Ship a free font with a license that allows redistribution, or use the system font. | High | M | Light |
| 5 | **Platform loudness:** `audio.target`: `youtube` (-14 LUFS, -1 dBTP), `podcast` (-16), `broadcast` (-23), and the current -18 for internal training. Use two-pass `loudnorm` in delivery. | Medium | S | Light |
| 6 | **Background music with ducking:** `music: { file, volumeDb, duckDb, fadeMs }` in delivery. Supplied by the user only, with the license recorded in the delivery report. Uses `sidechaincompress` keyed by the narration track, plus fades at both ends. | Medium-high for creators | S-M | Light |
| 7 | **Title and end cards, lower thirds, chapters:** render cards as HTML pages through the existing Playwright browser (crisp, brandable, theme tokens), then add them at clip boundaries. Write MP4 chapter metadata and a YouTube description block from scene names, enforcing YouTube's chapter rules. | Medium-high | M | Light |
| 8 | **Camera polish:** spring-eased zoom in and out (overdamped, damping ratio about 1.3), and a pan that follows the cursor while zoomed with a dead zone. Optional click sounds and keystroke labels for shortcuts. Motion blur only if measured cheap. | Medium | M | Light |
| 9 | **Voice cloning engine:** see section 5. | High for creators who want their own voice | L | Heavy, so lazy and opt-in |
| 10 | **Measured speed choices:** extend the encoder probe into a timed probe that encodes a 2 s sample with each available encoder, checks SSIM against x264, and remembers the result per machine. Pick the Whisper verification model by measured speed (large-v3-turbo when fast enough, else small). Section 1.1 has the current numbers. | Medium: speeds up low-end PCs | S-M | Light |
| 11 | **YouTube-ready check:** in `verify-video.mjs`, check for edit lists, closed GOP, 48 kHz AAC, and faststart. | Medium | S | Light |

### Small fixes ready to apply

These are safe and local, and can go in one patch release:

1. Pin `piper-tts>=1.6.0,<2` in `scripts/lib/piper-venv.mjs` (finding 5).
2. Build the spoken form of an address in `align-subtitles.py` with the same pronunciation dictionary as the narration (finding 6), by passing the manifest's spoken text as an extra anchor source.
3. Use `spokenNarration` when building the voice selection sample (finding 7).
4. Add the edit-list check from #11 as a warning first.

## 5. Voice cloning design

Goal: users can narrate in their own voice instead of Kokoro or Piper. Nothing extra is installed for anyone who does not use it.

### 5.1 Engines and licensing

| Engine id | Model | When | Why |
|---|---|---|---|
| `clone-gpu` | Qwen3-TTS-12Hz-0.6B-Base (1.7B on cards with at least 10 GB free) | NVIDIA or AMD GPU that passes a timed probe | Apache-2.0, 3 s minimum reference, strong similarity |
| `clone-cpu` | NeuTTS Air Q4 GGUF through llama.cpp, NeuCodec decoder | any PC | Apache-2.0, faster than playback on recent CPUs, watermark built in |
| `clone-xtts` (opt-in) | XTTS-v2 | personal, non-commercial use only | reuses CC-Gen experience; gated behind an explicit license acceptance that names CPML |

`narrationConfig.engine: "clone"` picks `clone-gpu` or `clone-cpu` by measurement, the way CC-Gen's `fastest_working` does. It times one probe sentence on each available device and keeps the faster one when its synthesis time per second of audio stays under a set limit. The choice is remembered in `~/.demo_video/hardware.json` until the hardware or the model changes. `cloneDevice: "cpu" | "gpu" | "auto"` overrides it. Benchmark ZONOS3-Mini and Pocket TTS against NeuTTS Air on the reference PC before freezing the CPU choice.

### 5.2 Voice profiles and the reference clip

A new script, `scripts/voice-profile.mjs`, manages profiles in `~/.demo_video/voices/<profile>/`, outside every project.

```bash
node ~/.demo_video/scripts/voice-profile.mjs create <profile> --clip my-voice.wav
node ~/.demo_video/scripts/voice-profile.mjs create <profile> --record
node ~/.demo_video/scripts/voice-profile.mjs check <profile>
node ~/.demo_video/scripts/voice-profile.mjs delete <profile>
```

- **`--record`:** records from the default microphone through the bundled FFmpeg (`dshow`, `avfoundation`, or `pulse`) while the user reads a short balanced passage that the script prints (about 30 s). The agent asks before turning on the microphone.
- **`--clip`:** accepts a WAV, FLAC, or MP3 the user owns.
- **Preparation:** decode to 24 kHz mono, trim silence with VAD, and normalize to -20 dBFS RMS. Keep the best 10-15 s of continuous speech, ranked by length times RMS with edge words kept whole, as in CC-Gen's `speakers.py`. Transcribe it with large-v3-turbo; NeuTTS and F5-style models need an exact transcript, which the user confirms in `--review` style output.
- **Checks** (each reported, and any failure stops the profile):

  | Check | Threshold |
  |---|---|
  | Speech after trimming | 6-30 s (warn below 10 s) |
  | Source sample rate | at least 16 kHz |
  | Clipped samples | under 0.1% |
  | Estimated SNR | at least 25 dB, speech RMS against the noise floor between VAD segments |
  | Long pauses | none over 1.5 s |
  | Single speaker | speaker-embedding similarity between the two halves of the clip at or above a calibrated floor |

- **Denoising:** DeepFilterNet runs only when SNR fails, and its result is kept only if speaker similarity to the original stays within a small margin. Denoising can change timbre.
- **Saved files:** `reference.wav`, `transcript.txt`, and `profile.json`. The profile records the source hash, the checks, the embedding, the consent record, the model used, and the creation date.

### 5.3 Consent and safety

- **Own voice by default:** `create` writes a consent sentence with the profile name, the date, and a random four-digit code, for example "I consent to Demo Video narrating in my voice. Today is the fourth of December 2026, code 4821." The user records it, and the skill accepts the profile only when:
  - Whisper hears those words (code included), and
  - the consent recording's speaker embedding matches the reference at or above the calibrated floor.

  This combines the Hugging Face voice consent gate (words) with Azure Personal Voice's speaker match (identity).
- **Licensed voices:** `--rights licensed --evidence <file>` records the permission document's hash for a voice the user has rights to, such as a hired voice actor. The consent recording from that speaker is still required.
- **Agent rules for SKILL.md:**
  - Never build a profile from media the user did not record or license.
  - Never use a public figure's voice.
  - Never extract a reference from a downloaded video.
  - Ask the user to confirm ownership before `create`.
- **Disclosure:**
  - The delivery report and the MP4 metadata (`comment`) say that the narration is a synthetic voice cloned with consent.
  - The delivery output reminds the user to turn on YouTube's "altered or synthetic content" setting.
  - Keep the model's built-in watermark (Perth for NeuTTS) and add AudioSeal for engines without one, after checking AudioSeal's weight license. This also covers the EU AI Act Article 50 marking duty for generated audio.
- **Deletion:** `delete` removes the profile folder and every cached clip made with it. Cached clip keys include the profile hash.

### 5.4 Lazy install, GPU and CPU paths

- **Separate environments:** each engine gets its own venv created on first use, following the `ensureVenv` pattern:
  - `.demovideo_clone_cpu_venv`: llama-cpp-python, neutts, and the NeuCodec decoder.
  - `.demovideo_clone_gpu_venv`: torch for the detected CUDA or ROCm version, and qwen-tts.

  Models download into `.demovideo_voices/clone/` with pinned revisions and SHA-256 checks, matching the Kokoro download helper. `doctor.mjs` reports each part as "installs on first use" with its size, so users who skip cloning install nothing.
- **Worker:** one Python worker per batch speaks JSON lines like `kokoro-worker.py`, so the model and the speaker conditioning load once. It caches speaker latents per profile on disk.
- **GPU:** fp16 backbone, with a free-VRAM check before loading (CC-Gen keeps the codec on the CPU when free memory is under weights + 600 MB). A GPU is used only after a warm-up synthesis succeeds; otherwise it falls back to the CPU, as CC-Gen's XTTS engine does.
- **Low-end CPU:**
  - Q4 GGUF and leave one thread free.
  - Synthesize changed clips only (the existing cache).
  - Estimate total time from the measured synthesis time per second of audio before starting, and suggest Kokoro when the estimate is long.
- **Text preparation:** the espeak-specific rewrites (hyphenated letters, "I-Dees" plurals) suit Kokoro and Piper but not LLM-based voices. `prepareNarration` gets an engine profile: captions and pronunciation entries stay shared, and the espeak transforms apply only to Kokoro and Piper.
- **Runaway guard** (from CC-Gen's XTTS engine):
  - End every chunk with punctuation.
  - Split long text at sentence ends under the model's character limit.
  - Estimate expected duration from character count.
  - Retake a clip longer than 1.8x expected plus 0.5 s at a lower temperature, at most twice, and keep the best take.

### 5.5 Speech-recognition check on cloned audio

`verify-narration.mjs` applies unchanged: it compares the words heard against both the caption and the spoken text. Cloned voices need four additions:

1. **Deletions:** Whisper can fill in a word the voice dropped. Compare with `condition_on_previous_text=False` (already set) and report deletions separately from substitutions. A cloned clip with any deleted content word is retaken.
2. **Run-on and trailing hallucination:** report words heard after the last expected word, and clips longer than the runaway threshold.
3. **Speaker similarity:** embed each clip and compare it with the profile embedding. Flag clips below a floor calibrated from the reference's own half-to-half similarity, so one voice does not get a different absolute threshold than another. SpeechBrain ECAPA (Apache-2.0) runs on the CPU in the alignment venv; CC-Gen's offline WavLM x-vector tool is the reference implementation for calibration.
4. **Retakes:** follow CC-Gen's dubbing loop: retake a failing clip up to twice, keep the best by word match and then by similarity, and list any clip that still fails in the report instead of shipping it silently.

Caption timing for cloned audio uses Whisper alignment (`align-subtitles.mjs`), because cloning models do not expose durations the way the Kokoro export does.

## 6. Widening the audience to creators

### Trigger description (proposed)

```yaml
description: "Create narrated screen tutorials, product demos, how-to guides, and course lessons from a website or desktop app, for YouTube, Shorts, TikTok, Reels, docs, and training. Records the workflow with a smooth cursor and focus zooms, narrates it with local voices (Kokoro or Piper, or your own cloned voice), checks every word with speech recognition, and exports 16:9, 9:16, and 1:1 videos with captions, chapters, intro and outro cards, and music under the voice."
```

This keeps every current trigger ("demo", "tutorial", "how-to", "guide") and adds the words creators use: Shorts, TikTok, Reels, course, voiceover, captions, my own voice. Update `agents/openai.yaml` to match: display name "Demo Video Studio", with a short description for creators.

### Presets

One field sets sensible defaults, and every value stays overridable: `preset: "<name>"` in the recording definition and in `delivery.json`.

| Preset | Format | Captions | Audio | Cards | Pacing |
|---|---|---|---|---|---|
| `youtube-tutorial` | 16:9 2560x1440 | `clean`, burned plus SRT | -14 LUFS, music off | 2 s title card, end card with next step | 130-150 wpm, chapters on |
| `product-demo` (current default) | 16:9 2560x1440 | `clean` | -18 LUFS | none | 60-120 s |
| `short-vertical` | 9:16 1080x1920, `follow` reframing | `creator`, active word, safe zone | -14 LUFS, music on if a file is given | result shown in the first 2 s, no intro | under 60 s, silence compaction 3x |
| `square-social` | 1:1 1440x1440, `split` | `creator` | -14 LUFS | short end card | under 90 s |
| `course-lesson` | 16:9 1920x1080 | `clean` plus SRT | -16 LUFS | lesson title and lower third | chapters required |

### Templates and guidance

- **Templates:** add `template.short.recording.json` and `template.course.recording.json` next to the current ones.
- **`references/tutorials.md`:** add a "creator formats" section covering:
  - a hook in the first three seconds (show the result first),
  - one task per short,
  - the safe zone,
  - when to use vertical versus split layout,
  - music licensing (user-supplied files only),
  - the voice-cloning consent flow.
- **New `references/creator.md`:** the vertical caption, music, and chapter settings, so `SKILL.md` stays short.

### Defaults

- 16:9 QHD stays the default for tutorials and demos.
- Shorts get vertical output with creator captions burned in.
- Music stays off until the user supplies a file.
- The intro stays off for shorts.
- Kokoro `am_michael` stays the default voice. Cloning is never chosen automatically.

## 7. Scope verdict

**Keep one skill. Broaden it and modularize the guidance. Do not split it into a family yet.**

Why:

- **Shared runtime:** every feature shares the runtime (`~/.demo_video`), the narration manifest, the cache, the edit map, and the verifiers. A family of skills would duplicate bootstrap and update logic and split one timeline across tools.
- **Triggering:** one broad description routes better than several overlapping ones ("make a Short of this tutorial" would sit between two skills).
- **Speed:** the skill stays fast and light because heavy parts install only when used (Kokoro on first narration, Whisper on first check, cloning on first `clone`), and progressive disclosure keeps `SKILL.md` short with module references.

**Naming:** keep the skill id `demo-video`. Installed copies, the signed update channel, `update-skill.mjs`, and every existing trigger depend on it. Use the display name "Demo Video Studio" in `agents/openai.yaml`, the README title, and release notes.

Revisit a split only if a module gains its own trigger and its own runtime, for example a standalone "voice profile" tool used by CC-Gen-Ultimate and this skill together.

## 8. Suggested order

1. **Patch release:** the small fixes in section 4, plus #5 and #11.
2. #2 (Kokoro timings), then #4 (caption presets), which builds on it.
3. #1 (sharp capture), behind a flag until the text-crop comparison passes.
4. #3, #6, #7: creator formats, music, cards and chapters, with the presets and templates from section 6.
5. #8 (camera polish).
6. #9 (voice cloning), starting with the CPU engine and the consent flow.

## Key sources

- Playwright `page.screencast`: https://playwright.dev/docs/api/class-screencast ; fixed VP8 bitrate: https://github.com/microsoft/playwright/issues/31424
- kokoro-onnx releases and model files: https://github.com/thewh1teagle/kokoro-onnx/releases ; https://pypi.org/project/kokoro-onnx/
- Piper maintained fork: https://github.com/OHF-Voice/piper1-gpl/releases
- Qwen3-TTS: https://huggingface.co/Qwen/Qwen3-TTS-12Hz-0.6B-Base ; https://arxiv.org/abs/2601.15621
- NeuTTS: https://github.com/neuphonic/neuTTS ; https://huggingface.co/neuphonic/neutts-air
- Pocket TTS: https://huggingface.co/kyutai/pocket-tts ; ZONOS3-Mini: https://huggingface.co/blog/Zyphra/zonos3-mini
- Chatterbox: https://github.com/resemble-ai/chatterbox ; Coqui CPML: https://github.com/coqui-ai/TTS/discussions/4145 ; OmniVoice: https://huggingface.co/k2-fsa/OmniVoice
- Voice consent gate: https://huggingface.co/blog/voice-consent-gate ; Azure personal voice consent: https://learn.microsoft.com/azure/ai-services/speech-service/personal-voice-create-consent
- EU AI Act Article 50 timing: https://www.orrick.com/en/Insights/2026/08/EU-AI-Act-Transparency-OBLIGATIONS-for-AI-Generated-Content-Article-50
- YouTube disclosure: https://support.google.com/youtube/answer/14328491 ; upload encoding: https://support.google.com/youtube/answer/1722171 ; chapters: https://support.google.com/youtube/answer/9884579
- Spring presets ported from Cap: https://github.com/pythonlearner1025/Screen-Studio-Effects ; Screen Studio animations: https://screen.studio/guide/animations
- Short-form safe zones: https://reap.video/blog/short-form-video-safe-zones
- Ducking: https://ffmpeg-cookbook.pages.dev/en/articles/audio-ducking/ ; Pixabay terms: https://pixabay.com/service/terms/ ; ACE-Step: https://huggingface.co/ACE-Step/ACE-Step-v1-3.5B
- ASR on synthetic speech: https://arxiv.org/pdf/2501.11378 ; speaker similarity evaluation: https://github.com/BytedanceSpeech/seed-tts-eval
