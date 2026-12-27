// TruePhones Real-Time AudioWorkletProcessor
// Zero-allocation process() loop with:
// - Up to 12-channel (7.1.4) personalized HRTF binaural downmix (ITD, ILD, dual pinna notches, torso bounce)
// - Optional smart stereo-to-surround upmix when monitoring stereo sources in 5.1 / 7.1 / 7.1.4
// - Phase-safe crossfeed + Early Reflections + 4x4 Hadamard FDN late reverb
// - HF Air Preservation crossover (bypasses room smearing above configurable crossover Hz)
// - Uniformly Partitioned FFT Convolution (UPOLS) up to 65,536 taps (~1.36 s @ 48 kHz)
//   for stereo & 4-channel true-stereo Studio BRIRs and Custom HRIRs
// - Up to 16-band parametric headphone calibration EQ + speaker coloration filters
// - K-weighted loudness follower + loudness-matched clickless bypass
// - Auto-headroom pre-attenuation + 2ms lookahead true-peak safety limiter
// - Pro Monitor Controller (MONO, SIDE, L/R Solo, L<->R Swap, Polarity Invert, LR4 Band Solo, DIM -20 dB)

const MAX_EQ_BANDS = 24;
const MAX_COLOR_BANDS = 8;
const MAX_SPEAKERS = 12;
const PART_SIZE = 256;
const FFT_SIZE = 512;
const NUM_BINS = 257;
const MAX_PARTS = 256;
const MAX_IR_TAPS = PART_SIZE * MAX_PARTS; // 65,536 taps
const PART_MASK = MAX_PARTS - 1;
const SQRT1_2 = 0.7071067811865476;

class PartitionedConvolver {
  constructor() {
    this.active = false;
    this.isTrueStereo = false;
    this.numParts = 0;
    this.irLen = 0;

    // Pre-computed bit-reversal & twiddle tables for radix-2 512-point FFT
    this.bitRev = new Uint16Array(FFT_SIZE);
    for (let i = 0; i < FFT_SIZE; i++) {
      let x = i;
      let r = 0;
      for (let b = 0; b < 9; b++) {
        r = (r << 1) | (x & 1);
        x >>= 1;
      }
      this.bitRev[i] = r;
    }
    this.twCos = new Float32Array(FFT_SIZE >> 1);
    this.twSin = new Float32Array(FFT_SIZE >> 1);
    for (let i = 0; i < FFT_SIZE >> 1; i++) {
      const ang = (-2 * Math.PI * i) / FFT_SIZE;
      this.twCos[i] = Math.cos(ang);
      this.twSin[i] = Math.sin(ang);
    }

    // Pre-allocated scratch buffers (zero heap allocation inside process())
    this.tmpRe = new Float32Array(FFT_SIZE);
    this.tmpIm = new Float32Array(FFT_SIZE);
    this.accLRe = new Float32Array(NUM_BINS);
    this.accLIm = new Float32Array(NUM_BINS);
    this.accRRe = new Float32Array(NUM_BINS);
    this.accRIm = new Float32Array(NUM_BINS);

    this.prevInL = new Float32Array(PART_SIZE);
    this.prevInR = new Float32Array(PART_SIZE);
    this.currInL = new Float32Array(PART_SIZE);
    this.currInR = new Float32Array(PART_SIZE);
    this.outL = new Float32Array(PART_SIZE);
    this.outR = new Float32Array(PART_SIZE);

    this.fdlLRe = null;
    this.fdlLIm = null;
    this.fdlRRe = null;
    this.fdlRIm = null;

    this.hLLRe = null;
    this.hLLIm = null;
    this.hRRRe = null;
    this.hRRIm = null;
    this.hLRRe = null;
    this.hLRIm = null;
    this.hRLRe = null;
    this.hRLIm = null;

    this.fdlHead = 0;
    this.pos = 0;
  }

  fft512(re, im, inverse) {
    const bitRev = this.bitRev;
    for (let i = 0; i < FFT_SIZE; i++) {
      const j = bitRev[i];
      if (j > i) {
        const tr = re[i];
        re[i] = re[j];
        re[j] = tr;
        const ti = im[i];
        im[i] = im[j];
        im[j] = ti;
      }
    }

    const twCos = this.twCos;
    const twSin = this.twSin;
    const sign = inverse ? -1 : 1;

    for (let size = 2; size <= FFT_SIZE; size <<= 1) {
      const half = size >> 1;
      const step = FFT_SIZE / size;
      for (let start = 0; start < FFT_SIZE; start += size) {
        let twIdx = 0;
        for (let k = 0; k < half; k++) {
          const idx1 = start + k;
          const idx2 = idx1 + half;
          const wr = twCos[twIdx];
          const wi = twSin[twIdx] * sign;
          const r2 = re[idx2];
          const i2 = im[idx2];
          const tr = wr * r2 - wi * i2;
          const ti = wr * i2 + wi * r2;
          re[idx2] = re[idx1] - tr;
          im[idx2] = im[idx1] - ti;
          re[idx1] += tr;
          im[idx1] += ti;
          twIdx += step;
        }
      }
    }

    if (inverse) {
      const invN = 1 / FFT_SIZE;
      for (let i = 0; i < FFT_SIZE; i++) {
        re[i] *= invN;
        im[i] *= invN;
      }
    }
  }

  reset() {
    this.prevInL.fill(0);
    this.prevInR.fill(0);
    this.currInL.fill(0);
    this.currInR.fill(0);
    this.outL.fill(0);
    this.outR.fill(0);
    if (this.fdlLRe) this.fdlLRe.fill(0);
    if (this.fdlLIm) this.fdlLIm.fill(0);
    if (this.fdlRRe) this.fdlRRe.fill(0);
    if (this.fdlRIm) this.fdlRIm.fill(0);
    this.fdlHead = 0;
    this.pos = 0;
  }

  clear() {
    this.active = false;
    this.isTrueStereo = false;
    this.numParts = 0;
    this.irLen = 0;
    this.hLLRe = null;
    this.hLLIm = null;
    this.hRRRe = null;
    this.hRRIm = null;
    this.hLRRe = null;
    this.hLRIm = null;
    this.hRLRe = null;
    this.hRLIm = null;
    this.reset();
  }

  transformPartitions(src, outRe, outIm, numParts) {
    const tmpRe = this.tmpRe;
    const tmpIm = this.tmpIm;
    const len = src.length;
    for (let p = 0; p < numParts; p++) {
      tmpRe.fill(0);
      tmpIm.fill(0);
      const start = p * PART_SIZE;
      const count = Math.min(PART_SIZE, len - start);
      for (let i = 0; i < count; i++) {
        const v = src[start + i];
        tmpRe[i] = Number.isFinite(v) ? v : 0;
      }
      this.fft512(tmpRe, tmpIm, false);
      const dst = p * NUM_BINS;
      for (let k = 0; k < NUM_BINS; k++) {
        outRe[dst + k] = tmpRe[k];
        outIm[dst + k] = tmpIm[k];
      }
    }
  }

  // Called ONLY from handleMessage (off the hot audio sample loop)
  loadIR(llTaps, rrTaps, lrTaps, rlTaps) {
    if (!llTaps || !rrTaps || llTaps.length === 0 || rrTaps.length === 0) {
      this.clear();
      return;
    }

    const hasTS =
      Array.isArray(lrTaps) &&
      Array.isArray(rlTaps) &&
      lrTaps.length > 0 &&
      rlTaps.length > 0;
    const maxLen = hasTS
      ? Math.min(MAX_IR_TAPS, Math.max(llTaps.length, rrTaps.length, lrTaps.length, rlTaps.length))
      : Math.min(MAX_IR_TAPS, Math.max(llTaps.length, rrTaps.length));
    const numParts = Math.min(MAX_PARTS, Math.max(1, Math.ceil(maxLen / PART_SIZE)));
    const specLen = numParts * NUM_BINS;

    if (!this.fdlLRe) {
      const fdlLen = MAX_PARTS * NUM_BINS;
      this.fdlLRe = new Float32Array(fdlLen);
      this.fdlLIm = new Float32Array(fdlLen);
      this.fdlRRe = new Float32Array(fdlLen);
      this.fdlRIm = new Float32Array(fdlLen);
    }

    const hLLRe = new Float32Array(specLen);
    const hLLIm = new Float32Array(specLen);
    const hRRRe = new Float32Array(specLen);
    const hRRIm = new Float32Array(specLen);
    this.transformPartitions(llTaps, hLLRe, hLLIm, numParts);
    this.transformPartitions(rrTaps, hRRRe, hRRIm, numParts);

    if (hasTS) {
      const hLRRe = new Float32Array(specLen);
      const hLRIm = new Float32Array(specLen);
      const hRLRe = new Float32Array(specLen);
      const hRLIm = new Float32Array(specLen);
      this.transformPartitions(lrTaps, hLRRe, hLRIm, numParts);
      this.transformPartitions(rlTaps, hRLRe, hRLIm, numParts);
      this.hLRRe = hLRRe;
      this.hLRIm = hLRIm;
      this.hRLRe = hRLRe;
      this.hRLIm = hRLIm;
    } else {
      this.hLRRe = null;
      this.hLRIm = null;
      this.hRLRe = null;
      this.hRLIm = null;
    }

    this.hLLRe = hLLRe;
    this.hLLIm = hLLIm;
    this.hRRRe = hRRRe;
    this.hRRIm = hRRIm;
    this.isTrueStereo = hasTS;
    this.numParts = numParts;
    this.irLen = maxLen;
    this.reset();
    this.active = true;
  }

  runBlock() {
    const tmpRe = this.tmpRe;
    const tmpIm = this.tmpIm;
    const prevL = this.prevInL;
    const currL = this.currInL;
    const prevR = this.prevInR;
    const currR = this.currInR;
    const head = this.fdlHead;
    const headOff = head * NUM_BINS;
    const fdlLRe = this.fdlLRe;
    const fdlLIm = this.fdlLIm;
    const fdlRRe = this.fdlRRe;
    const fdlRIm = this.fdlRIm;

    // Forward FFT of [prevInL, currInL] -> fdlL[head]
    for (let i = 0; i < PART_SIZE; i++) {
      tmpRe[i] = prevL[i];
      tmpRe[PART_SIZE + i] = currL[i];
      tmpIm[i] = 0;
      tmpIm[PART_SIZE + i] = 0;
      prevL[i] = currL[i];
    }
    this.fft512(tmpRe, tmpIm, false);
    for (let k = 0; k < NUM_BINS; k++) {
      fdlLRe[headOff + k] = tmpRe[k];
      fdlLIm[headOff + k] = tmpIm[k];
    }

    // Forward FFT of [prevInR, currInR] -> fdlR[head]
    for (let i = 0; i < PART_SIZE; i++) {
      tmpRe[i] = prevR[i];
      tmpRe[PART_SIZE + i] = currR[i];
      tmpIm[i] = 0;
      tmpIm[PART_SIZE + i] = 0;
      prevR[i] = currR[i];
    }
    this.fft512(tmpRe, tmpIm, false);
    for (let k = 0; k < NUM_BINS; k++) {
      fdlRRe[headOff + k] = tmpRe[k];
      fdlRIm[headOff + k] = tmpIm[k];
    }

    const accLRe = this.accLRe;
    const accLIm = this.accLIm;
    const accRRe = this.accRRe;
    const accRIm = this.accRIm;
    accLRe.fill(0);
    accLIm.fill(0);
    accRRe.fill(0);
    accRIm.fill(0);

    const hLLRe = this.hLLRe;
    const hLLIm = this.hLLIm;
    const hRRRe = this.hRRRe;
    const hRRIm = this.hRRIm;
    const numParts = this.numParts;

    if (this.isTrueStereo) {
      const hLRRe = this.hLRRe;
      const hLRIm = this.hLRIm;
      const hRLRe = this.hRLRe;
      const hRLIm = this.hRLIm;

      for (let p = 0; p < numParts; p++) {
        const sOff = ((head - p) & PART_MASK) * NUM_BINS;
        const hOff = p * NUM_BINS;
        for (let k = 0; k < NUM_BINS; k++) {
          const si = sOff + k;
          const hi = hOff + k;
          const xlR = fdlLRe[si];
          const xlI = fdlLIm[si];
          const xrR = fdlRRe[si];
          const xrI = fdlRIm[si];
          const llR = hLLRe[hi];
          const llI = hLLIm[hi];
          const rrR = hRRRe[hi];
          const rrI = hRRIm[hi];
          const lrR = hLRRe[hi];
          const lrI = hLRIm[hi];
          const rlR = hRLRe[hi];
          const rlI = hRLIm[hi];

          accLRe[k] += xlR * llR - xlI * llI + (xrR * rlR - xrI * rlI);
          accLIm[k] += xlR * llI + xlI * llR + (xrR * rlI + xrI * rlR);
          accRRe[k] += xlR * lrR - xlI * lrI + (xrR * rrR - xrI * rrI);
          accRIm[k] += xlR * lrI + xlI * lrR + (xrR * rrI + xrI * rrR);
        }
      }
    } else {
      for (let p = 0; p < numParts; p++) {
        const sOff = ((head - p) & PART_MASK) * NUM_BINS;
        const hOff = p * NUM_BINS;
        for (let k = 0; k < NUM_BINS; k++) {
          const si = sOff + k;
          const hi = hOff + k;
          const xlR = fdlLRe[si];
          const xlI = fdlLIm[si];
          const xrR = fdlRRe[si];
          const xrI = fdlRIm[si];
          const llR = hLLRe[hi];
          const llI = hLLIm[hi];
          const rrR = hRRRe[hi];
          const rrI = hRRIm[hi];

          accLRe[k] += xlR * llR - xlI * llI;
          accLIm[k] += xlR * llI + xlI * llR;
          accRRe[k] += xrR * rrR - xrI * rrI;
          accRIm[k] += xrR * rrI + xrI * rrR;
        }
      }
    }

    // Reconstruct Hermitian symmetric spectrum & inverse FFT for Left
    tmpRe[0] = accLRe[0];
    tmpIm[0] = 0;
    tmpRe[PART_SIZE] = accLRe[PART_SIZE];
    tmpIm[PART_SIZE] = 0;
    for (let k = 1; k < PART_SIZE; k++) {
      const r = accLRe[k];
      const im = accLIm[k];
      tmpRe[k] = r;
      tmpIm[k] = im;
      tmpRe[FFT_SIZE - k] = r;
      tmpIm[FFT_SIZE - k] = -im;
    }
    this.fft512(tmpRe, tmpIm, true);
    const outL = this.outL;
    for (let i = 0; i < PART_SIZE; i++) {
      const v = tmpRe[PART_SIZE + i];
      outL[i] = Number.isFinite(v) ? flushDenormal(v) : 0;
    }

    // Reconstruct Hermitian symmetric spectrum & inverse FFT for Right
    tmpRe[0] = accRRe[0];
    tmpIm[0] = 0;
    tmpRe[PART_SIZE] = accRRe[PART_SIZE];
    tmpIm[PART_SIZE] = 0;
    for (let k = 1; k < PART_SIZE; k++) {
      const r = accRRe[k];
      const im = accRIm[k];
      tmpRe[k] = r;
      tmpIm[k] = im;
      tmpRe[FFT_SIZE - k] = r;
      tmpIm[FFT_SIZE - k] = -im;
    }
    this.fft512(tmpRe, tmpIm, true);
    const outR = this.outR;
    for (let i = 0; i < PART_SIZE; i++) {
      const v = tmpRe[PART_SIZE + i];
      outR[i] = Number.isFinite(v) ? flushDenormal(v) : 0;
    }

    this.fdlHead = (head + 1) & PART_MASK;
  }

  processSample(inL, inR, outPair) {
    const p = this.pos;
    outPair[0] = this.outL[p];
    outPair[1] = this.outR[p];
    this.currInL[p] = inL;
    this.currInR[p] = inR;
    const nextPos = p + 1;
    if (nextPos === PART_SIZE) {
      this.runBlock();
      this.pos = 0;
    } else {
      this.pos = nextPos;
    }
  }
}

function makeBiquad() {
  return { b0: 1, b1: 0, b2: 0, a1: 0, a2: 0, z1L: 0, z2L: 0, z1R: 0, z2R: 0, z1: 0, z2: 0 };
}

function resetBiquadState(bq) {
  bq.z1L = 0; bq.z2L = 0; bq.z1R = 0; bq.z2R = 0; bq.z1 = 0; bq.z2 = 0;
}

function setBiquadCoeffs(bq, type, freq, gainDb, q, sr) {
  const f = Math.max(12, Math.min(sr * 0.48, freq));
  const qq = Math.max(0.1, Math.min(20, q));
  const g = Math.max(-24, Math.min(24, gainDb));
  if (Math.abs(g) < 1e-4 && (type === 'peaking' || type === 'lowshelf' || type === 'highshelf')) {
    bq.b0 = 1; bq.b1 = 0; bq.b2 = 0; bq.a1 = 0; bq.a2 = 0;
    return;
  }
  const w0 = (2 * Math.PI * f) / sr;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const alpha = sinW0 / (2 * qq);
  const A = Math.pow(10, g / 40);
  let b0 = 1, b1 = 0, b2 = 0, a0 = 1, a1 = 0, a2 = 0;

  if (type === 'peaking') {
    b0 = 1 + alpha * A; b1 = -2 * cosW0; b2 = 1 - alpha * A;
    a0 = 1 + alpha / A; a1 = -2 * cosW0; a2 = 1 - alpha / A;
  } else if (type === 'lowshelf') {
    const s = 2 * Math.sqrt(A) * alpha;
    b0 = A * (A + 1 - (A - 1) * cosW0 + s);
    b1 = 2 * A * (A - 1 - (A + 1) * cosW0);
    b2 = A * (A + 1 - (A - 1) * cosW0 - s);
    a0 = A + 1 + (A - 1) * cosW0 + s;
    a1 = -2 * (A - 1 + (A + 1) * cosW0);
    a2 = A + 1 + (A - 1) * cosW0 - s;
  } else if (type === 'highshelf') {
    const s = 2 * Math.sqrt(A) * alpha;
    b0 = A * (A + 1 + (A - 1) * cosW0 + s);
    b1 = -2 * A * (A - 1 + (A + 1) * cosW0);
    b2 = A * (A + 1 + (A - 1) * cosW0 - s);
    a0 = A + 1 - (A - 1) * cosW0 + s;
    a1 = 2 * (A - 1 - (A + 1) * cosW0);
    a2 = A + 1 - (A - 1) * cosW0 - s;
  } else if (type === 'lowpass') {
    b0 = (1 - cosW0) * 0.5; b1 = 1 - cosW0; b2 = b0;
    a0 = 1 + alpha; a1 = -2 * cosW0; a2 = 1 - alpha;
  } else if (type === 'highpass') {
    b0 = (1 + cosW0) * 0.5; b1 = -(1 + cosW0); b2 = b0;
    a0 = 1 + alpha; a1 = -2 * cosW0; a2 = 1 - alpha;
  } else if (type === 'notch') {
    b0 = 1; b1 = -2 * cosW0; b2 = 1;
    a0 = 1 + alpha; a1 = -2 * cosW0; a2 = 1 - alpha;
  } else if (type === 'allpass') {
    b0 = 1 - alpha; b1 = -2 * cosW0; b2 = 1 + alpha;
    a0 = 1 + alpha; a1 = -2 * cosW0; a2 = 1 - alpha;
  }

  if (!Number.isFinite(a0) || Math.abs(a0) < 1e-9) {
    bq.b0 = 1; bq.b1 = 0; bq.b2 = 0; bq.a1 = 0; bq.a2 = 0;
    return;
  }
  bq.b0 = b0 / a0;
  bq.b1 = b1 / a0;
  bq.b2 = b2 / a0;
  bq.a1 = a1 / a0;
  bq.a2 = a2 / a0;
}

function flushDenormal(v) {
  return Math.abs(v) < 1e-25 ? 0 : v;
}

function runBiquadMono(bq, x) {
  const y = bq.b0 * x + bq.z1;
  bq.z1 = flushDenormal(bq.b1 * x - bq.a1 * y + bq.z2);
  bq.z2 = flushDenormal(bq.b2 * x - bq.a2 * y);
  return Number.isFinite(y) ? flushDenormal(y) : 0;
}

function runBiquadL(bq, x) {
  const y = bq.b0 * x + bq.z1L;
  bq.z1L = flushDenormal(bq.b1 * x - bq.a1 * y + bq.z2L);
  bq.z2L = flushDenormal(bq.b2 * x - bq.a2 * y);
  return Number.isFinite(y) ? flushDenormal(y) : 0;
}

function runBiquadR(bq, x) {
  const y = bq.b0 * x + bq.z1R;
  bq.z1R = flushDenormal(bq.b1 * x - bq.a1 * y + bq.z2R);
  bq.z2R = flushDenormal(bq.b2 * x - bq.a2 * y);
  return Number.isFinite(y) ? flushDenormal(y) : 0;
}

class TruePhonesProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.sr = sampleRate;

    // Pre-allocated EQ bands
    this.calBands = Array.from({ length: MAX_EQ_BANDS }, () => makeBiquad());
    this.calBandCount = 0;
    this.detailDepth = 1.0;
    this.colorBands = Array.from({ length: MAX_COLOR_BANDS }, () => makeBiquad());
    this.colorTargets = Array.from({ length: MAX_COLOR_BANDS }, () => makeBiquad());
    this.colorSmoothing = false;
    this.colorBandCount = 0;
    this.roomTone = 1.0;
    this.lastColorSpecs = [];
    this.envHP = makeBiquad();
    this.envLP = makeBiquad();
    this.envUseLP = false;

    // LFE 4th-order LPF (two cascaded biquads)
    this.lfeLP1 = makeBiquad();
    this.lfeLP2 = makeBiquad();

    // Air Preservation strictly complementary 1st-order crossover:
    // low = lp(x), air = x - low => low + air === x identically (0.00 dB ripple, zero phase notch!)
    this.airPreservation = 0.72;
    this.airCrossoverHz = 8000;
    this.airLpAlpha = 1 - Math.exp((-2 * Math.PI * this.airCrossoverHz) / this.sr);
    this.airLpL = 0;
    this.airLpR = 0;

    // Phase-safe crossfeed delay & 4th-order cascaded Butterworth LPF @ 600 Hz
    this.cfDelayLen = Math.ceil(this.sr * 0.0015);
    this.cfBufL = new Float32Array(this.cfDelayLen);
    this.cfBufR = new Float32Array(this.cfDelayLen);
    this.cfIdx = 0;
    this.cfLPF1 = makeBiquad();
    this.cfLPF2 = makeBiquad();
    // M/S Contour crossfeed filters (delay-free minimum-phase Mid/Side acoustic contour)
    this.msSideHP = makeBiquad();
    this.msSideBoost = makeBiquad();
    this.msSideTame = makeBiquad();
    this.msMidLow = makeBiquad();
    this.msMidDip = makeBiquad();
    this.msMidHigh = makeBiquad();
    this.crossfeedMode = 'phase-safe';
    this.crossfeedAmount = 0.5;

    // Early reflections delay buffer (max 120 ms)
    this.erLen = Math.ceil(this.sr * 0.12);
    this.erBufL = new Float32Array(this.erLen);
    this.erBufR = new Float32Array(this.erLen);
    this.erIdx = 0;
    this.erDelaysSamp = [197, 302, 441, 610, 787, 1046];
    this.erGain = 0.24;
    this.erUserScale = 1.0;
    this.smoothErScale = 1.0;

    // 4x4 Hadamard FDN late reverb (2-band Jot frequency-dependent RT60)
    const primeMs = [29.7, 37.1, 41.3, 47.9];
    this.fdnBufs = primeMs.map((ms) => new Float32Array(Math.max(128, Math.round((ms / 1000) * this.sr))));
    this.fdnDelaySecs = this.fdnBufs.map((b) => b.length / this.sr);
    this.fdnIdxs = [0, 0, 0, 0];
    this.fdnLoStates = new Float32Array(4);
    this.fdnLpStates = new Float32Array(4);
    this.fdnGainLow = new Float32Array(4);
    this.fdnGainMid = new Float32Array(4);
    this.fdnSplitAlpha = 1 - Math.exp((-2 * Math.PI * 320) / this.sr);
    for (let k = 0; k < 4; k++) {
      const g = Math.min(0.94, Math.pow(10, (-3 * this.fdnDelaySecs[k]) / 0.28));
      this.fdnGainLow[k] = g;
      this.fdnGainMid[k] = g;
    }
    this.fdnDamp = Math.exp((-2 * Math.PI * 6000) / this.sr);
    this.lateGain = 0.08;
    this.ambienceScale = 1.0;
    this.smoothAmbScale = 1.0;

    // Up to 12 virtual speakers (7.1.4); default 2.0 is clean unity direct L/R (no double-crossfeed)
    this.speakerCount = 2;
    this.speakerMeta = Array.from({ length: MAX_SPEAKERS }, (_, idx) => ({
      active: idx < 2,
      channelIndex: idx,
      isLfe: false,
      userGain: 1.0,
      leftGain: idx === 0 ? 1.0 : 0.0,
      rightGain: idx === 1 ? 1.0 : 0.0,
      leftDelaySamp: 0,
      rightDelaySamp: 0,
      torsoDelaySamp: 36,
      torsoGain: 0.0,
      shadowL: makeBiquad(),
      shadowR: makeBiquad(),
      pinna1: makeBiquad(),
      pinna2: makeBiquad(),
      fbTilt: makeBiquad(),
      delayBuf: new Float32Array(Math.ceil(this.sr * 0.008)),
      delayIdx: 0
    }));
    this.upmixStereo = false;
    this.lfeGain = 1.0;

    // Decorrelator delay for stereo->surround upmix
    this.upmixLen = Math.ceil(this.sr * 0.03);
    this.upmixBufL = new Float32Array(this.upmixLen);
    this.upmixBufR = new Float32Array(this.upmixLen);
    this.upmixIdx = 0;

    // Uniformly Partitioned FFT Convolvers (up to 65,536 taps, stereo & 4-ch true-stereo)
    this.useStudioBRIR = false;
    this.brirWetMix = 1.0;
    this.brirApplySpeakerTone = false;
    this.brirConvolver = new PartitionedConvolver();
    this.useCustomIR = false;
    this.hrirConvolver = new PartitionedConvolver();
    this.convOut = new Float32Array(2);

    // Consumer/portable micro-driver soft-clip & dynamics (strictly 0 for studio rooms)
    this.microDriverDrive = 0.0;
    this.mdEnv = 0.0;
    this.mdAttack = Math.exp(-1 / (this.sr * 0.0015));
    this.mdRelease = Math.exp(-1 / (this.sr * 0.045));
    // Nightclub / venue bass-mono crossover (steep LR4 M/S side-channel HPF; 0 = disabled)
    this.monoLowHz = 0;
    this.mlHp1 = makeBiquad();
    this.mlHp2 = makeBiquad();
    this.dynOut = new Float32Array(2);

    // Stereo width & mono + glitch-free 20 ms room/speaker transition
    this.stereoWidth = 1.0;
    this.smoothWidth = 1.0;
    this.widthStep = 1 / (this.sr * 0.015);
    this.monoSum = false;
    this.roomEnabled = true;
    this.lastRoomSwitchKey = '';
    this.roomFade = 1.0;
    this.roomFadeStep = 1 / (this.sr * 0.020);
    this.switchHoldL = 0;
    this.switchHoldR = 0;
    this.lastRoomWetL = 0;
    this.lastRoomWetR = 0;

    // Headroom & Protection
    this.headroomLinear = 1.0;
    this.smoothHeadroom = 1.0;
    this.headroomDb = 0.0;
    this.outputTrimLinear = 1.0;
    this.smoothOutputTrim = 1.0;
    this.limiterEnabled = true;
    this.limiterCeiling = Math.pow(10, -0.3 / 20);
    this.limLookahead = Math.max(1, Math.round(this.sr * 0.002));
    this.limBufL = new Float32Array(this.limLookahead);
    this.limBufR = new Float32Array(this.limLookahead);
    this.limIdx = 0;
    this.limGain = 1.0;
    this.limAttack = Math.exp(-1 / (this.sr * 0.001));
    this.limRelease = Math.exp(-1 / (this.sr * 0.065));

    // Pro Monitor Controller (clickless 8 ms smoothed matrix, LR4 3-band solo, Dim -20 dB)
    this.monitorMono = false;
    this.singleCenterSpeaker = false;
    this.monitorDim = false;
    this.monitorSideOnly = false;
    this.monitorSoloChannel = 'none';
    this.monitorSwapLR = false;
    this.monitorPolarityInvert = false;
    this.monitorBandSolo = 'off';
    this.dimGain = 1.0;
    this.mLL = 1.0;
    this.mLR = 0.0;
    this.mRL = 0.0;
    this.mRR = 1.0;
    this.bFull = 1.0;
    this.bLow = 0.0;
    this.bMid = 0.0;
    this.bHigh = 0.0;

    // Warm 4th-order Linkwitz-Riley (LR4) 250 Hz / 4 kHz crossovers
    this.monLp250a = makeBiquad();
    this.monLp250b = makeBiquad();
    this.monHp250a = makeBiquad();
    this.monHp250b = makeBiquad();
    this.monLp4ka = makeBiquad();
    this.monLp4kb = makeBiquad();
    this.monHp4ka = makeBiquad();
    this.monHp4kb = makeBiquad();
    setBiquadCoeffs(this.monLp250a, 'lowpass', 250, 0, SQRT1_2, this.sr);
    setBiquadCoeffs(this.monLp250b, 'lowpass', 250, 0, SQRT1_2, this.sr);
    setBiquadCoeffs(this.monHp250a, 'highpass', 250, 0, SQRT1_2, this.sr);
    setBiquadCoeffs(this.monHp250b, 'highpass', 250, 0, SQRT1_2, this.sr);
    setBiquadCoeffs(this.monLp4ka, 'lowpass', 4000, 0, SQRT1_2, this.sr);
    setBiquadCoeffs(this.monLp4kb, 'lowpass', 4000, 0, SQRT1_2, this.sr);
    setBiquadCoeffs(this.monHp4ka, 'highpass', 4000, 0, SQRT1_2, this.sr);
    setBiquadCoeffs(this.monHp4kb, 'highpass', 4000, 0, SQRT1_2, this.sr);

    // Clickless loudness-matched bypass
    this.bypassed = false;
    this.bypassMix = 0.0; // 0 = wet, 1 = dry
    this.loudnessMatch = true;
    this.drySqAvg = 1e-8;
    this.wetSqAvg = 1e-8;
    this.kPreL = makeBiquad();
    this.kPreR = makeBiquad();
    this.kHpL = makeBiquad();
    this.kHpR = makeBiquad();
    this.kWetPreL = makeBiquad();
    this.kWetPreR = makeBiquad();
    this.kWetHpL = makeBiquad();
    this.kWetHpR = makeBiquad();
    setBiquadCoeffs(this.kPreL, 'highshelf', 1681, 4.0, 0.71, this.sr);
    setBiquadCoeffs(this.kPreR, 'highshelf', 1681, 4.0, 0.71, this.sr);
    setBiquadCoeffs(this.kHpL, 'highpass', 38, 0, 0.5, this.sr);
    setBiquadCoeffs(this.kHpR, 'highpass', 38, 0, 0.5, this.sr);
    setBiquadCoeffs(this.kWetPreL, 'highshelf', 1681, 4.0, 0.71, this.sr);
    setBiquadCoeffs(this.kWetPreR, 'highshelf', 1681, 4.0, 0.71, this.sr);
    setBiquadCoeffs(this.kWetHpL, 'highpass', 38, 0, 0.5, this.sr);
    setBiquadCoeffs(this.kWetHpR, 'highpass', 38, 0, 0.5, this.sr);

    // Perceptual test ping generator (direct azimuth/elevation or speaker index)
    this.pingRemaining = 0;
    this.pingTotal = 1;
    this.pingTargetIdx = -1;
    this.pingNoiseSeed = 22222;
    this.pingBP = makeBiquad();
    setBiquadCoeffs(this.pingBP, 'lowpass', 9500, 0, 0.71, this.sr);

    // Default initial filters
    setBiquadCoeffs(this.envHP, 'highpass', 38, 0, 0.71, this.sr);
    setBiquadCoeffs(this.envLP, 'lowpass', 20000, 0, 0.71, this.sr);
    setBiquadCoeffs(this.lfeLP1, 'lowpass', 120, 0, 0.71, this.sr);
    setBiquadCoeffs(this.lfeLP2, 'lowpass', 120, 0, 0.71, this.sr);
    // 4th-order cascaded Butterworth LPF at 600 Hz (Q=0.5412, Q=1.3065) -> -73 dB+ at 5 kHz
    setBiquadCoeffs(this.cfLPF1, 'lowpass', 600, 0, 0.5412, this.sr);
    setBiquadCoeffs(this.cfLPF2, 'lowpass', 600, 0, 1.3065, this.sr);
    // M/S Contour crossfeed curves (matches user's Mid/Side speaker-crosstalk contour)
    setBiquadCoeffs(this.msSideHP, 'highpass', 280, 0, 0.71, this.sr);
    setBiquadCoeffs(this.msSideBoost, 'peaking', 1400, 2.8, 0.9, this.sr);
    setBiquadCoeffs(this.msSideTame, 'peaking', 3200, -1.8, 1.4, this.sr);
    setBiquadCoeffs(this.msMidLow, 'lowshelf', 280, 1.6, 0.65, this.sr);
    setBiquadCoeffs(this.msMidDip, 'peaking', 1100, -2.2, 1.0, this.sr);
    setBiquadCoeffs(this.msMidHigh, 'highshelf', 2400, 1.5, 0.65, this.sr);

    // Pre-computed block/sample-rate constants (zero Math.exp/round inside process())
    this.cfDelaySamp = Math.round(this.sr * 0.00028); // 280 us interaural delay
    this.upmixDelayL = Math.round(this.sr * 0.011);
    this.upmixDelayR = Math.round(this.sr * 0.017);
    this.rmsCoeff = 1 - Math.exp(-1 / (this.sr * 0.25));
    this.bypassStep = 1 / (this.sr * 0.012); // 12 ms clickless fade
    this.dimStep = 1 / (this.sr * 0.008); // 8 ms clickless -20 dB dim fade
    this.monStep = 1 / (this.sr * 0.008); // 8 ms clickless monitor controller ramp
    this.paramStep = 1 / (this.sr * 0.015); // 15 ms zipper-free live slider ramp
    this.hasConfigured = false;
    this.crossfeedGeometryScale = 1.0;
    this.smoothCrossfeed = this.crossfeedAmount;
    this.smoothBrirWet = this.brirWetMix;
    this.envMakeupLinear = 1.0;
    this.smoothMakeup = 1.0;
    this.speakerTrimLinear = 1.0;
    this.smoothSpeakerTrim = 1.0;

    // Global Output Tilt (+/- 3.0 dB/oct shelving tilt centered at 1 kHz, 0.000% THD, zipper-free coeff slew)
    this.outputTiltDb = 0.0;
    this.tiltActive = false;
    this.tiltLo = makeBiquad();
    this.tiltHi = makeBiquad();
    this.tiltLoTarget = makeBiquad();
    this.tiltHiTarget = makeBiquad();
    this.tiltCoeffAlpha = 1 - Math.exp(-1 / (this.sr * 0.005));
    setBiquadCoeffs(this.tiltLo, 'lowshelf', 1000, 0, 0.45, this.sr);
    setBiquadCoeffs(this.tiltHi, 'highshelf', 1000, 0, 0.45, this.sr);
    setBiquadCoeffs(this.tiltLoTarget, 'lowshelf', 1000, 0, 0.45, this.sr);
    setBiquadCoeffs(this.tiltHiTarget, 'highshelf', 1000, 0, 0.45, this.sr);

    // Headphone L/R Balance Trim (+/- 2.0 dB, 15 ms smoothed, unity at 0.0 dB)
    this.balGainL = 1.0;
    this.balGainR = 1.0;
    this.smoothBalL = 1.0;
    this.smoothBalR = 1.0;

    // Pre-allocated per-channel peak accumulator (zero allocation in process())
    this.chPeaks = new Float32Array(MAX_SPEAKERS);

    // Metering accumulators + pre-allocated reusable message payload (zero allocation in process())
    this.meterCount = 0;
    this.inPeak = 0;
    this.outPeak = 0;
    this.outPeakL = 0;
    this.outPeakR = 0;
    this.corrLR = 0;
    this.corrLL = 0;
    this.corrRR = 0;
    this.maxGR = 0;
    this.clippedFlag = false;
    this.lastInputChannels = 2;
    this.meterMsg = {
      type: 'meters',
      payload: {
        inLufs: -70,
        outLufs: -70,
        inPeakDb: -96,
        outPeakDb: -96,
        outPeakLDb: -96,
        outPeakRDb: -96,
        phaseCorrelation: 0,
        gainReductionDb: 0,
        loudnessDeltaDb: 0,
        headroomDb: 0,
        clipped: false,
        inputChannels: 2,
        convolutionLatencySamples: 0,
        channelLevelsDb: new Array(MAX_SPEAKERS).fill(-96)
      }
    };

    this.port.onmessage = (e) => this.handleMessage(e.data);
  }

  handleMessage(msg) {
    if (!msg || !msg.type) return;

    if (msg.type === 'setConfig') {
      const c = msg.payload;
      const rawDetail =
        typeof c.detailDepth === 'number' && Number.isFinite(c.detailDepth)
          ? c.detailDepth
          : typeof c.protection?.detailDepth === 'number' && Number.isFinite(c.protection.detailDepth)
            ? c.protection.detailDepth
            : 1.0;
      this.detailDepth = Math.max(0, Math.min(1, rawDetail));
      if (Array.isArray(c.calBands)) {
        this.calBandCount = Math.min(MAX_EQ_BANDS, c.calBands.length);
        for (let i = 0; i < this.calBandCount; i++) {
          const b = c.calBands[i];
          const detailScale = b.q >= 2.5 && b.freq >= 2000 ? this.detailDepth : 1.0;
          setBiquadCoeffs(this.calBands[i], b.type, b.freq, b.gainDb * detailScale, b.q, this.sr);
        }
      }
      let didRoomSwitch = false;
      if (c.room || c.env) {
        const nextRoomId = c.room?.environmentId || c.env?.id || '';
        const nextSpeakerId = c.room?.studioSpeakerId || '';
        const nextVenueMode = c.room?.venueMode || '';
        const nextLo = c.env?.lowCutHz ?? '';
        const nextHi = c.env?.highCutHz ?? '';
        const nextRt60 = c.env?.rt60Sec ?? '';
        const switchKey = `${nextRoomId}|${nextSpeakerId}|${nextVenueMode}|${nextLo}|${nextHi}|${nextRt60}`;
        if (this.lastRoomSwitchKey !== '' && switchKey !== this.lastRoomSwitchKey) {
          didRoomSwitch = true;
          resetBiquadState(this.envHP);
          resetBiquadState(this.envLP);
          for (let i = 0; i < MAX_COLOR_BANDS; i++) {
            resetBiquadState(this.colorBands[i]);
          }
          resetBiquadState(this.mlHp1);
          resetBiquadState(this.mlHp2);
          this.erBufL.fill(0);
          this.erBufR.fill(0);
          for (let k = 0; k < 4; k++) this.fdnBufs[k].fill(0);
          this.fdnLoStates.fill(0);
          this.fdnLpStates.fill(0);
          this.airLpL = 0;
          this.airLpR = 0;
          this.mdEnv = 0;
          this.switchHoldL = this.lastRoomWetL;
          this.switchHoldR = this.lastRoomWetR;
          this.roomFade = 0.0;
        }
        const isFirstKey = this.lastRoomSwitchKey === '';
        this.lastRoomSwitchKey = switchKey;
        if (isFirstKey && c.room) {
          this.smoothWidth = c.room.monoSum ? 0 : (c.room.stereoWidth ?? 1.0);
        }
      }
      if (c.room) {
        this.roomEnabled = !!c.room.enabled;
        this.erUserScale = c.room.earlyReflections ?? 1.0;
        this.ambienceScale = c.room.roomAmbience ?? 1.0;
        if (!this.hasConfigured) {
          this.smoothErScale = this.erUserScale;
          this.smoothAmbScale = this.ambienceScale;
        }
        if (typeof c.room.roomTone === 'number' && Number.isFinite(c.room.roomTone)) {
          this.roomTone = Math.max(0, Math.min(1, c.room.roomTone));
        } else {
          this.roomTone = 1.0;
        }
        this.stereoWidth = c.room.stereoWidth ?? 1.0;
        this.monoSum = !!c.room.monoSum;
        this.crossfeedMode = c.room.crossfeedMode || 'phase-safe';
        this.crossfeedAmount = c.room.crossfeedAmount ?? 0.32;
        if (typeof c.room.crossfeedGeometryScale === 'number' && Number.isFinite(c.room.crossfeedGeometryScale)) {
          this.crossfeedGeometryScale = Math.max(0, Math.min(1.5, c.room.crossfeedGeometryScale));
        } else {
          this.crossfeedGeometryScale = 1.0;
        }
        if (!this.hasConfigured) {
          const effInit = this.roomEnabled
            ? Math.min(1, this.crossfeedAmount * this.crossfeedGeometryScale)
            : this.crossfeedAmount;
          this.smoothCrossfeed = effInit;
        }
        this.airPreservation = c.room.airPreservation ?? 0.72;
        if (typeof c.room.useStudioBRIR === 'boolean') {
          this.useStudioBRIR = c.room.useStudioBRIR && this.brirConvolver.active;
        }
        if (typeof c.room.brirWetMix === 'number' && Number.isFinite(c.room.brirWetMix)) {
          this.brirWetMix = Math.max(0, Math.min(1, c.room.brirWetMix));
          if (!this.hasConfigured) {
            this.smoothBrirWet = this.brirWetMix;
          }
        }
        if (typeof c.room.brirApplySpeakerTone === 'boolean') {
          this.brirApplySpeakerTone = c.room.brirApplySpeakerTone;
        }
        const xover = Math.max(3000, Math.min(15000, c.room.airCrossoverHz ?? 8000));
        if (Math.abs(xover - this.airCrossoverHz) > 10) {
          this.airCrossoverHz = xover;
          this.airLpAlpha = 1 - Math.exp((-2 * Math.PI * xover) / this.sr);
        }
        if (typeof c.room.speakerTrimDb === 'number' && Number.isFinite(c.room.speakerTrimDb)) {
          const clampedTrim = Math.max(-3, Math.min(3, c.room.speakerTrimDb));
          this.speakerTrimLinear = Math.pow(10, clampedTrim / 20);
          if (!this.hasConfigured) {
            this.smoothSpeakerTrim = this.speakerTrimLinear;
          }
        } else {
          this.speakerTrimLinear = 1.0;
          if (!this.hasConfigured) {
            this.smoothSpeakerTrim = 1.0;
          }
        }
        if (typeof c.room.outputTiltDb === 'number' && Number.isFinite(c.room.outputTiltDb)) {
          const clampedTilt = Math.max(-3, Math.min(3, c.room.outputTiltDb));
          if (Math.abs(clampedTilt - this.outputTiltDb) > 1e-4) {
            this.outputTiltDb = clampedTilt;
            if (Math.abs(clampedTilt) < 0.01) {
              setBiquadCoeffs(this.tiltLoTarget, 'lowshelf', 1000, 0, 0.45, this.sr);
              setBiquadCoeffs(this.tiltHiTarget, 'highshelf', 1000, 0, 0.45, this.sr);
            } else {
              this.tiltActive = true;
              const g = clampedTilt * 1.8;
              setBiquadCoeffs(this.tiltLoTarget, 'lowshelf', 1000, -g, 0.45, this.sr);
              setBiquadCoeffs(this.tiltHiTarget, 'highshelf', 1000, g, 0.45, this.sr);
            }
            if (!this.hasConfigured) {
              this.tiltLo.b0 = this.tiltLoTarget.b0; this.tiltLo.b1 = this.tiltLoTarget.b1; this.tiltLo.b2 = this.tiltLoTarget.b2;
              this.tiltLo.a1 = this.tiltLoTarget.a1; this.tiltLo.a2 = this.tiltLoTarget.a2;
              this.tiltHi.b0 = this.tiltHiTarget.b0; this.tiltHi.b1 = this.tiltHiTarget.b1; this.tiltHi.b2 = this.tiltHiTarget.b2;
              this.tiltHi.a1 = this.tiltHiTarget.a1; this.tiltHi.a2 = this.tiltHiTarget.a2;
              this.tiltActive = Math.abs(clampedTilt) >= 0.01;
            }
          }
        }
      }
      if (c.env) {
        setBiquadCoeffs(this.envHP, 'highpass', Math.max(15, c.env.lowCutHz || 25), 0, 0.71, this.sr);
        const hiCut = Math.min(20000, c.env.highCutHz || 20000);
        this.envUseLP = hiCut < 19500;
        if (this.envUseLP) {
          setBiquadCoeffs(this.envLP, 'lowpass', hiCut, 0, 0.71, this.sr);
        }
        const cb = c.env.colorationBands || [];
        this.lastColorSpecs = cb.slice(0, MAX_COLOR_BANDS);
        this.colorBandCount = this.lastColorSpecs.length;
        const snapColor = !this.hasConfigured || didRoomSwitch;
        for (let i = 0; i < this.colorBandCount; i++) {
          const b = this.lastColorSpecs[i];
          const ct = this.colorTargets[i];
          setBiquadCoeffs(
            ct,
            b.type,
            b.freq,
            b.enabled ? b.gainDb * this.roomTone : 0,
            b.q,
            this.sr
          );
          if (snapColor) {
            const cbq = this.colorBands[i];
            cbq.b0 = ct.b0; cbq.b1 = ct.b1; cbq.b2 = ct.b2; cbq.a1 = ct.a1; cbq.a2 = ct.a2;
          }
        }
        this.colorSmoothing = !snapColor && this.colorBandCount > 0;
        this.erGain = c.env.earlyReflectionGain ?? 0.24;
        if (Array.isArray(c.env.earlyReflectionDelaysMs)) {
          this.erDelaysSamp = c.env.earlyReflectionDelaysMs.slice(0, 6).map((ms) =>
            Math.max(16, Math.min(this.erLen - 2, Math.round((ms / 1000) * this.sr)))
          );
        }
        this.lateGain = c.env.lateReverbGain ?? 0.08;
        const rt60Mid = Math.max(0.05, Math.min(2.5, c.env.rt60Sec || 0.28));
        const rt60Low = Math.max(
          0.05,
          Math.min(2.5, typeof c.env.lowRt60Sec === 'number' && Number.isFinite(c.env.lowRt60Sec) ? c.env.lowRt60Sec : rt60Mid)
        );
        for (let k = 0; k < 4; k++) {
          this.fdnGainLow[k] = Math.min(0.94, Math.pow(10, (-3 * this.fdnDelaySecs[k]) / rt60Low));
          this.fdnGainMid[k] = Math.min(0.94, Math.pow(10, (-3 * this.fdnDelaySecs[k]) / rt60Mid));
        }
        const dampHz = Math.max(1200, Math.min(12000, c.env.dampingHz || 6000));
        this.fdnDamp = Math.exp((-2 * Math.PI * dampHz) / this.sr);
        const rawMakeupDb =
          typeof c.env.makeupGainDb === 'number' && Number.isFinite(c.env.makeupGainDb)
            ? Math.max(-12, Math.min(12, c.env.makeupGainDb))
            : 0;
        this.envMakeupLinear = Math.pow(10, rawMakeupDb / 20);
        if (!this.hasConfigured) {
          this.smoothMakeup = this.envMakeupLinear;
        }
        const rawDrive = typeof c.env.microDriverDrive === 'number' && Number.isFinite(c.env.microDriverDrive)
          ? c.env.microDriverDrive
          : 0;
        this.microDriverDrive = Math.max(0, Math.min(1, rawDrive));
        const rawMonoLow = typeof c.env.monoLowHz === 'number' && Number.isFinite(c.env.monoLowHz)
          ? c.env.monoLowHz
          : 0;
        if (rawMonoLow >= 30) {
          this.monoLowHz = Math.min(400, rawMonoLow);
          // Place LR4 side HPF at 1.25x crossover so < monoLowHz is deeply mono-summed (>=0.99 corr)
          const hpHz = Math.min(500, this.monoLowHz * 1.25);
          setBiquadCoeffs(this.mlHp1, 'highpass', hpHz, 0, SQRT1_2, this.sr);
          setBiquadCoeffs(this.mlHp2, 'highpass', hpHz, 0, SQRT1_2, this.sr);
        } else {
          this.monoLowHz = 0;
        }
      }
      if (!c.env && c.room && typeof c.room.roomTone === 'number' && this.lastColorSpecs.length > 0) {
        this.colorBandCount = this.lastColorSpecs.length;
        const snapColor = !this.hasConfigured || didRoomSwitch;
        for (let i = 0; i < this.colorBandCount; i++) {
          const b = this.lastColorSpecs[i];
          const ct = this.colorTargets[i];
          setBiquadCoeffs(
            ct,
            b.type,
            b.freq,
            b.enabled ? b.gainDb * this.roomTone : 0,
            b.q,
            this.sr
          );
          if (snapColor) {
            const cbq = this.colorBands[i];
            cbq.b0 = ct.b0; cbq.b1 = ct.b1; cbq.b2 = ct.b2; cbq.a1 = ct.a1; cbq.a2 = ct.a2;
          }
        }
        this.colorSmoothing = !snapColor && this.colorBandCount > 0;
      }
      if (Array.isArray(c.speakers)) {
        this.speakerCount = Math.min(MAX_SPEAKERS, c.speakers.length);
        for (let i = 0; i < MAX_SPEAKERS; i++) {
          const sp = this.speakerMeta[i];
          if (i < this.speakerCount) {
            const m = c.speakers[i];
            sp.active = m.active !== false;
            sp.channelIndex = m.channelIndex ?? i;
            sp.isLfe = !!m.isLfe;
            sp.userGain = m.userGain ?? 1.0;
            sp.leftGain = m.leftGain ?? 0.8;
            sp.rightGain = m.rightGain ?? 0.8;
            sp.leftDelaySamp = Math.max(0, Math.min(sp.delayBuf.length - 2, (m.leftDelayMs / 1000) * this.sr));
            sp.rightDelaySamp = Math.max(0, Math.min(sp.delayBuf.length - 2, (m.rightDelayMs / 1000) * this.sr));
            sp.torsoDelaySamp = Math.max(4, Math.min(sp.delayBuf.length - 2, Math.round((m.torsoDelayMs / 1000) * this.sr)));
            sp.torsoGain = m.torsoGain ?? 0.05;
            setBiquadCoeffs(sp.shadowL, 'highshelf', m.shadowFreqHz || 2200, m.leftShadowDb || 0, 0.71, this.sr);
            setBiquadCoeffs(sp.shadowR, 'highshelf', m.shadowFreqHz || 2200, m.rightShadowDb || 0, 0.71, this.sr);
            setBiquadCoeffs(sp.pinna1, 'peaking', m.pinnaNotch1FreqHz || 7800, m.pinnaNotch1GainDb || 0, 3.8, this.sr);
            setBiquadCoeffs(sp.pinna2, 'peaking', m.pinnaNotch2FreqHz || 11800, m.pinnaNotch2GainDb || 0, 4.2, this.sr);
            setBiquadCoeffs(sp.fbTilt, 'peaking', 3200, m.frontBackPresenceDb || 0, 1.4, this.sr);
          } else {
            sp.active = false;
          }
        }
      }
      if (c.multichannel) {
        this.upmixStereo = !!c.multichannel.upmixStereo;
        this.lfeGain = Math.pow(10, (c.multichannel.lfeGainDb || 0) / 20);
        const lfeHz = c.multichannel.lfeCrossoverHz === 80 ? 80 : 120;
        setBiquadCoeffs(this.lfeLP1, 'lowpass', lfeHz, 0, 0.71, this.sr);
        setBiquadCoeffs(this.lfeLP2, 'lowpass', lfeHz, 0, 0.71, this.sr);
      }
      if (c.protection) {
        const rawHr = Number.isFinite(c.protection.headroomDb) ? c.protection.headroomDb : 0;
        this.headroomDb = Math.max(-24, Math.min(6, rawHr));
        this.headroomLinear = Math.pow(10, this.headroomDb / 20);
        const rawTrim = Number.isFinite(c.protection.outputTrimDb) ? c.protection.outputTrimDb : 0;
        this.outputTrimLinear = Math.pow(10, Math.max(-24, Math.min(12, rawTrim)) / 20);
        if (!this.hasConfigured) {
          this.smoothHeadroom = this.headroomLinear;
          this.smoothOutputTrim = this.outputTrimLinear;
        }
        this.limiterEnabled = c.protection.limiterEnabled !== false;
        const rawCeil = Number.isFinite(c.protection.limiterCeilingDb) ? c.protection.limiterCeilingDb : -0.3;
        this.limiterCeiling = Math.pow(10, Math.max(-12, Math.min(-0.05, rawCeil)) / 20);
        this.loudnessMatch = c.protection.loudnessMatchedBypass !== false;
        this.bypassed = !!c.protection.bypassed;
        const rawBal = Number.isFinite(c.protection.balanceDb)
          ? c.protection.balanceDb
          : Number.isFinite(c.room?.balanceDb)
            ? c.room.balanceDb
            : 0;
        const clampedBal = Math.max(-2, Math.min(2, rawBal));
        this.balGainL = Math.pow(10, -clampedBal / 40);
        this.balGainR = Math.pow(10, clampedBal / 40);
        if (!this.hasConfigured) {
          this.smoothBalL = this.balGainL;
          this.smoothBalR = this.balGainR;
        }
      }
      if (c.monitor) {
        this.monitorMono = !!c.monitor.mono;
        this.singleCenterSpeaker = !!c.monitor.singleCenterSpeaker;
        this.monitorDim = !!c.monitor.dim;
        this.monitorSideOnly = !!c.monitor.sideOnly;
        this.monitorSoloChannel =
          c.monitor.soloChannel === 'left' || c.monitor.soloChannel === 'right'
            ? c.monitor.soloChannel
            : 'none';
        this.monitorSwapLR = !!c.monitor.swapLR;
        this.monitorPolarityInvert = !!c.monitor.polarityInvert;
        this.monitorBandSolo =
          c.monitor.bandSolo === 'low' ||
          c.monitor.bandSolo === 'mid' ||
          c.monitor.bandSolo === 'high'
            ? c.monitor.bandSolo
            : 'off';
      }
      if (typeof c.useCustomIR === 'boolean') {
        this.useCustomIR = c.useCustomIR && this.hrirConvolver.active;
      }
      this.hasConfigured = true;
    } else if (msg.type === 'setCustomHRIR') {
      const { leftTaps, rightTaps, lrTaps, rlTaps, enabled } = msg.payload || {};
      if (Array.isArray(leftTaps) && Array.isArray(rightTaps) && leftTaps.length > 0 && rightTaps.length > 0) {
        this.hrirConvolver.loadIR(leftTaps, rightTaps, lrTaps, rlTaps);
        this.useCustomIR = !!enabled && this.hrirConvolver.active;
      } else {
        this.hrirConvolver.clear();
        this.useCustomIR = false;
      }
    } else if (msg.type === 'setStudioBRIR') {
      const { leftTaps, rightTaps, lrTaps, rlTaps, enabled } = msg.payload || {};
      if (Array.isArray(leftTaps) && Array.isArray(rightTaps) && leftTaps.length > 0 && rightTaps.length > 0) {
        this.brirConvolver.loadIR(leftTaps, rightTaps, lrTaps, rlTaps);
        this.useStudioBRIR = !!enabled && this.brirConvolver.active;
      } else {
        this.brirConvolver.clear();
        this.useStudioBRIR = false;
      }
    } else if (msg.type === 'pingSpeaker') {
      this.pingTargetIdx = msg.speakerIndex ?? 0;
      this.pingTotal = Math.round(this.sr * (msg.durationSec ?? 0.35));
      this.pingRemaining = this.pingTotal;
    }
  }

  nextPingSample() {
    if (this.pingRemaining <= 0) return 0;
    this.pingRemaining -= 1;
    // Deterministic LCG white -> gentle LP for pleasant band-limited ping
    this.pingNoiseSeed = (Math.imul(this.pingNoiseSeed, 1664525) + 1013904223) >>> 0;
    const white = (this.pingNoiseSeed / 2147483648) - 1;
    const shaped = runBiquadMono(this.pingBP, white);
    const pos = 1 - this.pingRemaining / this.pingTotal;
    const env = Math.sin(Math.min(1, pos) * Math.PI);
    return shaped * env * 0.48;
  }

  readFracDelay(buf, writeIdx, delaySamp) {
    const len = buf.length;
    let r = writeIdx - delaySamp;
    while (r < 0) r += len;
    const i0 = Math.floor(r) % len;
    const i1 = (i0 + 1) % len;
    const frac = r - Math.floor(r);
    return buf[i0] * (1 - frac) + buf[i1] * frac;
  }

  applyMicroDriver(l, r) {
    let outL = l;
    let outR = r;

    // Subtle micro-driver excursion compression + tanh saturation (consumer/portable ONLY; 0 on studios)
    const d = this.microDriverDrive;
    if (d > 0.005) {
      const peak = Math.max(Math.abs(outL), Math.abs(outR));
      if (peak > this.mdEnv) {
        this.mdEnv = flushDenormal(this.mdAttack * this.mdEnv + (1 - this.mdAttack) * peak);
      } else {
        this.mdEnv = flushDenormal(this.mdRelease * this.mdEnv + (1 - this.mdRelease) * peak);
      }
      const thresh = 0.65 - d * 0.42;
      const ratio = 1 + d * 2.5;
      let gain = 1.0;
      if (this.mdEnv > thresh && this.mdEnv > 1e-6) {
        const compressed = thresh + (this.mdEnv - thresh) / ratio;
        gain = compressed / this.mdEnv;
      }
      const cL = outL * gain;
      const cR = outR * gain;
      const pre = 1 + d * 1.8;
      const norm = 1 / Math.tanh(pre);
      const wet = d * 0.65;
      const sL = Math.tanh(cL * pre) * norm;
      const sR = Math.tanh(cR * pre) * norm;
      outL = cL * (1 - wet) + sL * wet;
      outR = cR * (1 - wet) + sR * wet;
    }

    this.dynOut[0] = flushDenormal(outL);
    this.dynOut[1] = flushDenormal(outR);
  }

  applyMonoLow(l, r) {
    let outL = l;
    let outR = r;
    if (this.monoLowHz > 0) {
      // Mid/Side LR4 highpass strictly on Side: leaves Mid bass 100% phase-pure while summing lows to mono
      const mid = (outL + outR) * 0.5;
      const side = (outL - outR) * 0.5;
      const sideHp = runBiquadMono(this.mlHp2, runBiquadMono(this.mlHp1, side));
      outL = mid + sideHp;
      outR = mid - sideHp;
    }
    this.dynOut[0] = flushDenormal(outL);
    this.dynOut[1] = flushDenormal(outR);
  }

  process(inputs, outputs) {
    const input = inputs[0];
    const output = outputs[0];
    if (!output || output.length < 2) return true;

    const outL = output[0];
    const outR = output[1];
    const blockLen = outL.length;
    const inChCount = input ? input.length : 0;
    this.lastInputChannels = inChCount;

    const cfDelaySamp = this.cfDelaySamp;
    const erLen = this.erLen;
    const rmsCoeff = this.rmsCoeff;
    const bypassStep = this.bypassStep;
    const dimStep = this.dimStep;
    const monStep = this.monStep;
    const paramStep = this.paramStep;
    const upmixDelayL = this.upmixDelayL;
    const upmixDelayR = this.upmixDelayR;
    const convOut = this.convOut;

    // Pre-compute target 2x2 monitor routing matrix once per block
    let tLL = 1, tLR = 0, tRL = 0, tRR = 1;
    if (this.monitorSideOnly) {
      tLL = 0.5; tLR = -0.5; tRL = 0.5; tRR = -0.5;
    } else if (this.monitorMono) {
      tLL = 0.5; tLR = 0.5; tRL = 0.5; tRR = 0.5;
    } else if (this.monitorSoloChannel === 'left') {
      tLL = 1; tLR = 0; tRL = 0; tRR = 0;
    } else if (this.monitorSoloChannel === 'right') {
      tLL = 0; tLR = 0; tRL = 0; tRR = 1;
    }
    if (this.monitorSwapLR) {
      const sL1 = tLL; tLL = tLR; tLR = sL1;
      const sR1 = tRL; tRL = tRR; tRR = sR1;
    }
    if (this.monitorPolarityInvert) {
      tLL = -tLL; tLR = -tLR; tRL = -tRL; tRR = -tRR;
    }

    const tFull = this.monitorBandSolo === 'off' ? 1 : 0;
    const tLow = this.monitorBandSolo === 'low' ? 1 : 0;
    const tMid = this.monitorBandSolo === 'mid' ? 1 : 0;
    const tHigh = this.monitorBandSolo === 'high' ? 1 : 0;
    const tDim = this.monitorDim ? 0.1 : 1.0;
    const brirLive = this.roomEnabled && this.useStudioBRIR && this.brirConvolver.active;

    for (let i = 0; i < blockLen; i++) {
      // Gather raw dry stereo reference (guarded against non-finite input)
      let rawL = 0;
      let rawR = 0;
      if (inChCount >= 2 && input[0] && input[1]) {
        rawL = Number.isFinite(input[0][i]) ? input[0][i] : 0;
        rawR = Number.isFinite(input[1][i]) ? input[1][i] : 0;
      } else if (inChCount === 1 && input[0]) {
        rawL = Number.isFinite(input[0][i]) ? input[0][i] : 0;
        rawR = rawL;
      }

      const ping = this.nextPingSample();

      // Track dry peak & K-weighted power
      const inAbs = Math.max(Math.abs(rawL), Math.abs(rawR));
      if (inAbs > this.inPeak) this.inPeak = inAbs;
      const kDryL = runBiquadL(this.kHpL, runBiquadL(this.kPreL, rawL));
      const kDryR = runBiquadR(this.kHpR, runBiquadR(this.kPreR, rawR));
      this.drySqAvg = flushDenormal(
        this.drySqAvg + rmsCoeff * ((kDryL * kDryL + kDryR * kDryR) * 0.5 - this.drySqAvg)
      );

      // Smooth bypass crossfade
      const targetBypass = this.bypassed ? 1 : 0;
      if (this.bypassMix < targetBypass) this.bypassMix = Math.min(1, this.bypassMix + bypassStep);
      else if (this.bypassMix > targetBypass) this.bypassMix = Math.max(0, this.bypassMix - bypassStep);

      // Smooth 15 ms pre-headroom ramp protects internal biquads and room sum from zipper noise
      const hrDiff = this.headroomLinear - this.smoothHeadroom;
      if (hrDiff > paramStep) this.smoothHeadroom += paramStep;
      else if (hrDiff < -paramStep) this.smoothHeadroom -= paramStep;
      else this.smoothHeadroom = this.headroomLinear;
      let sL = rawL * this.smoothHeadroom;
      let sR = rawR * this.smoothHeadroom;
      if (this.singleCenterSpeaker && !brirLive) {
        const mIn = (sL + sR) * 0.5;
        sL = mIn;
        sR = mIn;
      }

      let wetL = 0;
      let wetR = 0;

      if (this.roomEnabled) {
        if (brirLive) {
          const aL = Math.abs(rawL);
          const aR = Math.abs(rawR);
          if (aL > this.chPeaks[0]) this.chPeaks[0] = aL;
          if (aR > this.chPeaks[1]) this.chPeaks[1] = aR;
          // Feed clean un-narrowed, un-crossed-over stereo straight into baked Studio BRIR
          this.brirConvolver.processSample(sL, sR, convOut);
          let bL = convOut[0];
          let bR = convOut[1];
          if (this.brirApplySpeakerTone) {
            bL = runBiquadL(this.envHP, bL);
            bR = runBiquadR(this.envHP, bR);
            if (this.envUseLP) {
              bL = runBiquadL(this.envLP, bL);
              bR = runBiquadR(this.envLP, bR);
            }
            if (this.colorSmoothing) {
              const ca = this.tiltCoeffAlpha;
              let maxDiff = 0;
              for (let b = 0; b < this.colorBandCount; b++) {
                const cbq = this.colorBands[b];
                const ct = this.colorTargets[b];
                const d0 = ct.b0 - cbq.b0; const d1 = ct.b1 - cbq.b1; const d2 = ct.b2 - cbq.b2;
                const d3 = ct.a1 - cbq.a1; const d4 = ct.a2 - cbq.a2;
                cbq.b0 += ca * d0; cbq.b1 += ca * d1; cbq.b2 += ca * d2; cbq.a1 += ca * d3; cbq.a2 += ca * d4;
                const m = Math.max(Math.abs(d0), Math.abs(d1), Math.abs(d2), Math.abs(d3), Math.abs(d4));
                if (m > maxDiff) maxDiff = m;
              }
              if (maxDiff < 1e-6) {
                for (let b = 0; b < this.colorBandCount; b++) {
                  const cbq = this.colorBands[b];
                  const ct = this.colorTargets[b];
                  cbq.b0 = ct.b0; cbq.b1 = ct.b1; cbq.b2 = ct.b2; cbq.a1 = ct.a1; cbq.a2 = ct.a2;
                }
                this.colorSmoothing = false;
              }
            }
            for (let b = 0; b < this.colorBandCount; b++) {
              bL = runBiquadL(this.colorBands[b], bL);
              bR = runBiquadR(this.colorBands[b], bR);
            }
            this.applyMicroDriver(bL, bR);
            bL = this.dynOut[0];
            bR = this.dynOut[1];
            this.applyMonoLow(bL, bR);
            bL = this.dynOut[0];
            bR = this.dynOut[1];
          }
          const bwDiff = this.brirWetMix - this.smoothBrirWet;
          if (bwDiff > paramStep) this.smoothBrirWet += paramStep;
          else if (bwDiff < -paramStep) this.smoothBrirWet -= paramStep;
          else this.smoothBrirWet = this.brirWetMix;
          const mix = this.smoothBrirWet;
          wetL = sL * (1 - mix) + bL * mix;
          wetR = sR * (1 - mix) + bR * mix;
        } else {
        // Apply smoothly ramped room Stereo Width & Mono Check strictly when Virtual Room is enabled
        // so EQ Only mode never inherits narrowed consumer preset width (e.g. Smartphone 25%)
        const targetWidth = this.monoSum ? 0 : this.stereoWidth;
        const wDiff = targetWidth - this.smoothWidth;
        if (wDiff > this.widthStep) this.smoothWidth += this.widthStep;
        else if (wDiff < -this.widthStep) this.smoothWidth -= this.widthStep;
        else this.smoothWidth = targetWidth;
        const mid = (sL + sR) * 0.5;
        const side = (sL - sR) * 0.5 * this.smoothWidth;
        const wL = mid + side;
        const wR = mid - side;

        // Strictly complementary HF Air Preservation split (zero 8 kHz phase notch!)
        this.airLpL = flushDenormal(this.airLpL + this.airLpAlpha * (wL - this.airLpL));
        this.airLpR = flushDenormal(this.airLpR + this.airLpAlpha * (wR - this.airLpR));
        const lowL = this.airLpL;
        const lowR = this.airLpR;
        const airL = wL - lowL;
        const airR = wR - lowR;
        const airBypassAmt = this.airPreservation;
        const roomInL = lowL + airL * (1 - airBypassAmt * 0.85);
        const roomInR = lowR + airR * (1 - airBypassAmt * 0.85);
        // Update decorrelator for stereo-to-surround upmix
        this.upmixBufL[this.upmixIdx] = roomInL;
        this.upmixBufR[this.upmixIdx] = roomInR;
        const dSurroundL = this.upmixBufL[(this.upmixIdx + this.upmixLen - upmixDelayL) % this.upmixLen];
        const dSurroundR = this.upmixBufR[(this.upmixIdx + this.upmixLen - upmixDelayR) % this.upmixLen];
        this.upmixIdx = (this.upmixIdx + 1) % this.upmixLen;

        // Multichannel Binaural Speaker Array
        let binL = 0;
        let binR = 0;
        let normWeight = 0;
        const isNativeMC = inChCount > 2;

        for (let s = 0; s < this.speakerCount; s++) {
          const sp = this.speakerMeta[s];
          let chSample = 0;

          if (isNativeMC && sp.channelIndex < inChCount && input[sp.channelIndex]) {
            chSample = input[sp.channelIndex][i] * this.smoothHeadroom;
          } else if (this.speakerCount === 2) {
            chSample = s === 0 ? roomInL : roomInR;
          } else if (this.upmixStereo) {
            if (s === 0) chSample = roomInL * 0.78;
            else if (s === 1) chSample = roomInR * 0.78;
            else if (sp.isLfe) chSample = (roomInL + roomInR) * 0.35;
            else if (sp.channelIndex === 2) chSample = (roomInL + roomInR) * 0.28; // Center
            else if (sp.channelIndex === 4 || sp.channelIndex === 6) chSample = (dSurroundL - dSurroundR * 0.5) * 0.32;
            else if (sp.channelIndex === 5 || sp.channelIndex === 7) chSample = (dSurroundR - dSurroundL * 0.5) * 0.32;
            else chSample = (dSurroundL + dSurroundR) * 0.14 * (s % 2 === 0 ? 1 : -0.6); // Height beds
          } else {
            if (s === 0) chSample = roomInL;
            else if (s === 1) chSample = roomInR;
          }

          if (this.pingRemaining > 0 && s === this.pingTargetIdx) {
            chSample += ping;
          }

          if (!sp.active) continue;
          chSample *= sp.userGain;
          const ca = Math.abs(chSample);
          if (ca > this.chPeaks[s]) this.chPeaks[s] = ca;

          if (sp.isLfe) {
            const lfe = runBiquadMono(this.lfeLP2, runBiquadMono(this.lfeLP1, chSample)) * this.lfeGain * 0.707;
            binL += lfe;
            binR += lfe;
            continue;
          }

          normWeight += 1;

          // Series pinna/front-back shaping -> ITD delay line (eliminates metallic comb filtering!)
          const shaped = runBiquadMono(sp.fbTilt, runBiquadMono(sp.pinna2, runBiquadMono(sp.pinna1, chSample)));
          const dBuf = sp.delayBuf;
          dBuf[sp.delayIdx] = shaped;
          const delayedL = this.readFracDelay(dBuf, sp.delayIdx, sp.leftDelaySamp);
          const delayedR = this.readFracDelay(dBuf, sp.delayIdx, sp.rightDelaySamp);
          const torso = dBuf[(sp.delayIdx + dBuf.length - sp.torsoDelaySamp) % dBuf.length] * sp.torsoGain;
          sp.delayIdx = (sp.delayIdx + 1) % dBuf.length;

          binL += runBiquadMono(sp.shadowL, (delayedL + torso) * sp.leftGain);
          binR += runBiquadMono(sp.shadowR, (delayedR + torso) * sp.rightGain);
        }

        // Normalize multi-speaker sum gently so 7.1.4 stays loudness-balanced vs clean unity 2.0
        const spNorm = normWeight > 2 ? 1.0 / Math.sqrt(normWeight * 0.42) : 1.0;
        binL *= spNorm;
        binR *= spNorm;

        // Environment coloration filters + bandwidth limit (skip 20 kHz LP to avoid HF phase shift vs bypassed air)
        binL = runBiquadL(this.envHP, binL);
        binR = runBiquadR(this.envHP, binR);
        if (this.envUseLP) {
          binL = runBiquadL(this.envLP, binL);
          binR = runBiquadR(this.envLP, binR);
        }
        if (this.colorSmoothing) {
          const ca = this.tiltCoeffAlpha;
          let maxDiff = 0;
          for (let b = 0; b < this.colorBandCount; b++) {
            const cbq = this.colorBands[b];
            const ct = this.colorTargets[b];
            const d0 = ct.b0 - cbq.b0; const d1 = ct.b1 - cbq.b1; const d2 = ct.b2 - cbq.b2;
            const d3 = ct.a1 - cbq.a1; const d4 = ct.a2 - cbq.a2;
            cbq.b0 += ca * d0; cbq.b1 += ca * d1; cbq.b2 += ca * d2; cbq.a1 += ca * d3; cbq.a2 += ca * d4;
            const m = Math.max(Math.abs(d0), Math.abs(d1), Math.abs(d2), Math.abs(d3), Math.abs(d4));
            if (m > maxDiff) maxDiff = m;
          }
          if (maxDiff < 1e-6) {
            for (let b = 0; b < this.colorBandCount; b++) {
              const cbq = this.colorBands[b];
              const ct = this.colorTargets[b];
              cbq.b0 = ct.b0; cbq.b1 = ct.b1; cbq.b2 = ct.b2; cbq.a1 = ct.a1; cbq.a2 = ct.a2;
            }
            this.colorSmoothing = false;
          }
        }
        for (let b = 0; b < this.colorBandCount; b++) {
          binL = runBiquadL(this.colorBands[b], binL);
          binR = runBiquadR(this.colorBands[b], binR);
        }

        // Consumer/portable micro-driver dynamics (strictly bypassed on studios)
        this.applyMicroDriver(binL, binR);
        binL = this.dynOut[0];
        binR = this.dynOut[1];

        // Early Reflections (6 taps L/R)
        this.erBufL[this.erIdx] = binL;
        this.erBufR[this.erIdx] = binR;
        let erOutL = 0;
        let erOutR = 0;
        for (let t = 0; t < this.erDelaysSamp.length; t++) {
          const d = this.erDelaysSamp[t];
          const tap = this.erBufL[(this.erIdx + erLen - d) % erLen];
          const tapR = this.erBufR[(this.erIdx + erLen - ((d + 37) % (erLen - 2))) % erLen];
          const w = (1 - t * 0.12) * 0.24 * (t % 2 === 0 ? 1 : -0.82);
          erOutL += (t % 2 === 0 ? tap : tapR) * w;
          erOutR += (t % 2 === 0 ? tapR : tap) * w;
        }
        this.erIdx = (this.erIdx + 1) % erLen;

        // 2-Band Jot 4x4 Hadamard FDN Late Reverb (independent low <320 Hz & mid/high RT60)
        const fdnIn = (binL + binR) * 0.5 + (erOutL - erOutR) * 0.2;
        const d0 = this.fdnBufs[0][this.fdnIdxs[0]];
        const d1 = this.fdnBufs[1][this.fdnIdxs[1]];
        const d2 = this.fdnBufs[2][this.fdnIdxs[2]];
        const d3 = this.fdnBufs[3][this.fdnIdxs[3]];
        const sA = this.fdnSplitAlpha;
        const dmp = this.fdnDamp;

        this.fdnLoStates[0] = flushDenormal(this.fdnLoStates[0] + sA * (d0 - this.fdnLoStates[0]));
        this.fdnLoStates[1] = flushDenormal(this.fdnLoStates[1] + sA * (d1 - this.fdnLoStates[1]));
        this.fdnLoStates[2] = flushDenormal(this.fdnLoStates[2] + sA * (d2 - this.fdnLoStates[2]));
        this.fdnLoStates[3] = flushDenormal(this.fdnLoStates[3] + sA * (d3 - this.fdnLoStates[3]));

        const hi0 = d0 - this.fdnLoStates[0];
        const hi1 = d1 - this.fdnLoStates[1];
        const hi2 = d2 - this.fdnLoStates[2];
        const hi3 = d3 - this.fdnLoStates[3];

        this.fdnLpStates[0] = flushDenormal(hi0 * (1 - dmp) + this.fdnLpStates[0] * dmp);
        this.fdnLpStates[1] = flushDenormal(hi1 * (1 - dmp) + this.fdnLpStates[1] * dmp);
        this.fdnLpStates[2] = flushDenormal(hi2 * (1 - dmp) + this.fdnLpStates[2] * dmp);
        this.fdnLpStates[3] = flushDenormal(hi3 * (1 - dmp) + this.fdnLpStates[3] * dmp);

        const a0 = this.fdnLoStates[0] * this.fdnGainLow[0] + this.fdnLpStates[0] * this.fdnGainMid[0];
        const a1 = this.fdnLoStates[1] * this.fdnGainLow[1] + this.fdnLpStates[1] * this.fdnGainMid[1];
        const a2 = this.fdnLoStates[2] * this.fdnGainLow[2] + this.fdnLpStates[2] * this.fdnGainMid[2];
        const a3 = this.fdnLoStates[3] * this.fdnGainLow[3] + this.fdnLpStates[3] * this.fdnGainMid[3];

        // Orthogonal Hadamard mixing matrix * 0.5
        const h0 = (a0 + a1 + a2 + a3) * 0.5;
        const h1 = (a0 - a1 + a2 - a3) * 0.5;
        const h2 = (a0 + a1 - a2 - a3) * 0.5;
        const h3 = (a0 - a1 - a2 + a3) * 0.5;
        this.fdnBufs[0][this.fdnIdxs[0]] = fdnIn + h0;
        this.fdnBufs[1][this.fdnIdxs[1]] = -fdnIn + h1;
        this.fdnBufs[2][this.fdnIdxs[2]] = fdnIn * 0.8 + h2;
        this.fdnBufs[3][this.fdnIdxs[3]] = -fdnIn * 0.8 + h3;
        for (let k = 0; k < 4; k++) {
          this.fdnIdxs[k] = (this.fdnIdxs[k] + 1) % this.fdnBufs[k].length;
        }
        const fdnOutL = (a0 + a2) * 0.5;
        const fdnOutR = (a1 + a3) * 0.5;

        const erDiff = this.erUserScale - this.smoothErScale;
        if (erDiff > paramStep) this.smoothErScale += paramStep;
        else if (erDiff < -paramStep) this.smoothErScale -= paramStep;
        else this.smoothErScale = this.erUserScale;
        const ambDiff = this.ambienceScale - this.smoothAmbScale;
        if (ambDiff > paramStep) this.smoothAmbScale += paramStep;
        else if (ambDiff < -paramStep) this.smoothAmbScale -= paramStep;
        else this.smoothAmbScale = this.ambienceScale;
        const erMix = this.erGain * this.smoothErScale;
        const lateMix = this.lateGain * this.smoothAmbScale;

        // Scale bypassed HF air by spNorm so low + air sum identically with zero gain step!
        const airScale = airBypassAmt * 0.85 * spNorm;
        wetL = binL + erOutL * erMix + fdnOutL * lateMix + airL * airScale;
        wetR = binR + erOutR * erMix + fdnOutR * lateMix + airR * airScale;
        }

        // Enforce true post-room mono (Mono Cube / Budget Mono Phone / 1-SPK) or bass-mono (Club PA <140 Hz)
        if (!brirLive || this.brirApplySpeakerTone) {
          if (this.monoSum || (!brirLive && this.singleCenterSpeaker)) {
            const m = (wetL + wetR) * 0.5;
            wetL = m;
            wetR = m;
          } else if (this.monoLowHz > 0) {
            this.applyMonoLow(wetL, wetR);
            wetL = this.dynOut[0];
            wetR = this.dynOut[1];
          }
        }

        // Smooth 15 ms preset loudness-matched makeup gain & per-speaker level trim
        // Baked Studio BRIRs are already K-weighted unity-normalized -> skip procedural makeup gain unless Speaker Tone is on
        const targetMakeup = brirLive && !this.brirApplySpeakerTone ? 1.0 : this.envMakeupLinear;
        const mkDiff = targetMakeup - this.smoothMakeup;
        if (mkDiff > paramStep) this.smoothMakeup += paramStep;
        else if (mkDiff < -paramStep) this.smoothMakeup -= paramStep;
        else this.smoothMakeup = targetMakeup;
        const stDiff = this.speakerTrimLinear - this.smoothSpeakerTrim;
        if (stDiff > paramStep) this.smoothSpeakerTrim += paramStep;
        else if (stDiff < -paramStep) this.smoothSpeakerTrim -= paramStep;
        else this.smoothSpeakerTrim = this.speakerTrimLinear;
        const totalRoomGain = this.smoothMakeup * this.smoothSpeakerTrim;
        wetL *= totalRoomGain;
        wetR *= totalRoomGain;

        // Smooth 20 ms clickless crossfade across speaker/room switches
        if (this.roomFade < 1.0) {
          this.roomFade = Math.min(1.0, this.roomFade + this.roomFadeStep);
          const f = this.roomFade;
          wetL = wetL * f + this.switchHoldL * (1 - f);
          wetR = wetR * f + this.switchHoldR * (1 - f);
          this.switchHoldL = flushDenormal(this.switchHoldL * 0.985);
          this.switchHoldR = flushDenormal(this.switchHoldR * 0.985);
        }
        this.lastRoomWetL = wetL;
        this.lastRoomWetR = wetR;
      } else {
        // Pure transparent EQ Only path (no room stereo narrowing or coloration)
        const aL = Math.abs(rawL);
        const aR = Math.abs(rawR);
        if (aL > this.chPeaks[0]) this.chPeaks[0] = aL;
        if (aR > this.chPeaks[1]) this.chPeaks[1] = aR;
        wetL = sL + (this.pingRemaining > 0 ? ping : 0);
        wetR = sR + (this.pingRemaining > 0 ? ping : 0);
        this.lastRoomWetL = 0;
        this.lastRoomWetR = 0;
      }

      // Crossfeed Stage (Phase-Safe ITD, M/S Contour EQ, or Natural Broadband ITD)
      // Bypassed in 1-SPK mode and while a baked Studio BRIR is active (spatial crosstalk is baked in)
      const targetCrossfeed =
        this.singleCenterSpeaker || brirLive
          ? 0
          : this.roomEnabled
            ? Math.min(1.0, this.crossfeedAmount * this.crossfeedGeometryScale)
            : this.crossfeedAmount;
      const cfDiff = targetCrossfeed - this.smoothCrossfeed;
      if (cfDiff > paramStep) this.smoothCrossfeed += paramStep;
      else if (cfDiff < -paramStep) this.smoothCrossfeed -= paramStep;
      else this.smoothCrossfeed = targetCrossfeed;
      const effCrossfeed = this.smoothCrossfeed;

      if (this.crossfeedMode === 'ms-contour' && effCrossfeed > 0.01) {
        const amt = Math.max(0, Math.min(1, effCrossfeed));
        const m = (wetL + wetR) * 0.5;
        const s = (wetL - wetR) * 0.5;
        const shapedM = runBiquadMono(
          this.msMidHigh,
          runBiquadMono(this.msMidDip, runBiquadMono(this.msMidLow, m))
        );
        const shapedS = runBiquadMono(
          this.msSideTame,
          runBiquadMono(this.msSideBoost, runBiquadMono(this.msSideHP, s))
        );
        const outM = m * (1 - amt) + shapedM * amt;
        const outS = s * (1 - amt) + shapedS * amt;
        wetL = outM + outS;
        wetR = outM - outS;
      } else if (this.crossfeedMode !== 'off' && effCrossfeed > 0.01) {
        this.cfBufL[this.cfIdx] = wetL;
        this.cfBufR[this.cfIdx] = wetR;
        const tapL = this.cfBufL[(this.cfIdx + this.cfDelayLen - cfDelaySamp) % this.cfDelayLen];
        const tapR = this.cfBufR[(this.cfIdx + this.cfDelayLen - cfDelaySamp) % this.cfDelayLen];
        this.cfIdx = (this.cfIdx + 1) % this.cfDelayLen;

        const cfAmt = effCrossfeed * 0.56;
        if (this.crossfeedMode === 'phase-safe') {
          // 4th-order 600 Hz Butterworth LPF -> hard-left 200 Hz bleeds with ITD delay,
          // while hard-left 5 kHz stays attenuated well below -40 dB in the right channel
          const lfCrossL = runBiquadL(this.cfLPF2, runBiquadL(this.cfLPF1, tapL));
          const lfCrossR = runBiquadR(this.cfLPF2, runBiquadR(this.cfLPF1, tapR));
          wetL = wetL * (1 - cfAmt * 0.38) + lfCrossR * cfAmt;
          wetR = wetR * (1 - cfAmt * 0.38) + lfCrossL * cfAmt;
        } else {
          wetL = wetL * (1 - cfAmt * 0.42) + tapR * cfAmt;
          wetR = wetR * (1 - cfAmt * 0.42) + tapL * cfAmt;
        }
      }

      // Optional Custom HRIR Partitioned FFT Convolution (up to 65,536 taps, stereo or true-stereo)
      if (this.useCustomIR && this.hrirConvolver.active) {
        this.hrirConvolver.processSample(wetL, wetR, convOut);
        wetL = wetL * 0.2 + convOut[0] * 0.8;
        wetR = wetR * 0.2 + convOut[1] * 0.8;
      }

      // Parametric Headphone Calibration EQ Chain (up to 16 bands)
      for (let b = 0; b < this.calBandCount; b++) {
        wetL = runBiquadL(this.calBands[b], wetL);
        wetR = runBiquadR(this.calBands[b], wetR);
      }

      const otDiff = this.outputTrimLinear - this.smoothOutputTrim;
      if (otDiff > paramStep) this.smoothOutputTrim += paramStep;
      else if (otDiff < -paramStep) this.smoothOutputTrim -= paramStep;
      else this.smoothOutputTrim = this.outputTrimLinear;
      wetL *= this.smoothOutputTrim;
      wetR *= this.smoothOutputTrim;

      // Headphone L/R Balance Trim (+/- 2.0 dB, 15 ms zipper-free ramp, unity at 0.0 dB)
      const bLDiff = this.balGainL - this.smoothBalL;
      if (bLDiff > paramStep) this.smoothBalL += paramStep;
      else if (bLDiff < -paramStep) this.smoothBalL -= paramStep;
      else this.smoothBalL = this.balGainL;
      const bRDiff = this.balGainR - this.smoothBalR;
      if (bRDiff > paramStep) this.smoothBalR += paramStep;
      else if (bRDiff < -paramStep) this.smoothBalR -= paramStep;
      else this.smoothBalR = this.balGainR;
      wetL *= this.smoothBalL;
      wetR *= this.smoothBalR;

      // Global Output Tilt (+/- 3.0 dB/oct centered at 1 kHz; strictly linear, zipper-free coeff smoothing)
      if (this.tiltActive) {
        const ta = this.tiltCoeffAlpha;
        const lo = this.tiltLo;
        const loT = this.tiltLoTarget;
        const hi = this.tiltHi;
        const hiT = this.tiltHiTarget;
        lo.b0 += ta * (loT.b0 - lo.b0);
        lo.b1 += ta * (loT.b1 - lo.b1);
        lo.b2 += ta * (loT.b2 - lo.b2);
        lo.a1 += ta * (loT.a1 - lo.a1);
        lo.a2 += ta * (loT.a2 - lo.a2);
        hi.b0 += ta * (hiT.b0 - hi.b0);
        hi.b1 += ta * (hiT.b1 - hi.b1);
        hi.b2 += ta * (hiT.b2 - hi.b2);
        hi.a1 += ta * (hiT.a1 - hi.a1);
        hi.a2 += ta * (hiT.a2 - hi.a2);
        wetL = runBiquadL(hi, runBiquadL(lo, wetL));
        wetR = runBiquadR(hi, runBiquadR(lo, wetR));
      }

      // Track wet K-weighted loudness using its OWN independent filter state
      const kWetL = runBiquadL(this.kWetHpL, runBiquadL(this.kWetPreL, wetL));
      const kWetR = runBiquadR(this.kWetHpR, runBiquadR(this.kWetPreR, wetR));
      this.wetSqAvg = flushDenormal(
        this.wetSqAvg + rmsCoeff * ((kWetL * kWetL + kWetR * kWetR) * 0.5 - this.wetSqAvg)
      );

      // Smooth loudness-matched dry compensation
      let matchGain = 1.0;
      if (this.loudnessMatch && this.drySqAvg > 1e-6 && this.wetSqAvg > 1e-6) {
        matchGain = Math.sqrt(this.wetSqAvg / this.drySqAvg);
        matchGain = Math.max(0.25, Math.min(4.0, matchGain));
      }

      const dryOutL = rawL * matchGain;
      const dryOutR = rawR * matchGain;

      let finalL = wetL * (1 - this.bypassMix) + dryOutL * this.bypassMix;
      let finalR = wetR * (1 - this.bypassMix) + dryOutR * this.bypassMix;

      // 2ms Lookahead Safety Peak Limiter
      if (this.limiterEnabled) {
        const delayedL = this.limBufL[this.limIdx];
        const delayedR = this.limBufR[this.limIdx];
        this.limBufL[this.limIdx] = finalL;
        this.limBufR[this.limIdx] = finalR;
        this.limIdx = (this.limIdx + 1) % this.limLookahead;

        const peak = Math.max(Math.abs(finalL), Math.abs(finalR));
        const targetG = peak > this.limiterCeiling ? this.limiterCeiling / peak : 1.0;
        if (targetG < this.limGain) {
          this.limGain = flushDenormal(this.limAttack * this.limGain + (1 - this.limAttack) * targetG);
        } else {
          this.limGain = flushDenormal(this.limRelease * this.limGain + (1 - this.limRelease) * targetG);
        }

        finalL = delayedL * this.limGain;
        finalR = delayedR * this.limGain;
        if (finalL > this.limiterCeiling) finalL = this.limiterCeiling;
        else if (finalL < -this.limiterCeiling) finalL = -this.limiterCeiling;
        if (finalR > this.limiterCeiling) finalR = this.limiterCeiling;
        else if (finalR < -this.limiterCeiling) finalR = -this.limiterCeiling;

        const grDb = -20 * Math.log10(Math.max(1e-6, this.limGain));
        if (grDb > this.maxGR) this.maxGR = grDb;
      }

      // Pro Monitor Controller (clickless 8 ms smoothed 2x2 matrix + warm LR4 band solo + Dim -20 dB)
      this.mLL += (tLL - this.mLL) > monStep ? monStep : (tLL - this.mLL) < -monStep ? -monStep : (tLL - this.mLL);
      this.mLR += (tLR - this.mLR) > monStep ? monStep : (tLR - this.mLR) < -monStep ? -monStep : (tLR - this.mLR);
      this.mRL += (tRL - this.mRL) > monStep ? monStep : (tRL - this.mRL) < -monStep ? -monStep : (tRL - this.mRL);
      this.mRR += (tRR - this.mRR) > monStep ? monStep : (tRR - this.mRR) < -monStep ? -monStep : (tRR - this.mRR);

      const inMonL = finalL;
      const inMonR = finalR;
      const matL = this.mLL * inMonL + this.mLR * inMonR;
      const matR = this.mRL * inMonL + this.mRR * inMonR;

      // Always clock LR4 crossover states so switching Band Solo never clicks or thumps
      const lowL = runBiquadL(this.monLp250b, runBiquadL(this.monLp250a, matL));
      const lowR = runBiquadR(this.monLp250b, runBiquadR(this.monLp250a, matR));
      const hp250L = runBiquadL(this.monHp250b, runBiquadL(this.monHp250a, matL));
      const hp250R = runBiquadR(this.monHp250b, runBiquadR(this.monHp250a, matR));
      const midL = runBiquadL(this.monLp4kb, runBiquadL(this.monLp4ka, hp250L));
      const midR = runBiquadR(this.monLp4kb, runBiquadR(this.monLp4ka, hp250R));
      const highL = runBiquadL(this.monHp4kb, runBiquadL(this.monHp4ka, matL));
      const highR = runBiquadR(this.monHp4kb, runBiquadR(this.monHp4ka, matR));

      this.bFull += (tFull - this.bFull) > monStep ? monStep : (tFull - this.bFull) < -monStep ? -monStep : (tFull - this.bFull);
      this.bLow += (tLow - this.bLow) > monStep ? monStep : (tLow - this.bLow) < -monStep ? -monStep : (tLow - this.bLow);
      this.bMid += (tMid - this.bMid) > monStep ? monStep : (tMid - this.bMid) < -monStep ? -monStep : (tMid - this.bMid);
      this.bHigh += (tHigh - this.bHigh) > monStep ? monStep : (tHigh - this.bHigh) < -monStep ? -monStep : (tHigh - this.bHigh);

      finalL = matL * this.bFull + lowL * this.bLow + midL * this.bMid + highL * this.bHigh;
      finalR = matR * this.bFull + lowR * this.bLow + midR * this.bMid + highR * this.bHigh;

      if (this.dimGain < tDim) this.dimGain = Math.min(tDim, this.dimGain + dimStep);
      else if (this.dimGain > tDim) this.dimGain = Math.max(tDim, this.dimGain - dimStep);
      finalL *= this.dimGain;
      finalR *= this.dimGain;

      if (!Number.isFinite(finalL)) finalL = 0;
      if (!Number.isFinite(finalR)) finalR = 0;
      finalL = flushDenormal(finalL);
      finalR = flushDenormal(finalR);

      const absL = Math.abs(finalL);
      const absR = Math.abs(finalR);
      if (absL > this.outPeakL) this.outPeakL = absL;
      if (absR > this.outPeakR) this.outPeakR = absR;
      const outAbs = absL > absR ? absL : absR;
      if (outAbs > this.outPeak) this.outPeak = outAbs;
      if (outAbs > 1.0) this.clippedFlag = true;
      this.corrLR += finalL * finalR;
      this.corrLL += finalL * finalL;
      this.corrRR += finalR * finalR;

      outL[i] = finalL;
      outR[i] = finalR;
      this.meterCount += 1;
    }

    if (this.meterCount >= 2048) {
      const inLufs = Math.max(-70, -0.691 + 10 * Math.log10(Math.max(1e-8, this.drySqAvg)));
      const outLufs = Math.max(-70, -0.691 + 10 * Math.log10(Math.max(1e-8, this.wetSqAvg)));
      const convLatency =
        (this.roomEnabled && this.useStudioBRIR && this.brirConvolver.active ? PART_SIZE : 0) +
        (this.useCustomIR && this.hrirConvolver.active ? PART_SIZE : 0);
      const p = this.meterMsg.payload;
      p.inLufs = inLufs;
      p.outLufs = outLufs;
      p.inPeakDb = this.inPeak > 1e-6 ? 20 * Math.log10(this.inPeak) : -96;
      p.outPeakDb = this.outPeak > 1e-6 ? 20 * Math.log10(this.outPeak) : -96;
      p.outPeakLDb = this.outPeakL > 1e-6 ? 20 * Math.log10(this.outPeakL) : -96;
      p.outPeakRDb = this.outPeakR > 1e-6 ? 20 * Math.log10(this.outPeakR) : -96;
      const corrDenom = Math.sqrt(this.corrLL * this.corrRR);
      p.phaseCorrelation = corrDenom > 1e-12 ? Math.max(-1, Math.min(1, this.corrLR / corrDenom)) : 0;
      p.gainReductionDb = this.maxGR;
      p.loudnessDeltaDb = outLufs - inLufs;
      p.headroomDb = this.headroomDb;
      p.clipped = this.clippedFlag;
      p.inputChannels = this.lastInputChannels;
      p.convolutionLatencySamples = convLatency;
      const chOut = p.channelLevelsDb;
      for (let k = 0; k < MAX_SPEAKERS; k++) {
        chOut[k] = this.chPeaks[k] > 1e-6 ? 20 * Math.log10(this.chPeaks[k]) : -96;
        this.chPeaks[k] = 0;
      }
      this.port.postMessage(this.meterMsg);
      this.meterCount = 0;
      this.inPeak = 0;
      this.outPeak = 0;
      this.outPeakL = 0;
      this.outPeakR = 0;
      this.corrLR = 0;
      this.corrLL = 0;
      this.corrRR = 0;
      this.maxGR = 0;
      this.clippedFlag = false;
    }

    return true;
  }
}

if (typeof registerProcessor === 'function') {
  registerProcessor('truephones-processor', TruePhonesProcessor);
}
if (typeof module !== 'undefined' && module.exports) {
  module.exports = { TruePhonesProcessor };
}
