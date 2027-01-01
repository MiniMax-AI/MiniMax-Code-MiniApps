// Each insert owns its delay lines, envelopes and linear memory. The compiled
// module is shared. Never fetch, compile or wait on a message in process().
class SoundCraftProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return ['threshold', 'ratio', 'attack', 'release', 'mix', 'room', 'damping', 'ceiling']
      .map(name => ({ name, automationRate: 'k-rate' }));
  }

  constructor({ processorOptions: { module, kind } }) {
    super();
    this.kind = kind;
    this.api = new WebAssembly.Instance(module).exports;
    this.handle = this.api.create(sampleRate, kind);
    if (!this.handle) throw new Error('SoundCraft initialization failed');
    this.refreshViews();
    this.elapsed = 0;
    this.port.onmessage = ({ data }) => {
      if (!this.handle) return;
      if (data === 'dispose') {
        this.api.destroy(this.handle);
        this.handle = 0;
        this.port.close();
      } else if (data === 'reset' && this.kind === 3) {
        this.api.reset_meter(this.handle);
        this.elapsed = 0;
      }
    };
  }

  refreshViews() {
    const { api, handle } = this;
    this.left = new Float32Array(api.memory.buffer, api.left(handle), 128);
    this.right = new Float32Array(api.memory.buffer, api.right(handle), 128);
  }

  process(inputs, outputs, p) {
    const { api, handle, kind } = this;
    if (!handle) return false;
    const input = inputs[0], output = outputs[0];
    const frames = output[0].length;
    if (frames !== 128) throw new Error('Unsupported SoundCraft render quantum');
    if (input.length) {
      this.left.set(input[0]);
      this.right.set(input[1] || input[0]);
    } else {
      this.left.fill(0);
      this.right.fill(0);
    }
    switch (kind) {
      case 0: api.process(handle, frames, p.threshold[0], p.ratio[0], p.attack[0], p.release[0]); break;
      case 1: api.process(handle, frames, p.mix[0], p.room[0], p.damping[0], 0); break;
      case 2: api.process(handle, frames, p.ceiling[0], p.release[0], 0, 0); break;
      case 3:
        api.process(handle, frames, 0, 0, 0, 0);
        this.elapsed += frames;
        if (this.elapsed >= sampleRate / 5) {
          this.elapsed = 0;
          this.port.postMessage({ integrated: api.integrated(handle), momentary: api.momentary(handle),
            shortTerm: api.short_term(handle), truePeak: api.true_peak(handle) });
        }
        break;
    }
    if (!this.left.length) this.refreshViews(); // memory.grow detaches old views
    // Meter is a silent tap. The main graph already feeds the speakers.
    if (kind !== 3) {
      output[0].set(this.left);
      output[1].set(this.right);
    }
    return true;
  }
}
registerProcessor('cutline-soundcraft', SoundCraftProcessor);
