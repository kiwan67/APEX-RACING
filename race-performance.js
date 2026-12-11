class RacePerformance {
  static presets = {
    performance: { scale: 50, fps: 30, particles: 40, detail: 0, audio: 2, ground: .5 },
    low: { scale: 75, fps: 60, particles: 100, detail: 1, audio: 3, ground: .65 },
    medium: { scale: 100, fps: 60, particles: 200, detail: 2, audio: 4, ground: .8 },
    high: { scale: 100, fps: 60, particles: 350, detail: 3, audio: 5, ground: 1 },
    ultra: { scale: 100, fps: 120, particles: 500, detail: 4, audio: 5, ground: 1 },
  };
  static scales = [50, 65, 75, 85, 100];
  static limits = [30, 45, 60, 120, 0];
  static metrics = ['ai', 'physics', 'contacts', 'effects'];
  static cases = [
    ['Curto', 'short', 'desert', 2, 'sunny', 'day'],
    ['Longo', 'long', 'lake', 7, 'sunny', 'day'],
    ['Floresta', 'long', 'forest', 7, 'sunny', 'day'],
    ['Chuva noturna', 'long', 'forest', 7, 'heavy-rain', 'night'],
  ];

  static visual(settings, level = 0) {
    const names = Object.keys(this.presets);
    const name = settings.effectsQuality;
    const index = names.indexOf(name);
    const quality = names[Math.max(0, index - Math.min(2, level))];
    const profile = this.presets[quality] ?? this.presets.medium;
    const selected = this.presets[name] ?? this.presets.medium;
    const resolution = settings.renderScale ?? selected.scale;
    const scaleIndex = this.scales.indexOf(resolution);
    const effects = settings.graphicsOptions ?? {};
    const custom = key => level ? null : effects[key];
    return { ...settings, ...profile, effectsQuality: quality,
      detailedTrees: (custom('vegetation') ?? (profile.detail < 2 ? 'simple' : 'detailed')) === 'detailed',
      shadows: (custom('shadows') ?? (profile.detail ? 'on' : 'off')) === 'on',
      reflections: (custom('reflections') ?? (profile.detail > 1 ? 'on' : 'off')) === 'on',
      weatherQuality: custom('weatherEffects') === 'simple' ? 'performance'
        : custom('weatherEffects') === 'full' && profile.detail < 2 ? 'medium' : quality,
      particles: custom('particles') ?? profile.particles,
      audio: custom('audioVoices') ?? profile.audio,
      scale: this.scales[Math.max(0, scaleIndex - Math.max(0, level - 2))],
      fps: settings.fpsLimit ?? selected.fps };
  }

  // Gate the Phaser TimeStep callback. Carry elapsed time to the next accepted
  // update and retain the fractional scheduling phase at rates like 45 Hz.
  static frameGate(step) {
    let elapsed = 0, phase = 0, lastLimit = null;
    return (time, delta, limit) => {
      if (limit !== lastLimit || delta > 100) {
        phase = 0;
        elapsed = 0;
        lastLimit = limit;
      }
      elapsed += delta;
      phase += delta;
      const interval = limit ? 1000 / limit : 0;
      // rAF jitter around a refresh boundary should not discard a whole frame.
      if (limit && phase < interval - .5) return;
      phase = limit ? Math.max(-.5, phase - interval) % interval : 0;
      step(time, elapsed);
      elapsed = 0;
    };
  }

  constructor(game, panel) {
    this.game = game;
    this.panel = panel;
    this.text = panel.querySelector('pre');
    this.graph = panel.querySelector('canvas').getContext('2d');
    this.samples = new Float64Array(360);
    this.cpu = Object.fromEntries(RacePerformance.metrics.map(key => [key, new Float64Array(360)]));
    this.frame = { ai: 0, physics: 0, contacts: 0, effects: 0 };
    this.enabled = false;
    this.fpsLimit = 0;
    this.reset();
    const keydown = event => {
      if (event.code !== 'F3' || event.repeat) return;
      event.preventDefault();
      this.enabled = !this.enabled;
      panel.hidden = !this.enabled;
      this.nextText = 0;
    };
    this.listen = new AbortController();
    window.addEventListener('keydown', keydown, { signal: this.listen.signal });
    game.events.once('destroy', () => this.listen.abort());
  }

  reset() {
    this.count = this.cursor = this.nextText = 0;
    this.level = this.slow = this.fast = this.windowTime = this.windowFrames = 0;
  }

  begin(scene) {
    this.scene = scene;
    this.reset();
  }

  end(scene) {
    if (this.scene !== scene) return;
    this.scene = null;
    this.reset();
  }

  startFrame() {
    for (const key of RacePerformance.metrics) this.frame[key] = 0;
    return this.frame;
  }

  accept(ms, timers = null) {
    if (!(ms > 0) || !Number.isFinite(ms)) return;
    const i = this.cursor;
    this.samples[i] = ms;
    for (const key of RacePerformance.metrics) this.cpu[key][i] = timers?.[key] ?? 0;
    this.count = Math.min(this.count + 1, this.samples.length);
    this.cursor = (i + 1) % this.samples.length;
  }

  stats() {
    if (!this.count) return null;
    const values = Array.from(this.samples.subarray(0, this.count)).sort((a, b) => a - b);
    const avg = list => list.reduce((sum, x) => sum + x, 0) / list.length;
    const percentile = p => values[Math.ceil(values.length * p) - 1];
    const mean = avg(values);
    return { fps: 1000 / mean, current: 1000 / this.samples.at(this.cursor - 1), minimum: 1000 / values.at(-1),
      mean, p50: percentile(.5), p95: percentile(.95), p99: percentile(.99),
      low: values.length >= 100 ? 1000 / avg(values.slice(-Math.ceil(values.length / 100))) : null,
      cpu: Object.fromEntries(RacePerformance.metrics.map(key => [key, avg(this.cpu[key].subarray(0, this.count))])),
    };
  }

  adapt(ms, target) {
    if (ms > 250) return false;
    this.windowTime += ms;
    this.windowFrames++;
    if (this.windowTime < 4000) return false;
    const fps = 1000 * this.windowFrames / this.windowTime;
    this.windowFrames = this.windowTime = 0;
    this.slow = fps < target * .87 ? this.slow + 1 : 0;
    this.fast = fps >= target * .97 ? this.fast + 1 : 0;
    const previous = this.level;
    if (this.slow >= 2) this.level = Math.min(6, this.level + 1);
    if (this.fast >= 4) this.level = Math.max(0, this.level - 1);
    if (previous !== this.level) this.slow = this.fast = 0;
    return previous !== this.level;
  }

  worldStats() {
    const s = this.scene;
    const memory = performance.memory?.usedJSHeapSize;
    const view = s?.cameras.main.worldView;
    let visible = view ? 0 : null;
    if (view) for (const tree of s.visibleCanopies ?? []) {
      const radius = tree.crownSize * .5;
      if (tree.x + radius >= view.left && tree.x - radius <= view.right
        && tree.y + radius >= view.top && tree.y - radius <= view.bottom) visible++;
    }
    return { cars: s?.cars?.length, trees: s?.treeCount, visible,
      particles: s?.worldEffects?.particleCount(), sounds: typeof Audio !== 'undefined' ? Audio.sourceCount?.() : null,
      objects: s?.children?.list?.filter(object => object.visible !== false).length,
      memory: memory === undefined ? null : memory / 1048576,
      quality: s?.graphics?.effectsQuality, scale: s?.graphics?.scale };
  }

  draw(now) {
    if (!this.enabled || now < this.nextText) return;
    this.nextText = now + 250;
    const m = this.stats(), w = this.worldStats();
    const format = value => Number.isFinite(value) ? value.toFixed(1) : 'N/D';
    const cpu = key => this.scene ? m?.cpu[key] : null;
    this.text.textContent = [
      `FPS ${format(m?.current)} | média ${format(m?.fps)} | mín. ${format(m?.minimum)} | 1% ${format(m?.low)}`,
      `Frame ${format(m?.mean)} ms | P95 ${format(m?.p95)} | P99 ${format(m?.p99)}`,
      `CPU ms/frame  IA ${format(cpu('ai'))} | física ${format(cpu('physics'))} | colisões ${format(cpu('contacts'))} | FX ${format(cpu('effects'))}`,
      `Carros ${w.cars ?? 'N/D'} | árvores ${w.visible ?? 'N/D'}/${w.trees ?? 'N/D'} | objetos ${w.objects ?? 'N/D'}`,
      `Partículas ${w.particles ?? 'N/D'} | fontes ${w.sounds ?? 'N/D'} | heap ${format(w.memory)} MiB`,
      `Qualidade ${w.quality ?? 'N/D'} | escala ${w.scale ?? 'N/D'} | GPU N/D`,
    ].join('\n');
    const ctx = this.graph, { width, height } = ctx.canvas;
    ctx.clearRect(0, 0, width, height);
    ctx.fillStyle = '#5ee0ee';
    for (let i = 0; i < this.count; i++) {
      const ms = this.samples[(this.cursor + this.samples.length - this.count + i) % this.samples.length];
      const h = Math.min(height, ms / 50 * height);
      ctx.fillRect(width - this.count + i, height - h, 1, h);
    }
  }

  benchmark(menu) {
    if (this.run) return;
    const panel = document.getElementById('performance-benchmark');
    const output = panel.querySelector('output'), text = panel.querySelector('pre');
    const button = panel.querySelector('button');
    const columns = 'Cenário / perfil | FPS | frame médio/P50/P95/P99 ms | IA/colisões ms | objetos | heap MiB';
    const queue = RacePerformance.cases.flatMap(([name, length, theme, opponents, weather, period]) =>
      Object.keys(RacePerformance.presets).map(quality => ({ name, quality, length, theme, opponents, weather, period })));
    this.run = { queue, index: 0, rows: [], output, text, button };
    text.textContent = columns;
    panel.hidden = false;
    button.textContent = 'Encerrar benchmark';
    button.onclick = () => {
      const scene = this.scene;
      this.run = null;
      panel.hidden = true;
      button.onclick = null;
      if (scene?.benchmarkRun) scene._toMenu();
    };
    menu.scene.start('Race', this.benchmarkData());
  }

  benchmarkData() {
    const run = this.run, entry = run.queue[run.index];
    run.output.textContent = `${run.index + 1}/${run.queue.length} · ${entry.name} · ${entry.quality}`;
    return { config: { ...RACE_DEFAULTS, trackSeed: 'G10-' + entry.name.replaceAll(' ', '-'), difficulty: 'hard',
      trackLengthPreset: entry.length, trackTheme: entry.theme, opponents: entry.opponents,
      weatherPreset: entry.weather, dayPeriod: entry.period },
      benchmarkRun: { ...entry, duration: 0 } };
  }

  benchmarkFrame(scene, delta, timers) {
    const run = this.run, entry = scene.benchmarkRun;
    if (!run || scene.elapsed < 1) return;
    if (!entry.duration) this.count = this.cursor = 0;
    this.accept(delta, timers);
    entry.duration += delta;
    if (entry.duration < 6000) return;
    const m = this.stats(), w = this.worldStats();
    const f = n => Number.isFinite(n) ? n.toFixed(2) : 'N/D';
    run.rows.push(`${entry.name} / ${entry.quality} | ${f(m.fps)} | ${f(m.mean)}/${f(m.p50)}/${f(m.p95)}/${f(m.p99)} | ${f(m.cpu.ai)}/${f(m.cpu.contacts)} | ${w.objects} | ${f(w.memory)}`);
    run.text.textContent = run.text.textContent.split('\n')[0] + '\n' + run.rows.join('\n');
    run.index++;
    if (run.index < run.queue.length) {
      const next = this.benchmarkData();
      if (next.benchmarkRun.name === entry.name) {
        next.trackData = scene.trackData;
        next.theme = scene.theme;
      }
      scene.scene.restart(next);
    } else {
      run.output.textContent = 'Benchmark concluído · limites de FPS desativados durante a medição';
      run.button.textContent = 'Fechar resultados';
      this.run = null;
      scene._toMenu();
    }
  }

  static size(game, scale = 100) {
    const manager = game.scale;
    const { clientWidth, clientHeight } = manager.parent;
    if (!clientWidth || !clientHeight) return;
    const width = Math.max(1, Math.round(clientWidth * scale / 100));
    const height = Math.max(1, Math.round(clientHeight * scale / 100));
    if (manager.width !== width || manager.height !== height) {
      manager.resize(width, height);
    } else if (manager.canvasBounds.width !== clientWidth || manager.canvasBounds.height !== clientHeight) {
      // Two different CSS sizes can round to the same backing resolution.
      manager.refresh();
    }
  }
}
