// Transposición de tono sin cambiar la velocidad: algoritmo Sonic (Bill Cox),
// basado en PICOLA / WSOLA, adaptado a un AudioWorklet.
//
// Para subir el tono un factor `p` sin cambiar la duración se hacen dos pasos:
//   1. Estirar el tiempo por `p` (velocidad 1/p) con PICOLA: se detecta el periodo
//      de tono dominante con AMDF y se repiten (si hay que alargar) o se saltan
//      (si hay que acortar) periodos completos, enlazándolos con un cruce lineal.
//   2. Remuestrear la salida a razón `p` (interpolación lineal), lo que desplaza
//      el tono por `p` y deja la duración original.
//
// Un worklet debe entregar siempre 128 muestras por llamada, mientras que Sonic
// produce la salida a ráfagas. Por eso la salida pasa por una cola con un colchón
// inicial, y un pequeño control ajusta la velocidad de estirado (menos de un 2 %)
// para que la cola no se vacíe ni se llene con el paso del tiempo.

const MIN_PITCH = 65;
const MAX_PITCH = 400;
const AMDF_FREQ = 4000;
const BUFFER = 1 << 15;
const BLOCK_GUARD = 1 << 12;

class SonoraPitch extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [{ name: 'ratio', defaultValue: 1, minValue: 0.25, maxValue: 4, automationRate: 'k-rate' }];
  }

  constructor() {
    super();
    this.minPeriod = Math.floor(sampleRate / MAX_PITCH);
    this.maxPeriod = Math.floor(sampleRate / MIN_PITCH);
    this.maxRequired = 2 * this.maxPeriod;
    this.skip = sampleRate > AMDF_FREQ ? Math.floor(sampleRate / AMDF_FREQ) : 1;
    this.prefill = 2 * this.maxRequired;

    this.input = [new Float32Array(BUFFER), new Float32Array(BUFFER)];
    this.stretched = [new Float32Array(BUFFER), new Float32Array(BUFFER)];
    this.fifo = [new Float32Array(BUFFER), new Float32Array(BUFFER)];
    this.mix = new Float32Array(this.maxRequired + this.skip + 8);
    this.reset();
  }

  reset() {
    this.numInput = 0;
    this.numStretched = 0;
    this.readPosition = 0;
    this.remaining = 0;
    this.prevPeriod = 0;
    this.prevMinDiff = 0;
    this.minDiff = 0;
    this.maxDiff = 0;
    this.head = 0;
    this.count = 0;
    this.average = this.prefill;
    this.started = false;
    this.idle = true;
  }

  // ── Detección del periodo de tono (AMDF) ───────────────────────────────────

  downSample(position, skip) {
    const [left, right] = this.input;
    const total = Math.floor(this.maxRequired / skip);
    const norm = 1 / (skip * 2);
    for (let i = 0; i < total; i += 1) {
      const base = position + i * skip;
      let value = 0;
      for (let j = 0; j < skip; j += 1) value += left[base + j] + right[base + j];
      this.mix[i] = value * norm;
    }
  }

  periodInRange(min, max) {
    const samples = this.mix;
    if (max < min) max = min;
    let best = 0;
    let worst = 255;
    let minDiff = 1;
    let maxDiff = 0;
    for (let period = min; period <= max; period += 1) {
      let diff = 0;
      for (let i = 0; i < period; i += 1) diff += Math.abs(samples[i] - samples[period + i]);
      if (best === 0 || diff * best < minDiff * period) {
        minDiff = diff;
        best = period;
      }
      if (diff * worst > maxDiff * period) {
        maxDiff = diff;
        worst = period;
      }
    }
    this.minDiff = minDiff / best;
    this.maxDiff = maxDiff / worst;
    return best;
  }

  previousPeriodBetter(minDiff, maxDiff, preferNew) {
    if (minDiff === 0 || this.prevPeriod === 0) return false;
    if (preferNew) {
      if (maxDiff > minDiff * 3) return false;
      if (minDiff * 2 <= this.prevMinDiff * 3) return false;
    } else if (minDiff > this.prevMinDiff) {
      return false;
    }
    return true;
  }

  findPitchPeriod(position, preferNew) {
    const skip = this.skip;
    this.downSample(position, skip);
    let period = this.periodInRange(Math.floor(this.minPeriod / skip), Math.floor(this.maxPeriod / skip));
    if (skip !== 1) {
      period *= skip;
      const min = Math.max(this.minPeriod, period - skip * 4);
      const max = Math.min(this.maxPeriod, period + skip * 4);
      this.downSample(position, 1);
      period = this.periodInRange(min, max);
    }
    const better = this.previousPeriodBetter(this.minDiff, this.maxDiff, preferNew);
    const result = better ? this.prevPeriod : period;
    this.prevMinDiff = this.minDiff;
    this.prevPeriod = period;
    return result;
  }

  // ── Estirado del tiempo (PICOLA) ───────────────────────────────────────────

  overlapAdd(count, out, outPosition, down, downPosition, up, upPosition) {
    for (let t = 0; t < count; t += 1) {
      out[outPosition + t] = (down[downPosition + t] * (count - t) + up[upPosition + t] * t) / count;
    }
  }

  skipPeriod(position, speed, period) {
    let count;
    if (speed >= 2) {
      count = Math.max(1, Math.round(period / (speed - 1)));
    } else {
      count = period;
      this.remaining = Math.round((period * (2 - speed)) / (speed - 1));
    }
    for (let c = 0; c < 2; c += 1) {
      const source = this.input[c];
      this.overlapAdd(count, this.stretched[c], this.numStretched, source, position, source, position + period);
    }
    this.numStretched += count;
    return count;
  }

  insertPeriod(position, speed, period) {
    let count;
    if (speed < 0.5) {
      count = Math.max(1, Math.round((period * speed) / (1 - speed)));
    } else {
      count = period;
      this.remaining = Math.round((period * (2 * speed - 1)) / (1 - speed));
    }
    for (let c = 0; c < 2; c += 1) {
      const source = this.input[c];
      const out = this.stretched[c];
      out.set(source.subarray(position, position + period), this.numStretched);
      this.overlapAdd(count, out, this.numStretched + period, source, position + period, source, position);
    }
    this.numStretched += period + count;
    return count;
  }

  copyUnmodified(position) {
    const count = Math.min(this.remaining, this.maxRequired);
    for (let c = 0; c < 2; c += 1) {
      this.stretched[c].set(this.input[c].subarray(position, position + count), this.numStretched);
    }
    this.numStretched += count;
    this.remaining -= count;
    return count;
  }

  removeInput(count) {
    if (count <= 0) return;
    const left = this.numInput - count;
    for (let c = 0; c < 2; c += 1) this.input[c].copyWithin(0, count, this.numInput);
    this.numInput = Math.max(0, left);
  }

  changeSpeed(speed) {
    if (this.numInput < this.maxRequired) return;
    const total = this.numInput;
    let position = 0;
    do {
      if (this.remaining > 0) {
        position += this.copyUnmodified(position);
      } else {
        const period = this.findPitchPeriod(position, true);
        let count;
        if (speed > 1) {
          count = this.skipPeriod(position, speed, period);
          position += period + count;
        } else {
          count = this.insertPeriod(position, speed, period);
          position += count;
        }
        if (count === 0) break;
      }
    } while (position + this.maxRequired <= total);
    this.removeInput(position);
  }

  // ── Remuestreo (cambia el tono y devuelve la duración original) ────────────

  adjustRate(rate) {
    const [left, right] = this.stretched;
    let position = this.readPosition;
    while (position + 1 < this.numStretched) {
      const index = Math.floor(position);
      const frac = position - index;
      const slot = (this.head + this.count) & (BUFFER - 1);
      this.fifo[0][slot] = left[index] + (left[index + 1] - left[index]) * frac;
      this.fifo[1][slot] = right[index] + (right[index + 1] - right[index]) * frac;
      if (this.count < BUFFER) this.count += 1;
      else this.head = (this.head + 1) & (BUFFER - 1);
      position += rate;
    }
    const used = Math.min(this.numStretched, Math.floor(position));
    for (let c = 0; c < 2; c += 1) this.stretched[c].copyWithin(0, used, this.numStretched);
    this.numStretched -= used;
    this.readPosition = position - used;
  }

  process(inputs, outputs, parameters) {
    const output = outputs[0];
    if (!output || !output.length) return true;
    const frames = output[0].length;
    const input = inputs[0];

    // Sin señal conectada: se libera el estado y se entrega silencio.
    if (!input || !input.length) {
      if (!this.idle) this.reset();
      for (let c = 0; c < output.length; c += 1) output[c].fill(0);
      return true;
    }
    this.idle = false;

    if (this.numInput + frames > BUFFER - BLOCK_GUARD) this.reset();
    for (let c = 0; c < 2; c += 1) {
      const channel = input[c] ?? input[0];
      this.input[c].set(channel, this.numInput);
    }
    this.numInput += frames;

    const pitch = Math.max(0.25, parameters.ratio[0]);
    let speed = 1 / pitch;
    if (Math.abs(speed - 1) > 0.00001) {
      // Corrección mínima de la velocidad de estirado para mantener la cola estable.
      const level = Math.max(-1, Math.min(1, (this.average - this.prefill) / this.prefill));
      speed *= 1 + 0.02 * level;
      this.changeSpeed(speed);
      this.adjustRate(pitch);
    } else {
      for (let c = 0; c < 2; c += 1) this.stretched[c].set(this.input[c].subarray(0, this.numInput), this.numStretched);
      this.numStretched += this.numInput;
      this.numInput = 0;
      this.adjustRate(1);
    }

    if (!this.started && this.count >= this.prefill) {
      this.started = true;
      this.average = this.count;
      this.port.postMessage('ready');
    }

    for (let i = 0; i < frames; i += 1) {
      if (this.started && this.count > 0) {
        const slot = this.head;
        output[0][i] = this.fifo[0][slot];
        if (output.length > 1) output[1][i] = this.fifo[1][slot];
        this.head = (slot + 1) & (BUFFER - 1);
        this.count -= 1;
      } else {
        for (let c = 0; c < output.length; c += 1) output[c][i] = 0;
      }
    }
    this.average += (this.count - this.average) * 0.01;
    return true;
  }
}

registerProcessor('sonora-pitch', SonoraPitch);
