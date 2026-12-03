/** Simple synthesized engine + tyre squeal using WebAudio. */
export class CarAudio {
  constructor() { this.ctx = null; this.enabled = true; }

  start() {
    if (this.ctx) { this.ctx.resume(); return; }
    const AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return;
    const ctx = this.ctx = new AC();
    this.master = ctx.createGain(); this.master.gain.value = 0.5; this.master.connect(ctx.destination);

    // Engine: two detuned saws + a sub, through a throttle-controlled low-pass
    this.engFilter = ctx.createBiquadFilter(); this.engFilter.type = 'lowpass'; this.engFilter.Q.value = 4;
    this.engGain = ctx.createGain(); this.engGain.gain.value = 0;
    this.engFilter.connect(this.engGain).connect(this.master);
    this.oscs = [['sawtooth', 1, 0.35], ['sawtooth', 1.005, 0.25], ['square', 0.5, 0.3]].map(([type, mul, vol]) => {
      const o = ctx.createOscillator(); o.type = type;
      const g = ctx.createGain(); g.gain.value = vol;
      o.connect(g).connect(this.engFilter); o.start();
      return { o, mul };
    });

    // Tyre squeal: band-passed noise
    const len = ctx.sampleRate * 2;
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    const noise = ctx.createBufferSource(); noise.buffer = buf; noise.loop = true;
    this.squealFilter = ctx.createBiquadFilter(); this.squealFilter.type = 'bandpass'; this.squealFilter.frequency.value = 1100; this.squealFilter.Q.value = 9;
    this.squealGain = ctx.createGain(); this.squealGain.gain.value = 0;
    noise.connect(this.squealFilter).connect(this.squealGain).connect(this.master);
    noise.start();
  }

  update(rpm, throttle, slip, grassy) {
    if (!this.ctx) return;
    const t = this.ctx.currentTime;
    this.master.gain.setTargetAtTime(this.enabled ? 0.5 : 0, t, 0.05);
    const f = Math.max(20, rpm / 60 * 2); // 4-cylinder: 2 combustion events per revolution
    for (const { o, mul } of this.oscs) o.frequency.setTargetAtTime(f * mul, t, 0.02);
    this.engFilter.frequency.setTargetAtTime(400 + throttle * 2200 + rpm * 0.15, t, 0.05);
    this.engGain.gain.setTargetAtTime(0.12 + throttle * 0.18, t, 0.05);
    const s = Math.max(0, Math.min(1, slip)) * (1 - grassy * 0.85);
    this.squealGain.gain.setTargetAtTime(s * 0.35, t, 0.04);
    this.squealFilter.frequency.setTargetAtTime(900 + s * 500, t, 0.1);
  }
}
