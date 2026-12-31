# Developer Guide

Tests, packaging, signing, and publishing for Demo Video Studio. Nothing here is needed to make videos; start with the [README](../README.md) for that.

## Development & Tests

After changing the skill, run its checks from the repository root:

```bash
node scripts/bootstrap.mjs
node scripts/studio-test.mjs
node "$HOME/.demo_video/scripts/self-test.mjs"
node "$HOME/.demo_video/scripts/release-test.mjs"
python scripts/desktop-runner.py tests/desktop-smoke.recording.json --validate
```

Add `--with-kokoro` or `--with-piper` to the release test to run its narration checks with that engine instead of TinyTTS.

`bootstrap.mjs` syncs the scripts into `~/.demo_video`, so run it again after every edit before testing. `studio-test.mjs` runs from the repository and covers setup planning, user defaults, the voice list, the cloning steps, CC-Gen-Ultimate's voices (with a stand-in for its `ccgen`), and the installer in a temporary home folder, without a network. The self-test covers film mode, which `node "$HOME/.demo_video/scripts/film-test.mjs"` also runs alone, the owned recorder with the human cursor, human path planning, conditional and response-bound actions, cached voice selection, narration pronunciation, audio mastering, pacing analysis, encoder selection, and GOP patching; add `--with-ocr` for OCR evidence or `--with-asr` for pronunciation scoring when the tiny faster-whisper model is cached. The release test runs the media test, which `node "$HOME/.demo_video/scripts/media-test.mjs"` also runs alone (variables, scripts without spaces, caption alignment, patches, silence, merging, music without sound, and the evidence server), and checks paired delivery, that a rejected video never replaces an accepted one, whole-number silence compaction, flash detection, desktop path planning, signed update checks, a full update from a local release server and where installs keep their backups, engine fallback rules, and narration revisions.

[CI](../.github/workflows/ci.yml) runs these checks on Windows, Linux, and macOS for every push and pull request, runs `studio.mjs setup` from nothing on all three, and runs the OCR evidence test on Windows. CI sets `DEMO_VIDEO_NO_UPDATE_CHECK=1`, so bootstrap never contacts the published releases there.

## Versioning & Releases

Demo Video Studio follows [Semantic Versioning](https://semver.org/): `MAJOR.MINOR.PATCH`. The version lives in one place, the [VERSION](../VERSION) file. Releases are tagged `v<version>` and published as **Demo Video Studio v\<version\>** with eight files:

| File | Contents |
| --- | --- |
| `demo-video-studio_<version>_skill.zip` | The skill in one `demo-video-studio` folder, with fixed timestamps so the same source always gives the same zip |
| `demo-video-studio_<version>_skill.zip.sha256` | The zip's SHA-256 checksum |
| `skill-manifest.json` | Name, version, archive name, checksum, and file count |
| `skill-manifest.json.sig` | ECDSA P-256 signature of the manifest, which installed copies check before offering an update |
| `demo-video_<version>_skill.zip`, `.sha256` | The same skill in a `demo-video` folder, for copies installed under the former name |
| `release-manifest.json`, `.sig` | The signed manifest those copies read; their update installs `demo-video-studio` and moves the old copy |

Build both zips, checksums, and manifests locally with:

```bash
python scripts/package-skill.py . ./dist
```

### Update signing key

Every release manifest is signed with one ECDSA P-256 key that belongs to this repository. The private key lives in Doppler (project `demo-video`, the repository's name before the rename, config `prd`, secret `UPDATE_SIGNING_KEY`) and is copied from there to the repository's `UPDATE_SIGNING_KEY` Actions secret; its public half is in `UPDATE_PUBLIC_KEYS` in [scripts/lib/update-check.mjs](../scripts/lib/update-check.mjs). Run these in WSL, where the Doppler and GitHub CLIs are signed in:

```bash
# Copy the key from Doppler to GitHub again (after replacing it, say)
doppler secrets get UPDATE_SIGNING_KEY -p demo-video -c prd --plain | gh secret set UPDATE_SIGNING_KEY --repo ShahFaisalGfG/demo-video-studio
# Print the public half, the form UPDATE_PUBLIC_KEYS in scripts/lib/update-check.mjs holds
doppler secrets get UPDATE_SIGNING_KEY -p demo-video -c prd --plain | openssl ec -pubout
# Sign a local build with it
doppler run -p demo-video -c prd -- python3 scripts/sign_update.py dist/skill-manifest.json --expect scripts/lib/update-check.mjs
```

To replace the key, store a new one in Doppler, release one version signed with the old key whose list holds both public keys, then copy the new key to GitHub. If the key were lost, installed copies could no longer verify updates. Doppler keeps it, with its version history; never commit it or leave a copy in a file.

`scripts/sign_update.py` signs a file the same way the gfgRoyal desktop apps sign theirs, and needs the `cryptography` package. `--expect` stops it when the key's public half is not in the named source file.

### Publishing a release

To release a version:

1. Update [VERSION](../VERSION) and write `release_notes/release_notes_v<version>.md`.
2. Add the version to the [Changelog](../README.md#changelog) in the README.
3. Tag the release commit and push the tag:

   ```bash
   git tag v<version>
   git push origin v<version>
   ```

The [Build and Release](../.github/workflows/build-release.yml) workflow checks that the tag matches `VERSION` and that the release notes exist, runs the full CI suite, packages the skill, signs the manifest, and publishes the GitHub release. It stops before publishing when the `UPDATE_SIGNING_KEY` secret is missing, or when no key in `UPDATE_PUBLIC_KEYS` verifies the new signature. Re-running it, or pushing the tag again, replaces the files of the existing release.
