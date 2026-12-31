// Voice-cloning engines: a lazily installed, isolated runtime per engine, so a user who never clones installs nothing.
//
// Each engine pins conflicting library versions (NeuTTS needs transformers 5.1, Qwen3-TTS needs 4.57, OmniVoice
// 5.3 or newer), so each gets its own venv under ~/.demo_video. Model files download on first use through
// huggingface_hub at pinned revisions into the skill's own cache. Primary engines carry permissive weights
// (Apache-2.0): Qwen3-TTS for GPUs and NeuTTS Air for CPUs. XTTS-v2 and OmniVoice are fallbacks whose weights
// forbid commercial use; the skill warns about that every time they run and leaves the decision to the user.

import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { demoVideoHome } from './npm-env.mjs';
import { MAX_VOICE_PYTHON_MINOR, ensureVenv, runInstaller, venvReady } from './python-venv.mjs';

const TORCH = ['torch==2.8.*', 'torchaudio==2.8.*'];
const SPEAKER_MODEL = { repo: 'microsoft/wavlm-base-plus-sv', revision: 'feb593a6c23c1cc3d9510425c29b0a14d2b07b1e' };
// The speaker check's model, and an engine's Python libraries with CPU PyTorch as measured for Qwen3-TTS; CUDA builds take more.
const SPEAKER_MODEL_MB = 400;
const CLONE_ENVIRONMENT_MB = 4200;
const LLAMA_CPU_INDEX = 'https://abetlen.github.io/llama-cpp-python/whl/cpu';

export const CLONE_MODELS = {
  'qwen3-tts': {
    label: 'Qwen3-TTS 0.6B Base',
    license: 'Apache-2.0',
    commercial: true,
    prefers: 'gpu',
    languages: ['en', 'zh', 'ja', 'ko', 'de', 'fr', 'ru', 'pt', 'es', 'it'],
    packages: ['qwen-tts==0.1.1', 'soundfile>=0.12,<1', 'resemble-perth==1.0.1'],
    imports: ['qwen_tts', 'soundfile', 'perth'],
    models: [{ repo: 'Qwen/Qwen3-TTS-12Hz-0.6B-Base', revision: '5d83992436eae1d760afd27aff78a71d676296fc' }],
    downloadMb: 2516,
  },
  'neutts-air': {
    label: 'NeuTTS Air (Q4 GGUF)',
    license: 'Apache-2.0',
    commercial: true,
    prefers: 'cpu',
    languages: ['en'],
    gated: 'https://huggingface.co/neuphonic/neutts-air-q4-gguf',
    packages: ['neutts[llama]==1.4.1', 'soundfile>=0.12,<1'],
    extraIndex: LLAMA_CPU_INDEX,
    imports: ['neutts', 'llama_cpp', 'soundfile'],
    models: [{ repo: 'neuphonic/neutts-air-q4-gguf', revision: '0f54a5513ee49708713e49c5122c274df2737047' },
      { repo: 'neuphonic/neucodec', revision: 'a940021324df13a07f44185f0a17c6dac3698179' }],
    downloadMb: 3047,
  },
  xtts: {
    label: 'XTTS-v2',
    license: 'Coqui Public Model License (CPML): non-commercial use only',
    commercial: false,
    prefers: 'gpu',
    languages: ['en', 'es', 'fr', 'de', 'it', 'pt', 'pl', 'tr', 'ru', 'nl', 'cs', 'ar', 'zh', 'ja', 'hu', 'ko', 'hi'],
    packages: ['coqui-tts==0.28.0', 'soundfile>=0.12,<1', 'resemble-perth==1.0.1'],
    imports: ['TTS', 'soundfile', 'perth'],
    models: [{ repo: 'coqui/XTTS-v2', revision: '6c2b0d75eae4b7047358e3b6bd9325f857d43f77' }],
    downloadMb: 1868,
  },
  omnivoice: {
    label: 'OmniVoice',
    license: 'CC BY-NC 4.0: non-commercial use only',
    commercial: false,
    prefers: 'gpu',
    languages: ['600+ languages'],
    packages: ['omnivoice==0.2.1', 'soundfile>=0.12,<1', 'resemble-perth==1.0.1'],
    imports: ['omnivoice', 'soundfile', 'perth'],
    models: [{ repo: 'k2-fsa/OmniVoice', revision: 'c5fdb5ccb189668d56333f77ba2629f4cd7535f4' }],
    downloadMb: 3267,
  },
};
export const CLONE_MODEL_NAMES = Object.keys(CLONE_MODELS);

/** The engine record for a name, with a clear error for an unknown one. */
export function cloneModel(name) {
  const model = CLONE_MODELS[name];
  if (!model) throw new Error(`cloneModel must be one of auto, ${CLONE_MODEL_NAMES.join(', ')}.`);
  return model;
}

let nvidiaGpu;

/** Whether an NVIDIA GPU with a working driver is present (nvidia-smi answers); asked once per process. */
export function hasNvidiaGpu() {
  if (nvidiaGpu === undefined) {
    try {
      nvidiaGpu = execFileSync('nvidia-smi', ['--query-gpu=name,memory.total', '--format=csv,noheader'],
        { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000 }).trim().length > 0;
    } catch {
      nvidiaGpu = false;
    }
  }
  return nvidiaGpu;
}

/** Resolve cloneModel "auto": Qwen3-TTS where an NVIDIA GPU can run it, NeuTTS Air on the CPU everywhere else. */
export function resolveCloneModel(config = {}) {
  const requested = config.cloneModel ?? 'auto';
  if (requested !== 'auto') {
    cloneModel(requested);
    return requested;
  }
  if (config.cloneDevice === 'cpu') return 'neutts-air';
  return hasNvidiaGpu() ? 'qwen3-tts' : 'neutts-air';
}

/** Folder of an engine's isolated Python environment. */
export function cloneVenvDir(name) {
  return path.join(demoVideoHome(), `.demovideo_clone_${name.replace(/[^a-z0-9]+/g, '_')}_venv`);
}

/** Environment for cloning workers: quiet Hugging Face downloads, without telemetry. */
export function cloneEnvironment() {
  return { ...process.env, HF_HUB_DISABLE_SYMLINKS_WARNING: '1', HF_HUB_DISABLE_TELEMETRY: '1' };
}

/** Folder for cloning model files, shared by every project. */
export function cloneModelDir() {
  return path.join(demoVideoHome(), '.demovideo_clone_models');
}

/** Warning printed whenever a non-commercial engine runs; the user decides how to use the output. */
export function licenseWarning(name) {
  const model = cloneModel(name);
  return model.commercial ? null
    : `${model.label} weights are licensed ${model.license}. Do not use this narration in commercial work `
      + '(paid products, client deliverables, monetized videos). Use qwen3-tts or neutts-air for commercial videos.';
}

/** Install the engine's environment when missing: CUDA PyTorch on NVIDIA machines for GPU engines, else CPU PyTorch. */
export function ensureCloneEnv(name) {
  const model = cloneModel(name);
  const venvDir = cloneVenvDir(name);
  const spec = { imports: [...model.imports, 'torch', 'transformers', 'huggingface_hub'], purpose: `${model.label} voice cloning`,
    maxMinor: MAX_VOICE_PYTHON_MINOR,
    // Perth, the watermark, still imports pkg_resources, which setuptools 81 removed.
    packages: [...model.packages, ...TORCH, 'huggingface_hub[hf_xet]>=0.30', 'setuptools<81'] };
  if (!venvReady(venvDir, spec.imports)) {
    const gpu = model.prefers === 'gpu' && hasNvidiaGpu();
    console.log(`[clone] installing ${model.label} (${gpu ? 'CUDA' : 'CPU'} PyTorch) into ${venvDir}; `
      + `first synthesis then downloads about ${(model.downloadMb / 1000).toFixed(1)} GB of model files ...`);
    // PyTorch comes first from its own index so the engine packages reuse it instead of pulling another build.
    const python = ensureVenv(venvDir, { imports: ['torch'], purpose: spec.purpose, maxMinor: spec.maxMinor,
      packages: [...TORCH, '--index-url', gpu ? 'https://download.pytorch.org/whl/cu128' : 'https://download.pytorch.org/whl/cpu'] });
    runInstaller(python, ['-I', '-m', 'pip', 'install', '--quiet', '--disable-pip-version-check',
      ...(model.extraIndex ? ['--extra-index-url', model.extraIndex] : []), ...spec.packages], `${model.label} did not install.`);
  }
  return ensureVenv(venvDir, spec);
}

/** Model repositories an engine and the speaker check download, with pinned revisions. */
export function cloneDownloads(name) {
  return [...cloneModel(name).models, SPEAKER_MODEL];
}

/** Report whether an engine's environment is installed, without installing anything. */
export function cloneEnvReady(name) {
  const model = cloneModel(name);
  return venvReady(cloneVenvDir(name), [...model.imports, 'torch', 'transformers']);
}

/** What an engine still needs before it can speak: its libraries and model files, with their approximate size on disk. */
export function cloneInstallState(name) {
  const environment = cloneEnvReady(name);
  // clone-worker.py marks each finished snapshot, so an interrupted download still counts as missing.
  const missing = cloneDownloads(name).filter(({ repo, revision }) => !fs.existsSync(path.join(cloneModelDir(),
    repo.replace('/', '--'), revision.slice(0, 12), '.complete')));
  const models = missing.some(({ repo }) => repo !== SPEAKER_MODEL.repo) ? cloneModel(name).downloadMb : 0;
  const speaker = missing.some(({ repo }) => repo === SPEAKER_MODEL.repo) ? SPEAKER_MODEL_MB : 0;
  return { installed: environment && !missing.length,
    missingMb: (environment ? 0 : CLONE_ENVIRONMENT_MB) + models + speaker };
}

/** Folder that holds every voice profile. */
function voiceProfilesRoot() {
  return path.join(demoVideoHome(), 'voices');
}

/** Finished voice profiles on this computer, without their speaker vectors. */
export function listVoiceProfiles() {
  const root = voiceProfilesRoot();
  if (!fs.existsSync(root)) return [];
  return fs.readdirSync(root).filter((name) => fs.existsSync(path.join(root, name, 'profile.json'))).map((name) => {
    const { speaker, created, model, rights } = JSON.parse(fs.readFileSync(path.join(root, name, 'profile.json'), 'utf8'));
    return { name, speaker, created, model, rights };
  });
}

/** Folder of a voice profile; profiles live outside every project. */
export function voiceProfileDir(profile) {
  if (!/^[a-z0-9][a-z0-9_-]{0,63}$/i.test(String(profile ?? ''))) {
    throw new Error('Voice profile names use letters, digits, dashes, and underscores (up to 64).');
  }
  return path.join(voiceProfilesRoot(), profile);
}

/** Read a voice profile, refusing one without a consent record. */
export function readVoiceProfile(profile) {
  const file = path.join(voiceProfileDir(profile), 'profile.json');
  if (!fs.existsSync(file)) {
    throw new Error(`Voice profile "${profile}" does not exist. Create it with voice-profile.mjs create ${profile} ...`);
  }
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (!data.consent?.verified) throw new Error(`Voice profile "${profile}" has no verified consent recording.`);
  return data;
}
