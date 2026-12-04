/** Offline ocean synthesis. Every source belongs to this instance and is closed when its panel closes. */
export class OceanAudio {
  private context: AudioContext | null = null;
  private volume: GainNode | null = null;
  async play(level: number): Promise<void> {
    if (!this.context) {
      const ctx = new AudioContext(); this.context = ctx;
      const buffer = ctx.createBuffer(1, ctx.sampleRate * 12, ctx.sampleRate);
      const samples = buffer.getChannelData(0); let brown = 0;
      for (let i = 0; i < samples.length; i++) {
        brown = (brown + (Math.random() * 2 - 1) * .035) / 1.02;
        // Crossfade the seam with a periodic envelope, preventing a click at each loop.
        samples[i] = brown * (.4 + .3 * Math.sin(i / ctx.sampleRate * Math.PI / 3)) * Math.min(1, i / 200, (samples.length - 1 - i) / 200);
      }
      const noise = ctx.createBufferSource(); noise.buffer = buffer; noise.loop = true;
      const filter = ctx.createBiquadFilter(); filter.type = 'lowpass'; filter.frequency.value = 1300;
      const gain = ctx.createGain(); gain.gain.value = level * .65; this.volume = gain;
      const swell = ctx.createGain(); swell.gain.value = .7;
      const wave = ctx.createOscillator(); wave.frequency.value = .085;
      const depth = ctx.createGain(); depth.gain.value = .13;
      wave.connect(depth); depth.connect(swell.gain); wave.start();
      noise.connect(filter); filter.connect(swell); swell.connect(gain); gain.connect(ctx.destination); noise.start();
    }
    this.setVolume(level); await this.context.resume();
  }
  setVolume(level: number): void { if (this.volume && this.context) this.volume.gain.setTargetAtTime(level * .65, this.context.currentTime, .1); }
  pause(): void { void this.context?.suspend(); }
  dispose(): void { void this.context?.close(); this.context = null; this.volume = null; }
}
