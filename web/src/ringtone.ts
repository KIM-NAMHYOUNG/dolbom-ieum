// Two short, trilling bells followed by a rest. The Web Audio clock keeps the
// cadence even if the browser throttles JavaScript timers in a background tab.
export function playIncomingRingtone(context: AudioContext, seconds: number): () => void {
  const sampleRate = 24_000;
  const buffer = context.createBuffer(1, 3 * sampleRate, sampleRate);
  const samples = buffer.getChannelData(0);
  const bellDuration = 0.36;
  for (const offset of [0, 0.50]) {
    for (let i = 0; i < bellDuration * sampleRate; i++) {
      const t = i / sampleRate;
      const phase = 2 * Math.PI * t;
      const envelope = Math.min(1, t / 0.016, (bellDuration - t) / 0.045);
      const trill = 0.78 + 0.22 * Math.cos(phase * 20);
      const bell = 0.064 * Math.sin(phase * 523.25) + 0.038 * Math.sin(phase * 783.99);
      samples[offset * sampleRate + i] = envelope * trill * bell;
    }
  }

  const source = context.createBufferSource();
  const volume = context.createGain();
  source.buffer = buffer;
  source.loop = true;
  source.connect(volume);
  volume.connect(context.destination);
  source.onended = () => { source.disconnect(); volume.disconnect(); };
  const start = context.currentTime;
  const end = start + seconds;
  source.start(start);
  source.stop(end);
  return () => {
    const now = context.currentTime;
    volume.gain.setTargetAtTime(0, now, 0.003);
    source.stop(Math.min(end, now + 0.015));
  };
}
