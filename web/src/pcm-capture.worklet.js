// A bounded mono buffer. No microphone audio is ever connected to the speaker.
class PcmCaptureProcessor extends AudioWorkletProcessor {
  constructor(options) {
    super();
    this.samples = new Float32Array(Math.ceil(sampleRate * 30));
    this.frames = 0;
    this.lastSound = 0;
    this.lastAudible = 0;
    this.soundFrames = 0;
    this.heardSpeech = false;
    this.reportedSpeech = null;
    this.version = 0;
    this.candidate = false;
    this.quietSent = false;
    this.limitSent = false;
    this.autoEndpoint = options.processorOptions?.autoEndpoint === true;
    this.endpointClosed = false;
    this.room = null;
    this.inLeadIn = true;
    this.roomProbe = { frames: 0, sum: 0, squares: 0, minShape: Infinity, maxShape: 0 };
    this.voicedRun = null;
    this.port.onmessage = ({ data }) => {
      if (data?.type !== "snapshot") return;
      const end = this.heardSpeech
        ? Math.min(this.frames, this.lastAudible + Math.ceil(sampleRate * 0.25)) : this.frames;
      const copy = this.samples.slice(0, end);
      this.port.postMessage({ type: "snapshot", id: data.id, samples: copy,
        version: this.version, heardSpeech: this.heardSpeech, frames: this.frames }, [copy.buffer]);
    };
  }

  // A single steady tone satisfies x[n-d]+x[n+d]-2x[n] = k*x[n].
  // Measuring across 12 samples also tolerates a microphone's PCM quantization.
  isHum(start, end) {
    let energy = 0, curvature = 0, cross = 0;
    for (let n = start + 12; n < end - 12; n++) {
      const x = this.samples[n];
      const bend = this.samples[n - 12] + this.samples[n + 12] - 2 * x;
      energy += x * x;
      curvature += bend * bend;
      cross += x * bend;
    }
    return curvature > 0 && cross * cross > 0.97 * energy * curvature;
  }

  resetProbe() {
    const probe = this.roomProbe;
    probe.frames = probe.sum = probe.squares = probe.maxShape = 0;
    probe.minShape = Infinity;
  }

  // Voiced syllables contain similar waveforms one pitch period apart.
  // Sampling every fourth frame keeps this check cheap on the audio thread.
  hasVoicing() {
    const start = this.frames - 128;
    if (start < 200) return false;
    for (let lag = 40; lag <= 200; lag += 4) {
      let energy = 0, prior = 0, cross = 0;
      for (let i = start; i < this.frames; i += 4) {
        const x = this.samples[i], y = this.samples[i - lag];
        energy += x * x;
        prior += y * y;
        cross += x * y;
      }
      if (cross > 0 && cross * cross > 0.72 * energy * prior) return true;
    }
    return false;
  }

  observeSoftVoice(rms, shape, size) {
    if (rms < 0.0025 || shape < 0.025 || shape > 0.8 ||
      this.isHum(this.frames - size, this.frames) || !this.hasVoicing()) return;
    let run = this.voicedRun;
    if (!run || this.frames - run.last > sampleRate * 0.10 || this.frames - run.start > sampleRate * 0.45) {
      run = this.voicedRun = { start: this.frames - size, frames: 0,
        minRms: rms, maxRms: rms, minShape: shape, maxShape: shape };
    }
    run.last = this.frames;
    run.frames += size;
    run.minRms = Math.min(run.minRms, rms);
    run.maxRms = Math.max(run.maxRms, rms);
    run.minShape = Math.min(run.minShape, shape);
    run.maxShape = Math.max(run.maxShape, shape);
    // Even a one-syllable reply can have only 70–100 ms of voiced audio.
    // Require both a changing envelope and harmonics to distinguish it from hum.
    if (run.frames >= sampleRate * 0.072 && run.maxRms > 2 * run.minRms &&
      run.maxShape > run.minShape + 0.05) {
      this.heardSpeech = true;
      this.inLeadIn = false;
      this.resetProbe();
    }
  }

  observeRoom(rms, shape, size) {
    if (rms >= 0.018) this.inLeadIn = false;
    const lead = this.inLeadIn;
    const probe = this.roomProbe;
    if (!lead && (!this.heardSpeech || rms < 0.0015 || rms >= 0.018 || this.matchesRoom(rms, shape, size))) {
      if (probe.frames) this.resetProbe();
      return;
    }
    if (!lead && probe.frames && Math.abs(rms - probe.sum / probe.frames) > 0.35 * rms) {
      this.resetProbe();
    }
    probe.frames += size;
    probe.sum += rms * size;
    probe.squares += rms * rms * size;
    probe.minShape = Math.min(probe.minShape, shape);
    probe.maxShape = Math.max(probe.maxShape, shape);
    if (probe.frames < sampleRate * (lead ? 0.24 : 0.5)) return;
    const mean = probe.sum / probe.frames;
    const deviation = Math.sqrt(Math.max(0, probe.squares / probe.frames - mean * mean));
    const start = this.frames - probe.frames;
    // For an immediate answer there may be no room sample before speech.
    // Only learn its quiet tail if it has the shape of a sustained hum or hiss.
    // A steady vowel can match a hum's level and pitch but contains harmonics.
    const hum = !lead && probe.minShape > 0.012 && probe.maxShape < 0.16 && this.isHum(start, this.frames);
    const hiss = !lead && probe.minShape > 1.05;
    if ((lead || hum || hiss) && mean >= 0.0015 && deviation <= mean * 0.18 &&
      probe.maxShape - probe.minShape <= 0.45) {
      this.room = {
        maxRms: Math.min(0.024, mean + Math.max(mean * 0.20, 5 * deviation)),
        minShape: probe.minShape - 0.08, maxShape: probe.maxShape + 0.08,
        hum,
      };
      if (!lead) this.lastAudible = start;
    } else if (lead && mean < 0.0015) {
      this.room = null;
    }
    this.resetProbe();
  }

  matchesRoom(rms, shape, size) {
    return this.room && rms <= this.room.maxRms &&
      shape >= this.room.minShape && shape <= this.room.maxShape &&
      (!this.room.hum || this.isHum(this.frames - size, this.frames));
  }

  process(inputs, outputs) {
    for (const output of outputs) for (const channel of output) channel.fill(0);
    const input = inputs[0]?.[0];
    if (!input?.length || this.limitSent || this.endpointClosed) return true;
    const size = Math.min(input.length, this.samples.length - this.frames);
    if (size <= 0) return true;
    let energy = 0;
    let differenceEnergy = 0;
    for (let i = 0; i < size; i++) {
      this.samples[this.frames + i] = input[i];
      energy += input[i] * input[i];
      if (i > 0) {
        const difference = input[i] - input[i - 1];
        differenceEnergy += difference * difference;
      }
    }
    this.frames += size;
    const rms = Math.sqrt(energy / size);
    // Both energy and short-term spectral shape must match the room tone.
    // A soft voice with a different shape still invalidates a pending result.
    const shape = energy ? Math.sqrt(differenceEnergy / energy) : 0;
    this.observeRoom(rms, shape, size);
    const roomTone = this.matchesRoom(rms, shape, size);
    if (rms >= 0.002 && !roomTone) {
      this.lastAudible = this.frames;
      this.version++;
      this.quietSent = false;
      if (this.candidate) {
        this.candidate = false;
        this.port.postMessage({ type: "resumed", version: this.version });
      }
    }
    if (rms >= 0.018) {
      this.soundFrames += size;
      this.lastSound = this.frames;
      this.quietSent = false;
    } else if (!this.heardSpeech && this.soundFrames >= sampleRate * 0.08 && !roomTone &&
      rms >= 0.01 && shape > 0.02 && shape < 0.85 && !this.isHum(this.frames - size, this.frames)) {
      // Count the softer voiced ending of a short answer such as "네" after
      // a clear onset. Room tone alone cannot start or establish an answer.
      this.soundFrames += size;
    } else {
      this.soundFrames = 0;
    }
    if (this.soundFrames >= sampleRate * 0.12) this.heardSpeech = true;
    if (!this.heardSpeech && !roomTone) this.observeSoftVoice(rms, shape, size);
    if (this.reportedSpeech !== this.heardSpeech) {
      this.reportedSpeech = this.heardSpeech;
      this.port.postMessage({ type: "state", heardSpeech: this.heardSpeech });
    }
    // The hard limit wins over an endpoint/candidate on the same render block.
    if (this.frames >= this.samples.length) {
      this.limitSent = true;
      this.port.postMessage({ type: "limit" });
      return true;
    }
    const quietFrames = this.frames - Math.max(this.lastSound, this.lastAudible);
    // Start transcribing during a pause. A new word invalidates the preview
    // and joins the same recording until a full response boundary is reached.
    if (this.heardSpeech && !this.candidate && quietFrames >= sampleRate * 0.32) {
      this.candidate = true;
      this.port.postMessage({ type: "candidate", version: this.version });
    }
    if (this.heardSpeech && !this.quietSent && quietFrames >= sampleRate * 1.05) {
      this.quietSent = true;
      // Commit the endpoint on the audio thread, before notifying a potentially
      // busy UI thread. A later word must never enter an already-ended buffer.
      this.endpointClosed = this.autoEndpoint;
      this.port.postMessage({ type: "quiet" });
    }
    return true;
  }
}
registerProcessor("dolbom-pcm-capture", PcmCaptureProcessor);
