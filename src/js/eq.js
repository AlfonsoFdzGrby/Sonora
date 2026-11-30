import { emit, storage } from './util.js';

export const BANDS = [
  { id: 'bass', label: 'Graves', type: 'lowshelf', freq: 120, min: 60, max: 300, q: 0.7 },
  { id: 'lowmid', label: 'Medios bajos', type: 'peaking', freq: 350, min: 200, max: 800, q: 1 },
  { id: 'mid', label: 'Medios', type: 'peaking', freq: 1000, min: 600, max: 2500, q: 1 },
  { id: 'highmid', label: 'Medios altos', type: 'peaking', freq: 3500, min: 2000, max: 6000, q: 1 },
  { id: 'treble', label: 'Agudos', type: 'highshelf', freq: 8000, min: 5000, max: 16000, q: 0.7 },
];

export const GAIN_MIN = -12;
export const GAIN_MAX = 12;
export const PAN_STEP = 0.05;
export const SEMITONE_MIN = -12;
export const SEMITONE_MAX = 12;
export const FINE_STEP = 0.05;

const flat = (values = [0, 0, 0, 0, 0]) =>
  BANDS.map((band, index) => ({ id: band.id, freq: band.freq, gain: values[index] ?? 0, q: band.q }));

export const FACTORY_PRESETS = [
  { name: 'Plano', bands: flat() },
  { name: 'Boost de bajo', bands: flat([8, 3, 0, 0, 1]) },
  { name: 'Boost de agudos', bands: flat([1, 0, 0, 3, 7]) },
  { name: 'Voz', bands: flat([-2, 1, 4, 3, 1]) },
  { name: 'Rock', bands: flat([5, 2, -2, 3, 4]) },
  { name: 'Jazz', bands: flat([3, 1, 1, 2, 4]) },
  { name: 'Clásica', bands: flat([2, 1, 0, 2, 3]) },
  { name: 'Noche', bands: flat([3, 1, 0, -2, -5]) },
  { name: 'Escenario', bands: flat([6, 3, 2, 4, 6]) },
];

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

function normalizeBands(input) {
  const saved = Array.isArray(input) ? input : [];
  return BANDS.map((band) => {
    const found = saved.find((item) => item && item.id === band.id) ?? {};
    return {
      id: band.id,
      freq: clamp(Number(found.freq) || band.freq, band.min, band.max),
      gain: clamp(Number(found.gain) || 0, GAIN_MIN, GAIN_MAX),
      q: clamp(Number(found.q) || band.q, 0.1, 10),
    };
  });
}

let audioEl = null;
let ctx = null;
let source = null;
let nodes = [];
let tail = null;
let splitter = null;
let monoMix = null;
let monoRouted = null;
let pitchIn = null;
let pitchOut = null;
let shifter = null;
let bypassGain = null;
let shiftGain = null;
let shifterReady = false;
let feeding = false;
let shifted = false;
let releaseTimer = null;
let pitchReady = true;
let stereo = null;
let panner = null;
let available = true;
let enabled = storage.get('eqEnabled', false) === true;
let mono = storage.get('eqMono', false) === true;
let bands = normalizeBands(storage.get('eqBands', null));
let presets = (Array.isArray(storage.get('eqPresets', [])) ? storage.get('eqPresets', []) : [])
  .filter((preset) => preset && typeof preset.name === 'string')
  .map((preset) => ({ name: preset.name, bands: normalizeBands(preset.bands) }));
let activePreset = storage.get('eqPreset', '') || '';
const roundTo = (value, step) => Math.round(value / step) * step;
let pan = clamp(roundTo(Number(storage.get('eqPan', 0)) || 0, PAN_STEP), -1, 1);
let semitones = clamp(Math.round(Number(storage.get('eqSemitones', 0)) || 0), SEMITONE_MIN, SEMITONE_MAX);
let fine = clamp(roundTo(Number(storage.get('eqFine', 0)) || 0, FINE_STEP), -1, 1);

function save() {
  storage.set('eqEnabled', enabled);
  storage.set('eqMono', mono);
  storage.set('eqBands', bands);
  storage.set('eqPresets', presets);
  storage.set('eqPreset', activePreset);
  storage.set('eqPan', pan);
  storage.set('eqSemitones', semitones);
  storage.set('eqFine', fine);
}

const pitchTotal = () => semitones + fine;
const pitchActive = () => Math.abs(pitchTotal()) > 0.001;
const needsContext = () => enabled || mono || pan !== 0 || pitchActive();

// Cadena: fuente → bandas → transposición → (mono) → estéreo → panning → salida.
function routeAudio() {
  if (!ctx || !tail || !splitter || !stereo || monoRouted === mono) return;
  if (monoRouted !== null) {
    if (monoRouted) tail.disconnect(splitter);
    else tail.disconnect(stereo);
  }
  if (mono) tail.connect(splitter);
  else tail.connect(stereo);
  monoRouted = mono;
}

// La transposición (Sonic) solo recibe audio cuando hay un cambio de tono. Al
// activarla, el procesador necesita unos 100 ms para llenar su cola de salida:
// hasta que avisa de que está listo se sigue oyendo la señal original y luego se
// hace un cruce de volumen. Al volver al tono original se hace el cruce inverso.
function routePitch() {
  if (!ctx || !pitchIn || !shifter || !bypassGain || !shiftGain) return;
  const want = pitchActive();
  if (want) {
    clearTimeout(releaseTimer);
    releaseTimer = null;
    if (!feeding) {
      pitchIn.connect(shifter);
      feeding = true;
    }
  }
  const useShifter = want && shifterReady;
  if (useShifter !== shifted) {
    const now = ctx.currentTime;
    shiftGain.gain.setTargetAtTime(useShifter ? 1 : 0, now, 0.03);
    bypassGain.gain.setTargetAtTime(useShifter ? 0 : 1, now, 0.03);
    shifted = useShifter;
  }
  if (!want && feeding && !releaseTimer) {
    releaseTimer = setTimeout(() => {
      releaseTimer = null;
      if (pitchActive() || !feeding) return;
      try {
        pitchIn.disconnect(shifter);
      } catch {
        // ya estaba desconectado
      }
      feeding = false;
      shifterReady = false;
    }, 500);
  }
}

async function loadShifter(context) {
  try {
    if (!context.audioWorklet || typeof AudioWorkletNode === 'undefined') throw new Error('AudioWorklet no disponible');
    await context.audioWorklet.addModule(new URL('./pitch-worklet.js', import.meta.url).href);
    if (context !== ctx) return;
    shifter = new AudioWorkletNode(context, 'sonora-pitch', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [2],
      channelCount: 2,
      channelCountMode: 'explicit',
    });
    shifter.port.onmessage = () => {
      shifterReady = true;
      routePitch();
    };
    shifter.connect(shiftGain);
    apply();
  } catch {
    pitchReady = false;
    emit('eq');
  }
}

function resume() {
  if (ctx?.state === 'suspended') ctx.resume().catch(() => {});
}

// El audio NO se desvía hacia Web Audio hasta que se activa el ecualizador o
// la conversión a mono. Así, si no se usan, la reproducción sigue normal.
function ensureContext() {
  if (ctx || !audioEl || !available) return !!ctx;
  try {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) throw new Error('Web Audio no disponible');
    ctx = new AudioContextClass();
    // asset.localhost responde con Access-Control-Allow-Origin; el elemento de
    // audio lleva crossorigin para que el grafo reciba las muestras y no silencio.
    source = ctx.createMediaElementSource(audioEl);
    let last = source;
    nodes = BANDS.map((band) => {
      const node = ctx.createBiquadFilter();
      node.type = band.type;
      last.connect(node);
      last = node;
      return node;
    });

    // Etapa de transposición: la señal original pasa por `bypassGain` y la procesada por `shiftGain`.
    pitchIn = ctx.createGain();
    pitchOut = ctx.createGain();
    bypassGain = ctx.createGain();
    shiftGain = ctx.createGain();
    shiftGain.gain.value = 0;
    last.connect(pitchIn);
    pitchIn.connect(bypassGain);
    bypassGain.connect(pitchOut);
    shiftGain.connect(pitchOut);
    tail = pitchOut;

    // Fuerza dos canales antes del panning: así el balance L/R se comporta igual
    // con archivos mono y estéreo y no cambia el volumen con el control centrado.
    stereo = ctx.createGain();
    stereo.channelCount = 2;
    stereo.channelCountMode = 'explicit';
    stereo.channelInterpretation = 'speakers';
    panner = ctx.createStereoPanner();
    stereo.connect(panner);
    panner.connect(ctx.destination);

    // La mezcla a mono suma ambos canales en una sola señal. Al enviarla a la
    // etapa estéreo se reproduce por igual en los dos altavoces, y el panning se
    // aplica después, de modo que sigue funcionando con la conversión a mono.
    splitter = ctx.createChannelSplitter(2);
    monoMix = ctx.createGain();
    monoMix.channelCount = 1;
    monoMix.channelCountMode = 'explicit';
    monoMix.gain.value = 0.5;
    splitter.connect(monoMix, 0);
    splitter.connect(monoMix, 1);
    monoMix.connect(stereo);
    routeAudio();
    loadShifter(ctx);

    document.addEventListener('pointerdown', resume);
    document.addEventListener('keydown', resume);
    audioEl.addEventListener('play', resume);
    resume();
    return true;
  } catch {
    available = false;
    ctx = null;
    source = null;
    nodes = [];
    tail = null;
    splitter = null;
    monoMix = null;
    monoRouted = null;
    pitchIn = null;
    pitchOut = null;
    shifter = null;
    bypassGain = null;
    shiftGain = null;
    shifterReady = false;
    feeding = false;
    shifted = false;
    stereo = null;
    panner = null;
    return false;
  }
}

function apply() {
  save();
  if (needsContext()) ensureContext();
  if (ctx && nodes.length === BANDS.length) {
    const now = ctx.currentTime;
    BANDS.forEach((band, index) => {
      const node = nodes[index];
      const value = bands[index];
      node.frequency.setTargetAtTime(value.freq, now, 0.01);
      node.Q.setTargetAtTime(value.q, now, 0.01);
      node.gain.setTargetAtTime(enabled ? value.gain : 0, now, 0.01);
    });
    panner?.pan.setTargetAtTime(pan, now, 0.01);
    shifter?.parameters.get('ratio').setTargetAtTime(2 ** (pitchTotal() / 12), now, 0.01);
    routeAudio();
    routePitch();
    resume();
  }
  emit('eq');
}

export function initEq(audio) {
  audioEl = audio;
  // Los ajustes guardados (tono, panning, ecualizador) se aplican en cuanto
  // empieza a sonar algo, sin necesidad de abrir el ecualizador.
  audio?.addEventListener('play', () => {
    if (needsContext() && !ctx) apply();
  });
  return !!audio;
}

// Se llama al abrir el modal, dentro de un gesto del usuario.
export function prepare() {
  if (needsContext()) {
    ensureContext();
    apply();
  }
  return available;
}

export const supported = () => !!(window.AudioContext || window.webkitAudioContext);
export const isAvailable = () => available;
export const isEnabled = () => enabled;
export const isMono = () => mono;
export const getPan = () => pan;
export const getSemitones = () => semitones;
export const getFine = () => fine;
export const isPitchAvailable = () => available && pitchReady;
export const getBands = () => bands.map((band) => ({ ...band }));
export const userPresets = () => presets.map((preset) => ({ ...preset }));
export const activePresetName = () => activePreset;

export const getGlobalQ = () => {
  const peaking = bands.filter((band, index) => BANDS[index].type === 'peaking');
  return peaking.length ? peaking[0].q : 1;
};

export function setGlobalQ(value) {
  const parsed = Number(value);
  const q = clamp(Number.isFinite(parsed) ? parsed : 1, 0.1, 10);
  bands.forEach((band, index) => {
    if (BANDS[index].type === 'peaking') band.q = q;
  });
  activePreset = '';
  apply();
}

export function findPreset(key) {
  const separator = key.indexOf(':');
  if (separator < 0) return null;
  const list = key.slice(0, separator) === 'user' ? presets : FACTORY_PRESETS;
  const name = key.slice(separator + 1);
  const found = list.find((preset) => preset.name === name);
  return found ? { name: found.name, bands: found.bands, kind: key.slice(0, separator) } : null;
}

export function setEnabled(value) {
  enabled = value === true;
  apply();
}

export function setMono(value) {
  mono = value === true;
  apply();
}

export function setPan(value) {
  const parsed = Number(value);
  pan = Math.round(clamp(roundTo(Number.isFinite(parsed) ? parsed : 0, PAN_STEP), -1, 1) * 100) / 100 + 0;
  apply();
}

export function setSemitones(value) {
  const parsed = Number(value);
  semitones = clamp(Math.round(Number.isFinite(parsed) ? parsed : 0), SEMITONE_MIN, SEMITONE_MAX) + 0;
  apply();
}

export function setFine(value) {
  const parsed = Number(value);
  fine = clamp(roundTo(Number.isFinite(parsed) ? parsed : 0, FINE_STEP), -1, 1) + 0;
  fine = Math.round(fine * 100) / 100;
  apply();
}

export function setBand(id, patch) {
  const band = bands.find((item) => item.id === id);
  if (!band) return;
  const definition = BANDS.find((item) => item.id === id);
  if (patch.gain !== undefined) band.gain = clamp(Number(patch.gain) || 0, GAIN_MIN, GAIN_MAX);
  if (patch.freq !== undefined) band.freq = clamp(Number(patch.freq) || definition.freq, definition.min, definition.max);
  if (patch.q !== undefined) band.q = clamp(Number(patch.q) || definition.q, 0.1, 10);
  activePreset = '';
  apply();
}

export function applyPreset(preset) {
  if (!preset) return;
  bands = normalizeBands(preset.bands);
  activePreset = preset.name;
  enabled = true;
  apply();
}

export function resetBands() {
  bands = flat();
  activePreset = 'Plano';
  enabled = true;
  apply();
}

export function savePreset(name) {
  const clean = String(name ?? '').trim().slice(0, 40);
  if (!clean) return null;
  const preset = { name: clean, bands: bands.map((band) => ({ ...band })) };
  const index = presets.findIndex((item) => item.name.toLowerCase() === clean.toLowerCase());
  if (index >= 0) presets[index] = preset;
  else presets.push(preset);
  activePreset = clean;
  apply();
  return preset;
}

export function deletePreset(name) {
  const before = presets.length;
  presets = presets.filter((preset) => preset.name !== name);
  if (presets.length === before) return false;
  if (activePreset === name) activePreset = '';
  apply();
  return true;
}
