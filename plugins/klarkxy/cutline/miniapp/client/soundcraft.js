// SoundCraft DSP is local to the editor and to the standalone export bundle.
const CutlineSoundCraft = (() => {
  const kinds = new Map([['scCompressor', 0], ['scReverb', 1], ['scLimiter', 2]]);
  const contexts = new WeakMap();
  let compiled, monitor, monitoring = false;
  const emit = (name, detail) => document.dispatchEvent(new CustomEvent(`soundcraft-${name}`, { detail }));
  function status(ctx, state, message = '') {
    if (ctx === runtime.audio?.ctx) emit('status', { state, message });
  }

  // Slots survive a transient load failure. A later play or monitor request
  // reconnects all still-live inserts, including tracks whose settings haven't changed.
  const waiting = new WeakMap();
  function whenReady(ctx, reconnect) {
    if (!waiting.has(ctx)) waiting.set(ctx, new Set());
    const slots = waiting.get(ctx);
    slots.add(reconnect);
    load(ctx).catch(error => { if (slots.values().next().value === reconnect) toast(error.message); });
    return () => slots.delete(reconnect);
  }

  function load(ctx) {
    if (contexts.has(ctx)) return contexts.get(ctx).promise;
    const record = {};
    contexts.set(ctx, record);
    status(ctx, 'loading');
    record.promise = (async () => {
      if (!ctx.audioWorklet) throw new Error('AudioWorklet unavailable');
      compiled ??= fetch('soundcraft/dsp.wasm').then(response => {
        if (!response.ok) throw new Error(`DSP HTTP ${response.status}`);
        return response.arrayBuffer();
      }).then(bytes => WebAssembly.compile(bytes)).catch(error => { compiled = null; throw error; });
      const [module] = await Promise.all([compiled, ctx.audioWorklet.addModule('soundcraft-worklet.js')]);
      record.module = module;
      for (const reconnect of waiting.get(ctx) || []) reconnect();
      status(ctx, 'ready');
    })().catch(error => {
      contexts.delete(ctx);
      record.error = new Error(`SoundCraft: ${error.message}`);
      status(ctx, 'error', record.error.message);
      throw record.error;
    });
    return record.promise;
  }

  function node(ctx, kind, parameterData = {}) {
    const record = contexts.get(ctx);
    const processor = new AudioWorkletNode(ctx, 'cutline-soundcraft', {
      channelCount: 2, channelCountMode: 'explicit', outputChannelCount: [2],
      processorOptions: { module: record.module, kind }, parameterData,
    });
    processor.onprocessorerror = () => {
      record.error = new Error('SoundCraft: audio processor failed');
      status(ctx, 'error', record.error.message);
    };
    return processor;
  }

  function dispose(processor) {
    processor.onprocessorerror = null;
    processor.port.postMessage('dispose');
    processor.port.close();
    processor.disconnect();
  }

  function insert(ctx, effect, setValue) {
    const names = Object.keys(FableCutFx.FX_DEFS[effect.type].params);
    const values = Object.fromEntries(names.map(name => [name, effect[name]]));
    const processor = node(ctx, kinds.get(effect.type), values);
    return { input: processor, output: processor, nodes: [processor], dispose: () => dispose(processor),
      set(params) { for (const name of names) setValue(processor.parameters.get(name), params[name]); } };
  }

  function stopMonitor() {
    if (!monitor) return;
    const { source, tap } = monitor;
    source.disconnect(tap);
    tap.port.onmessage = null;
    dispose(tap);
    monitor = null;
  }

  function monitorMaster(audio) {
    if (!monitoring || !audio) return;
    const source = audio.masterOut;
    load(audio.ctx).then(() => {
      if (!monitoring || monitor?.source === source || runtime.audio !== audio) return;
      stopMonitor();
      const tap = node(audio.ctx, 3);
      tap.port.onmessage = ({ data }) => {
        for (const key of Object.keys(data)) if (!Number.isFinite(data[key]) || data[key] <= -144) data[key] = null;
        emit('meter', data);
      };
      source.connect(tap);
      tap.connect(audio.ctx.destination);
      monitor = { source, tap };
    }).catch(error => status(audio.ctx, 'error', error.message));
  }

  document.addEventListener('soundcraft-monitor', ({ detail }) => {
    monitoring = detail === true;
    if (monitoring) monitorMaster(ensureAudio());
    else stopMonitor();
  });
  document.addEventListener('soundcraft-reset', () => monitor?.tap.port.postMessage('reset'));
  return { load, insert, whenReady, monitorMaster, isEffect: type => kinds.has(type),
    ready: ctx => !!contexts.get(ctx)?.module,
    check(ctx) { const error = contexts.get(ctx)?.error; if (error) throw error; } };
})();
