/* Audio-only telemetry. Nothing in the mixer writes back to a car. */
const RACE_AUDIO_MANIFEST = {
  engines: {
    apex_gt:    { identity: 'V8 aspirado', gears: 6, trim: .95,
      recordings: ['idle', 'low', 'mid', 'high', 'deceleration'] },
    vortex_rs:  { identity: 'V12 aspirado', gears: 7, trim: 1.07,
      recordings: ['low', 'mid', 'high', 'deceleration'] },
    falcon_r:   { identity: 'Quatro cilindros turbo', gears: 6, trim: 1.03, turbo: true },
    titan_x:    { identity: 'V8 supercharged', gears: 6, trim: .92, shared: 'apex_gt' },
    phantom_xr: { identity: 'V10 aspirado', gears: 7, trim: 1.04 },
    inferno_gt: { identity: 'V8 biturbo', gears: 7, trim: .98, turbo: true, shared: 'apex_gt' },
    glacier_r:  { identity: 'Seis cilindros boxer', gears: 6, trim: 1,
      recordings: ['idle', 'low', 'mid', 'high', 'deceleration'] },
    venom_s:    { identity: 'Cinco cilindros turbo', gears: 6, trim: 1.01, turbo: true },
  },
  sharedEngine: 'shared',
  layers: { idle: 0, low: .27, mid: .54, high: .84, deceleration: .54 },
  loops: {
    asphalt: ['tires/asphalt', 'effects'], skid: ['tires/skid', 'effects'],
    curb: ['surfaces/curb', 'effects'], grass: ['surfaces/grass', 'effects'],
    dirt: ['surfaces/dirt', 'effects'], sand: ['surfaces/sand', 'effects'],
    gravel: ['surfaces/gravel', 'effects'], wet: ['tires/wet', 'effects'],
    spray: ['weather/spray', 'effects'], rain: ['weather/rain', 'ambience'],
    track: ['ambience/track', 'ambience'], distant: ['ambience/distant-engines', 'opponents'],
    whistle: ['turbo/whistle', 'effects'], boost: ['turbo/air', 'effects'],
    draft: ['turbo/draft', 'effects'],
  },
  cues: {
    pad: 'turbo/pad', draftReady: 'turbo/draft-ready',
    light: 'collisions/light', heavy: 'collisions/heavy',
    barrier: 'collisions/barrier', tree: 'collisions/tree',
    countdown: 'ui/countdown', start: 'ui/start', lap: 'ui/lap', lastLap: 'ui/last-lap',
    finish: 'ui/finish', record: 'ui/record', win: 'ui/win', navigate: 'ui/navigate',
  },
};

class RaceAudio {
  static unit(value) { return Math.max(0, Math.min(value, 1)); }

  constructor(preferences) {
    this.preferences = preferences;
    this.cache = new Map();
    this.shots = new Set();
    this.sources = new Set();
    this.targets = new WeakMap();
    this.ctx = null;
    this.race = null;
    this.restorePreferences();
  }

  init() {
    const Context = window.AudioContext || window.webkitAudioContext;
    if (!Context) return;
    try {
      if (!this.ctx) {
        this.ctx = new Context();
        this.master = this.ctx.createGain();
        const compressor = this.ctx.createDynamicsCompressor();
        compressor.threshold.value = -12;
        compressor.ratio.value = 5;
        this.master.connect(compressor).connect(this.ctx.destination);
        this.buses = {};
        for (const name of ['engine', 'opponents', 'effects', 'ambience', 'interface']) {
          this.buses[name] = this.ctx.createGain();
          this.buses[name].connect(this.master);
        }
        this.applyVolumes();
        this.load(RACE_AUDIO_MANIFEST.cues.navigate);
      }
      if (this.ctx.state === 'suspended' || this.ctx.state === 'interrupted') {
        this.ctx.resume().catch(() => {});
      }
    } catch (error) {
      console.warn('Áudio da corrida indisponível.', error);
    }
  }

  restorePreferences() {
    const { muted, ...volumes } = this.preferences.audio();
    this.muted = muted;
    this.volumes = volumes;
    this.applyVolumes();
  }

  toggleMute() {
    this.muted = !this.muted;
    this.applyVolumes();
    this.preferences.saveAudio({ muted: this.muted });
  }

  setVolume(name, value, commit = false) {
    if (!Object.hasOwn(this.volumes, name) || !Number.isFinite(value) || value < 0 || value > 1) return;
    this.volumes[name] = value;
    this.applyVolumes();
    if (commit) this.preferences.saveAudio({ [name]: value });
  }

  smooth(parameter, value, time = .055) {
    if (this.targets.get(parameter) === value) return;
    this.targets.set(parameter, value);
    parameter.setTargetAtTime(value, this.ctx.currentTime, time);
  }

  applyVolumes() {
    if (!this.buses) return;
    this.smooth(this.master.gain, this.muted ? 0 : .8 * this.volumes.master);
    for (const [name, bus] of Object.entries(this.buses)) this.smooth(bus.gain, this.volumes[name]);
  }

  load(path) {
    if (!this.cache.has(path)) {
      const url = './assets/audio/' + path + '.ogg';
      const entry = { buffer: null };
      entry.ready = fetch(url).then(response => {
        if (!response.ok) throw Error('HTTP ' + response.status);
        return response.arrayBuffer();
      }).then(data => this.ctx.decodeAudioData(data)).then(buffer => entry.buffer = buffer).catch(error => {
        console.warn('Gravação de áudio indisponível', url, error.message);
      });
      this.cache.set(path, entry);
    }
    return this.cache.get(path);
  }

  enginePath(profile, layer) {
    let directory = RACE_AUDIO_MANIFEST.sharedEngine;
    if (profile.recordings?.includes(layer)) directory = profile.id;
    else if (RACE_AUDIO_MANIFEST.engines[profile.shared]?.recordings?.includes(layer)) directory = profile.shared;
    return 'engines/' + directory + '/' + layer;
  }

  begin(scene) {
    this.end();
    this.race = {
      scene, paused: false, time: 0, nextImpact: 0, loops: new Map(),
      voices: scene.cars.map(car => ({
        car, profile: { id: car.vehicle.id, ...RACE_AUDIO_MANIFEST.engines[car.vehicle.id] },
        gear: 1, rpm: 0, lastSpeed: car.speed, shift: 0, loops: new Map(), distance: 0,
      })),
    };
    this.race.player = this.race.voices.find(voice => voice.car.isPlayer);
    this.race.opponents = this.race.voices.filter(voice => !voice.car.isPlayer);
    if (!this.ctx) return;
    for (const { profile } of this.race.voices) {
      for (const layer of [...Object.keys(RACE_AUDIO_MANIFEST.layers), 'shift']) {
        this.load(this.enginePath(profile, layer));
      }
    }
    for (const path of Object.values(RACE_AUDIO_MANIFEST.cues)) this.load(path);
  }

  detach(node, fade) {
    // The ended handler releases connections even when a scene is replaced mid-fade.
    this.smooth(node.gain.gain, 0, fade / 4);
    node.source.stop(this.ctx.currentTime + fade);
  }

  end(scene) {
    const race = this.race;
    if (race && (!scene || race.scene === scene)) {
      this.race = null;
      for (const { loops } of race.voices) this.clearLoops(loops);
      this.clearLoops(race.loops);
    }
    this.stopShots(scene, .09);
  }

  stopShots(scene, fade) {
    for (const shot of this.shots) {
      if (!scene || shot.scene === scene) {
        this.shots.delete(shot);
        this.detach(shot, fade);
      }
    }
  }

  clearLoops(loops) {
    for (const node of loops.values()) this.detach(node, .12);
    loops.clear();
  }

  dispose() {
    this.end();
    this.cache.clear();
    if (this.ctx && this.ctx.state !== 'closed') this.ctx.close().catch(() => {});
  }

  pause(scene, paused) {
    const race = this.race;
    if (!race || race.scene !== scene) return;
    race.paused = paused;
    if (!paused) return;
    for (const loops of [race.loops, ...race.voices.map(voice => voice.loops)]) {
      for (const node of loops.values()) this.smooth(node.gain.gain, 0);
    }
    this.stopShots(scene, .06);
  }

  source(buffer, bus, loop, pan) {
    const source = this.ctx.createBufferSource();
    const gain = this.ctx.createGain();
    const stereo = this.ctx.createStereoPanner?.();
    source.buffer = buffer;
    source.loop = loop;
    gain.gain.value = 0;
    source.connect(gain);
    if (stereo) {
      stereo.pan.value = pan;
      gain.connect(stereo).connect(this.buses[bus]);
    } else gain.connect(this.buses[bus]);
    const node = { source, gain, stereo };
    this.sources.add(node);
    return node;
  }

  release(node) {
    this.sources.delete(node);
    node.source.disconnect();
    node.gain.disconnect();
    node.stereo?.disconnect();
  }

  loop(loops, path, bus, volume, rate = 1, pan = 0) {
    const time = this.race.time;
    let node = loops.get(path);
    if (volume < .002) {
      if (node && time - node.heardAt > .25) {
        loops.delete(path);
        this.detach(node, .065);
      } else if (node) this.smooth(node.gain.gain, 0);
      return;
    }
    if (!node) {
      const { buffer } = this.load(path);
      if (!buffer) return;
      node = this.source(buffer, bus, true, pan);
      node.source.playbackRate.value = rate;
      node.source.onended = () => this.release(node);
      node.source.start();
      loops.set(path, node);
    }
    node.heardAt = time;
    this.smooth(node.gain.gain, volume);
    this.smooth(node.source.playbackRate, rate);
    if (node.stereo) this.smooth(node.stereo.pan, pan);
  }

  shot(path, bus, volume, pan = 0, scene = this.race?.scene) {
    if (this.ctx?.state !== 'running' || this.muted || !this.volumes[bus]
      || this.shots.size >= 8 || (this.race?.paused && this.race.scene === scene)) return;
    const { buffer } = this.load(path);
    if (!buffer) return;
    const node = this.source(buffer, bus, false, pan);
    node.scene = scene;
    this.shots.add(node);
    node.source.onended = () => {
      this.shots.delete(node);
      this.release(node);
    };
    node.source.start();
    this.smooth(node.gain.gain, volume, .008);
  }

  cue(name, volume = .48, scene = this.race?.scene) {
    const path = RACE_AUDIO_MANIFEST.cues[name];
    if (path) this.shot(path, path.startsWith('ui/') ? 'interface' : 'effects', volume, 0, scene);
  }

  boost() { this.cue('pad'); }
  draftReady() { this.cue('draftReady', .3); }

  impact(a, b, shape, speed) {
    const race = this.race;
    if (!race || race.paused || race.time < race.nextImpact) return;
    const player = race.scene.player;
    const distance = Math.hypot(player.x - a.x, player.y - a.y);
    const volume = (a.isPlayer || b.isPlayer ? 1 : this.attenuation(distance) * .5)
      * (.2 + .65 * RaceAudio.unit(speed / 310));
    if (volume < .035) return;
    race.nextImpact = race.time + .16;
    const name = shape.fixed ? (shape.natural?.tree ? 'tree' : 'barrier')
      : speed >= 145 ? 'heavy' : 'light';
    this.shot(RACE_AUDIO_MANIFEST.cues[name], 'effects', volume, this.pan(a.x - player.x));
  }

  attenuation(distance) { return Math.pow(1 - RaceAudio.unit(distance / 730), 2); }

  sourceCount() {
    return this.sources.size;
  }

  pan(dx) {
    const camera = this.race.scene.cameras.main;
    return Math.max(-.88, Math.min(.88, dx * camera.zoom / (camera.width * .46)));
  }

  // Thresholds are fractions of each car's reference road speed and are audio-only.
  drive(voice, dt, gearSound, pan) {
    const { car, profile } = voice;
    const speed = car.speed;
    const throttle = car.audioThrottle ?? 0;
    const braking = car.visualBraking;
    const acceleration = Math.max(-1, Math.min(1, (speed - voice.lastSpeed) / (dt * 440)));
    voice.lastSpeed = speed;
    const roadRatio = speed / car.profile.maxSpeed;
    const band = (gear) => .18 + .84 * gear / profile.gears;
    voice.shift = Math.max(0, voice.shift - dt);
    const previous = voice.gear;
    if (!voice.shift) {
      if (voice.gear < profile.gears && roadRatio > band(voice.gear) && throttle > .15 && !braking) voice.gear++;
      else if (voice.gear > 1 && roadRatio < band(voice.gear - 1) - .11) voice.gear--;
    }
    if (previous !== voice.gear) {
      voice.shift = voice.gear > previous ? .27 : .16;
      if (gearSound > .01) {
        this.shot(this.enginePath(profile, 'shift'), car.isPlayer ? 'engine' : 'opponents', gearSound, pan);
      }
    }
    const floor = voice.gear === 1 ? 0 : band(voice.gear - 1) - .09;
    const span = band(voice.gear) - floor;
    const gearRpm = RaceAudio.unit((roadRatio - floor) / span);
    const load = throttle * .13 + acceleration * .1 + (car.boostTimer > 0 ? .045 : 0)
      + .035 * car.slipstream.level - (braking ? .12 : 0);
    const rpm = speed < 4 ? 0 : RaceAudio.unit((voice.gear === 1 ? .08 : .37)
      + gearRpm * (voice.gear === 1 ? .78 : .53) + load - .22 * voice.shift / .27);
    voice.rpm += (rpm - voice.rpm) * (1 - Math.exp(-dt / .105));
    voice.coast = speed > 35 ? RaceAudio.unit((1 - throttle) * .75 + (braking ? .25 : 0)) : 0;
  }

  engine(voice, volume, pan, dt) {
    this.drive(voice, dt, volume * .35, pan);
    const { car, rpm, coast, profile, loops } = voice;
    const layers = RACE_AUDIO_MANIFEST.layers;
    const bus = car.isPlayer ? 'engine' : 'opponents';
    const deceleration = voice.coast * RaceAudio.unit(car.speed / 140);
    const centers = Object.keys(layers);
    const revLayers = centers.length - 1;
    for (let i = 0; i < centers.length; i++) {
      const layer = centers[i];
      const center = layers[layer];
      let weight = deceleration;
      if (i < revLayers) {
        const edge = rpm < center ? layers[centers[i - 1]] : layers[centers[i + 1]];
        const flat = i === revLayers - 1 && rpm >= center;
        weight = (flat ? 1 : RaceAudio.unit(1 - Math.abs(rpm - center) / Math.abs((edge ?? 1) - center))) * (1 - deceleration);
      }
      const rate = Math.max(.83, Math.min(1.19, (1 + (rpm - center) * .34) * profile.trim));
      this.loop(loops, this.enginePath(profile, layer), bus, volume * Math.sqrt(weight), rate, pan);
    }
  }

  update(scene, elapsed) {
    const race = this.race;
    if (!race || race.scene !== scene || race.paused || this.ctx?.state !== 'running') return;
    const dt = Math.max(.001, Math.min(elapsed, .08));
    race.time += dt;
    const player = scene.player;
    for (const voice of race.opponents) {
      voice.distance = Math.hypot(voice.car.x - player.x, voice.car.y - player.y);
      // A short preference for currently audible voices keeps the fifth slot stable.
      voice.priority = voice.distance - (voice.detailed ? 25 : 0);
    }
    race.opponents.sort((a, b) => a.priority - b.priority);
    let distant = 0;
    for (let i = 0; i < race.opponents.length; i++) {
      const voice = race.opponents[i];
      const attenuation = this.attenuation(voice.distance);
      voice.detailed = i < (scene.graphics?.audio ?? 5) && attenuation > .012 && this.volumes.opponents > 0;
      const passing = 1 + .14 * RaceAudio.unit(Math.abs(voice.car.speed - player.speed) / 100);
      const volume = voice.detailed ? attenuation * .27 * passing : 0;
      const pan = this.pan(voice.car.x - player.x);
      this.engine(voice, volume, pan, dt);
      if (voice.profile.turbo) {
        const [path] = RACE_AUDIO_MANIFEST.loops.whistle;
        const load = RaceAudio.unit(voice.car.speed / 430) * (voice.car.audioThrottle ?? 0);
        this.loop(voice.loops, path, 'opponents', volume * load * .2, 1, pan);
      }
      if (!voice.detailed) distant += attenuation;
    }
    const own = race.player;
    if (!own) return;
    this.engine(own, this.volumes.engine > 0 ? .65 : 0, 0, dt);
    this.updateEnvironment(scene, own, distant);
  }

  updateEnvironment(scene, voice, distant) {
    const { car, profile } = voice;
    const rain = scene.climate.weather.rain;
    const motion = RaceAudio.unit(car.speed / 430);
    const offRoad = car.surfaceMix;
    const onRoad = 1 - offRoad;
    const runoff = scene.theme.name === 'Forest' ? 'grass' : scene.theme.name === 'Desert' ? 'sand' : 'gravel';
    const soil = runoff === 'grass' && offRoad > .75 ? (offRoad - .75) * 1.2 : 0;
    const slip = RaceAudio.unit((Math.abs(car._lastVL ?? 0) - 72) / 110);
    const braking = car.visualBraking ? RaceAudio.unit((car.speed - 215) / 185) * .62 : 0;
    const curb = scene.audioCurb?.(car) ? motion * .34 : 0;
    const volumes = {
      asphalt: motion * onRoad * (1 - rain) * .22,
      skid: Math.max(slip, braking) * onRoad * .37,
      curb, grass: 0, dirt: soil * motion * .22, sand: 0, gravel: 0,
      wet: rain * motion * onRoad * .36,
      spray: rain * rain * motion * motion * onRoad * .28,
      rain: rain * .45,
      track: (scene.climate.night ? .06 : .16) * (1 - rain * .75) * (1 - (scene.climate.weather.fog ?? 0) * .5),
      distant: Math.min(.22, distant * .2),
      whistle: profile.turbo ? (car.audioThrottle ?? 0) * motion * .25 : 0,
      boost: RaceAudio.unit(car.boostTimer / .19) * motion * .42,
      draft: car.slipstream.level * motion * (car.slipstream.charging ? .28 : .17),
    };
    volumes[runoff] = (offRoad - soil) * motion * .34;
    for (const [name, [path, bus]] of Object.entries(RACE_AUDIO_MANIFEST.loops)) {
      this.loop(this.race.loops, path, bus, this.volumes[bus] > 0 ? volumes[name] : 0);
    }
  }
}
