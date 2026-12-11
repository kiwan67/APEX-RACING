/* Visual effects only. Physics supplies wheel motion, surface and contact data. */
class RaceEffects {
  static profiles = {
    performance: { caps: { dust: 7, turf: 2, smoke: 3, impact: 10, ambient: 3, water: 7 }, wheelLimit: 5, dustInterval: .23, ambientInterval: .4, sparkCount: 3, markLife: 6, markLimit: 60, markWidth: 2 },
    low:    { caps: { dust: 25, turf: 12, smoke: 18, impact: 21, ambient: 24, water: 24 }, wheelLimit: 14, dustInterval: .13, ambientInterval: .18, sparkCount: 5, markLife: 10, markLimit: 192, markWidth: 2.2 },
    medium: { caps: { dust: 65, turf: 32, smoke: 43, impact: 50, ambient: 60, water: 58 }, wheelLimit: 30, dustInterval: .085, ambientInterval: .1, sparkCount: 9, markLife: 14, markLimit: 320, markWidth: 2.7 },
    high:   { caps: { dust: 125, turf: 70, smoke: 95, impact: 90, ambient: 120, water: 95 }, wheelLimit: 52, dustInterval: .055, ambientInterval: .065, sparkCount: 14, markLife: 18, markLimit: 480, markWidth: 3.2 },
  };

  static tuning = {
    dustSpeed: 55, fullDustSpeed: 410, smokeSpeed: 180, skidSpeed: 120,
    brakeTime: .12, deceleration: 320, wheelInterval: .05, smokeInterval: .11,
    impactInterval: .19, fullImpactSpeed: 290, visibilityMargin: 96, markRefresh: 1 / 30, waterSpeed: 75,
  };

  static accelerationProfiles = {
    low: { cap: 24, burst: 2, interval: .18, lanes: 2 },
    medium: { cap: 56, burst: 4, interval: .105, lanes: 3 },
    high: { cap: 96, burst: 7, interval: .07, lanes: 4 },
  };
  static draftPulseTime = .42;

  // Wheel axle, half track width and rear edge in world pixels for the G2 sprites.
  static rearAxles = {
    apex_gt: [-14, 12, -29.3],
    vortex_rs: [-15, 13, -29.4],
    falcon_r: [-14, 11, -27.9],
    titan_x: [-14, 13, -29.3],
    phantom_xr: [-15, 12, -28.8],
    inferno_gt: [-15, 13, -28.8],
    glacier_r: [-14, 12, -27.6],
    venom_s: [-14, 12, -27.6],
  };

  static atlasGroups = {
    grassDust: ['#9c8767', '#a89972'],
    sandDust: ['#c8aa75', '#dfc08c'],
    turf: ['#799255', '#4c6d36', '#a38a5a', '#60783f'],
    smoke: ['#d4d9dc', '#e7e9e6'],
    water: ['#aecde0', '#cce6f3', '#ddf5ff'],
    impact: ['#ffdc82', '#ff9e42', '#fff3b4'],
    boost: ['#57d7ff', '#b1f2ff', '#5b9dff'],
    Forest: ['#a89554', '#b47a45', '#91a665', '#73965e'],
    Desert: ['#e3c48e', '#bf9c67', '#d2ae72'],
    Lake: ['#edf9fa', '#a6d7e6'],
  };

  static makeTextures(scene) {
    const groups = Object.entries(this.atlasGroups);
    const size = 32;
    const texture = scene.textures.createCanvas('race-fx', size * 4, size * groups.length);
    const ctx = texture.getContext();
    for (const [row, [name, colors]] of groups.entries()) {
      for (const [column, color] of colors.entries()) {
        const x = column * size, y = row * size;
        texture.add(name + column, 0, x, y, size, size);
        ctx.save();
        ctx.translate(x + 16, y + 16);
        ctx.fillStyle = color;
        if (name.endsWith('Dust') || name === 'smoke' || name === 'Lake' || name === 'water') {
          const puff = ctx.createRadialGradient(-2, -1, 1, 0, 0, 14);
          puff.addColorStop(0, color);
          puff.addColorStop(.52, color + 'b0');
          puff.addColorStop(1, color + '00');
          ctx.fillStyle = puff;
          ctx.fillRect(-15, -15, 30, 30);
        } else if (name === 'boost') {
          const streak = ctx.createLinearGradient(-15, 0, 12, 0);
          streak.addColorStop(0, color + '00');
          streak.addColorStop(.75, color);
          streak.addColorStop(1, color + '00');
          ctx.fillStyle = streak;
          ctx.beginPath();
          ctx.ellipse(0, 0, 14, 2, 0, 0, Math.PI * 2);
          ctx.fill();
        } else if (name === 'impact') {
          ctx.beginPath();
          ctx.moveTo(-12, 0);
          ctx.lineTo(6, -2);
          ctx.lineTo(12, 0);
          ctx.lineTo(6, 2);
          ctx.fill();
          ctx.fillStyle = '#fff7d8';
          ctx.fillRect(3, -1, 5, 2);
        } else {
          ctx.beginPath();
          ctx.moveTo(-10, 0);
          ctx.lineTo(-1, -4);
          ctx.lineTo(9, -1);
          ctx.lineTo(4, 4);
          ctx.fill();
        }
        ctx.restore();
      }
    }
    texture.refresh();
  }

  constructor(scene, theme, surfaces, roadHalf, quality, rain = 0) {
    this.scene = scene;
    this.roadHalf = roadHalf;
    this.grass = theme.surface === surfaces.grass;
    this.dusty = this.grass || theme.surface === surfaces.sand;
    this.rain = rain;
    this.camera = scene.cameras.main;
    this.clock = 0;
    this.nextAmbient = 0;
    this.nextDraw = 0;
    this.markStart = 0;
    this.markCount = 0;
    this.drewMarks = false;
    this.wheels = new WeakMap();
    this.acceleration = new WeakMap();
    this.pads = new Map();
    this.motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    this.segments = Array.from({ length: RaceEffects.profiles.high.markLimit }, () => ({}));
    this.marks = scene.add.graphics().setDepth(2);
    this.padGraphics = scene.add.graphics().setDepth(1.7);
    this.airflow = scene.add.graphics().setDepth(2.85);
    const cameraBoundary = { type: 'onLeave', source: { contains: (x, y) => this.visible(x, y, 135) } };
    const emitter = (group, depth, lifespan, scale, alpha, blendMode = 'NORMAL', rotate = 0) => {
      const frames = RaceEffects.atlasGroups[group].map((_, i) => group + i);
      const pool = scene.add.particles(0, 0, 'race-fx', {
        frame: frames, emitting: false, radial: group !== 'boost',
        speed: 0, lifespan, scale, alpha, blendMode, rotate, deathZone: cameraBoundary,
      }).setDepth(depth).onParticleDeath(particle => {
        if (particle.wheelOwner) particle.wheelOwner.live--;
        particle.wheelOwner = null;
      });
      this.variants.set(pool, frames);
      return pool;
    };
    this.variants = new Map();
    this.emitters = {
      dust: emitter(this.grass ? 'grassDust' : 'sandDust', 2.2, { min: 360, max: 640 },
        { start: .32, end: .94 }, { start: .38, end: 0 }),
      turf: emitter('turf', 2.3, { min: 180, max: 330 },
        { start: .23, end: .10 }, { start: .80, end: 0 }, 'NORMAL', { start: -55, end: 75 }),
      smoke: emitter('smoke', 2.4, { min: 280, max: 470 },
        { start: .28, end: .82 }, { start: .31, end: 0 }),
      impact: emitter('impact', 3.15, { min: 105, max: 240 },
        { start: .48, end: .12 }, { start: .95, end: 0 }, 'ADD'),
      ambient: emitter(theme.name, 2.05, theme.ambience.lifespan * .55,
        theme.ambience.scale, { start: .37, end: 0 }, 'NORMAL', theme.ambience.rotate ?? 0),
      boost: emitter('boost', 2.87, 190,
        { start: .68, end: .26 }, { start: .68, end: 0 }, 'ADD',
        { onEmit: () => 0, onUpdate: particle => particle.angle }),
    };
    if (rain) {
      this.emitters.water = emitter('water', 2.4, { min: 210, max: 290 + 160 * rain },
        { start: .23, end: .52 + .45 * rain }, { start: .22 + .20 * rain, end: 0 });
    }
    this.pools = Object.values(this.emitters);
    this.wind = theme.ambience;
    this.setQuality(quality);
  }

  setQuality(quality, graphics) {
    this.quality = quality === 'ultra' || Object.hasOwn(RaceEffects.profiles, quality) ? quality : 'medium';
    const tier = this.quality === 'ultra' ? 'high' : this.quality;
    this.highDetail = tier === 'high';
    this.profile = RaceEffects.profiles[tier];
    this.accelerationProfile = RaceEffects.accelerationProfiles[tier === 'performance' ? 'low' : tier];
    this.totalCap = graphics?.particles ?? { performance: 40, low: 100, medium: 200, high: 350, ultra: 500 }[this.quality];
    this.reflections = graphics?.reflections ?? (tier === 'medium' || tier === 'high');
    const variety = this.quality === 'low' ? 1 : this.quality === 'medium' ? 3 : 4;
    for (const [kind, emitter] of Object.entries(this.emitters)) {
      emitter.maxAliveParticles = kind === 'boost' ? this.accelerationProfile.cap : this.profile.caps[kind];
      emitter.setEmitterFrame(this.variants.get(emitter).slice(0, variety), kind !== 'boost');
    }
    this.nextDraw = 0;
  }

  state(car) {
    let state = this.wheels.get(car);
    if (!state) {
      state = {
        live: 0, brakeFor: 0, markAt: 0, dustAt: 0, smokeAt: 0, impactAt: 0, waterAt: 0,
        previous: [{ active: false, x: 0, y: 0 }, { active: false, x: 0, y: 0 }],
      };
      this.wheels.set(car, state);
    }
    return state;
  }

  visible(x, y, margin = RaceEffects.tuning.visibilityMargin) {
    const view = this.camera.worldView;
    return x >= view.left - margin && x <= view.right + margin
      && y >= view.top - margin && y <= view.bottom + margin;
  }

  emit(kind, x, y, vx, vy, owner = null) {
    const emitter = this.emitters[kind];
    if (owner && owner.live >= this.profile.wheelLimit) return;
    const critical = kind === 'boost' || kind === 'impact';
    if (this.particleCount() >= this.totalCap * (critical ? 1 : .82)) return;
    const particle = emitter.emitParticleAt(x, y, 1);
    if (!particle) return;
    particle.velocityX = vx;
    particle.velocityY = vy;
    if (kind === 'impact' || kind === 'boost') {
      particle.rotation = Math.atan2(vy, vx);
      particle.angle = particle.rotation * 180 / Math.PI;
    }
    particle.wheelOwner = owner;
    if (owner) owner.live++;
    return particle;
  }

  particleCount() {
    let count = 0;
    for (const pool of this.pools) count += pool.getAliveParticleCount?.() ?? 0;
    return count;
  }

  setBoostPads(pads, halfWidth) {
    for (const pad of pads) {
      const { x, y, tx, ty } = pad.p;
      const base = this.scene.add.graphics({ x, y }).setRotation(Math.atan2(ty, tx)).setDepth(1.65);
      base.fillStyle(0x101f2b, .32).fillRect(-pad.len / 2, -halfWidth, pad.len, halfWidth * 2);
      this.pads.set(pad, { base, pulseUntil: 0 });
    }
    this.padHalfWidth = halfWidth;
  }

  accelerationState(car) {
    let state = this.acceleration.get(car);
    if (!state) {
      state = { nextEmission: 0, draftUntil: 0 };
      this.acceleration.set(car, state);
    }
    return state;
  }

  activatePad(car, pad) {
    const visual = this.pads.get(pad);
    if (visual) visual.pulseUntil = this.clock + .36;
    this.accelerationState(car).nextEmission = this.clock + this.accelerationProfile.interval;
    if (this.visible(car.x, car.y)) this.emitBoost(car, this.accelerationProfile.burst, true);
  }

  completeDraft(car) {
    const state = this.accelerationState(car);
    if (this.clock < state.draftUntil) return false;
    state.draftUntil = this.clock + RaceEffects.draftPulseTime;
    return true;
  }

  draftHighlight(car) {
    const until = this.acceleration.get(car)?.draftUntil ?? 0;
    return car.finishedTime === null ? Math.max(0, (until - this.clock) / RaceEffects.draftPulseTime) : 0;
  }

  emitBoost(car, count, burst) {
    if (this.motion.matches) count = burst ? 1 : 0;
    const fx = Math.cos(car.heading), fy = Math.sin(car.heading);
    const [, spread, rear] = RaceEffects.rearAxles[car.vehicle.id];
    const actualSpeed = car.speed;
    const speed = Math.min(1, actualSpeed / car.profile.maxSpeed);
    const ux = !burst && actualSpeed > 1 ? car.vx / actualSpeed : fx;
    const uy = !burst && actualSpeed > 1 ? car.vy / actualSpeed : fy;
    const wet = this.rain && this.quality !== 'low' && this.quality !== 'performance';
    for (let i = 0; i < count; i++) {
      if (this.emitters.boost.atLimit()) break;
      const parity = burst ? i : Math.floor(this.clock / this.accelerationProfile.interval) + i;
      const stagger = .5 + .5 * Math.sin(this.clock * 37 + i * 2.4);
      const side = (parity % 2 ? 1 : -1) * (spread * .62 + stagger * 4);
      const scatter = Math.sign(side) * (wet && burst ? 40 : 12) * stagger;
      const drift = 52 + speed * 92 + stagger * 32;
      const particle = this.emit('boost', car.x + fx * rear - fy * side, car.y + fy * rear + fx * side,
        -ux * drift - fy * scatter, -uy * drift + fx * scatter);
      if (particle && wet && burst && i % 3 === 2) {
        particle.frame = this.scene.textures.getFrame('race-fx', 'water2');
      }
    }
  }

  renderAcceleration(cars, climate, boostDuration) {
    const night = climate?.night ? 1 : 0;
    const fog = climate?.weather?.fog ?? 0;
    const reduced = this.motion.matches;
    const light = (1 + night * .28) * (1 - fog * .48);
    const phase = reduced ? 0 : this.clock;
    this.renderPads(phase, light, fog);
    const g = this.airflow;
    g.clear();
    for (const car of cars) {
      if (car.finishedTime !== null || !this.visible(car.x, car.y)) continue;
      const { level, source, charging, contact } = car.slipstream;
      if (car.boostTimer <= 0 && level <= 0) continue;
      const [, spread, rear] = RaceEffects.rearAxles[car.vehicle.id];
      const fx = Math.cos(car.heading), fy = Math.sin(car.heading);
      const actualSpeed = car.speed;
      const speed = Math.min(1, actualSpeed / car.profile.maxSpeed);
      const ux = actualSpeed > 1 ? car.vx / actualSpeed : fx;
      const uy = actualSpeed > 1 ? car.vy / actualSpeed : fy;
      const boost = Math.min(1, car.boostTimer / (boostDuration * .38)) * (.46 + .54 * speed);
      const draft = level * (contact ? .67 : 1);
      const full = this.draftHighlight(car);
      if (boost > 0) {
        const state = this.accelerationState(car);
        if (!reduced && boost > .2 && this.clock >= state.nextEmission) {
          state.nextEmission = this.clock + this.accelerationProfile.interval;
          this.emitBoost(car, this.highDetail && boost > .55 ? 2 : 1, false);
        }
        const x = car.x + fx * rear, y = car.y + fy * rear;
        const glow = light * boost * (.1 + .055 * draft);
        g.fillStyle(0x388dff, glow * .5).fillCircle(x, y, spread + (fog > .2 ? 9 : 5));
        g.fillStyle(0x62dcff, glow).fillCircle(x, y, spread * .75);
      }
      const residual = charging ? 0 : draft;
      if (boost > 0 || residual > 0) {
        const length = 16 + 31 * Math.max(boost, residual);
        const intensity = Math.max(boost, residual) + .12 * Math.min(boost, draft);
        for (let side = -1; side <= 1; side += 2) {
          const offset = side * (spread + 1);
          const x = car.x + fx * rear - fy * offset, y = car.y + fy * rear + fx * offset;
          this.drawAirLine(x, y, -ux, -uy, length, side * 3, intensity * light * .38);
        }
      }
      if (charging && source && draft > 0) {
        const dx = source.x - car.x, dy = source.y - car.y;
        const front = -rear + 2;
        const [, leaderWidth, leaderRear] = RaceEffects.rearAxles[source.vehicle.id];
        const leaderX = Math.cos(source.heading), leaderY = Math.sin(source.heading);
        const leaderExtent = -leaderRear * Math.abs(leaderX * ux + leaderY * uy)
          + leaderWidth * Math.abs(leaderY * ux - leaderX * uy);
        const distance = dx * ux + dy * uy;
        const gap = distance - front - leaderExtent;
        if (gap < 3) continue;
        const lanes = reduced ? 2 : this.accelerationProfile.lanes;
        const length = Math.min(38, gap * .34);
        for (let i = 0; i < lanes; i++) {
          const side = (i / (lanes - 1) - .5) * 2;
          const offset = side * (spread + 2);
          const travel = reduced ? .42 : 1 - (phase * .95 + i / lanes) % 1;
          const along = front + length + travel * (gap - length);
          const lateral = offset + (dy * ux - dx * uy) * (along / distance);
          const x = car.x + ux * along - uy * lateral, y = car.y + uy * along + ux * lateral;
          this.drawAirLine(x, y, -ux, -uy, length, side * 3,
            light * draft * (.28 + full * .14) * Math.sin(Math.PI * (.15 + .7 * travel)));
        }
      }
    }
  }

  drawAirLine(x, y, fx, fy, length, curve, strength) {
    const steps = this.quality === 'low' || this.quality === 'performance' ? 3 : 5;
    let px = x, py = y;
    for (let i = 1; i <= steps; i++) {
      const t = i / steps;
      const nx = x + fx * length * t - fy * curve * t * t;
      const ny = y + fy * length * t + fx * curve * t * t;
      const fade = Math.sin(Math.PI * (i - .5) / steps);
      this.airflow.lineStyle(this.highDetail ? 1.65 : 1.25, 0x91e5ff, strength * fade)
        .lineBetween(px, py, nx, ny);
      px = nx;
      py = ny;
    }
  }

  renderPads(phase, light, fog) {
    const g = this.padGraphics;
    g.clear();
    const width = this.padHalfWidth;
    for (const [pad, visual] of this.pads) {
      const { x, y, tx, ty } = pad.p;
      const visible = this.visible(x, y, width + 45);
      visual.base.setVisible(visible);
      if (!visible) continue;
      const half = pad.len / 2;
      const pulse = Math.max(0, (visual.pulseUntil - this.clock) / .36);
      g.save().translateCanvas(x, y).rotateCanvas(Math.atan2(ty, tx));
      g.lineStyle(1.4, 0x54d9ff, (.42 + .09 * Math.cos(phase * 3) + .22 * pulse) * light)
        .strokeRect(-half, -width, pad.len, width * 2);
      if ((this.quality !== 'low' && this.quality !== 'performance') || (this.reflections && this.rain)) {
        g.lineStyle(5 + fog * 9, 0x40beff, (.09 + .09 * pulse) * light)
          .strokeRect(-half + 2, -width + 2, pad.len - 4, width * 2 - 4);
        g.lineStyle(8, 0x4fbcff, (.045 + .055 * pulse) * light)
          .lineBetween(-half + 3, -width * .7, -half + 3, width * .7)
          .lineBetween(half - 3, -width * .7, half - 3, width * .7);
        if (this.rain && this.reflections) {
          const count = this.highDetail ? 6 : 3;
          for (let i = 1; i <= count; i++) {
            const offset = i * 4;
            const ripple = 3 * Math.sin(i * 2 + phase * 2);
            g.lineStyle(2 + i * .6, 0x43aaff, this.rain * light * (.08 + pulse * .045) / i)
              .lineBetween(-half - offset, -width * .8 + ripple, -half - offset - ripple, width * .8 - ripple);
          }
        }
      }
      for (let i = -1; i <= 1; i++) {
        const along = i * pad.len * .29;
        const sequence = .5 + .5 * Math.cos(phase * 4 - i * 1.65);
        for (let lane = -1; lane <= 1; lane++) {
          const side = lane * width * .57;
          g.lineStyle(2.1, 0x8deaff, Math.min(.96, (.25 + .31 * sequence + .29 * pulse) * light))
            .beginPath().moveTo(along - 6, side - 11).lineTo(along + 6, side)
            .lineTo(along - 6, side + 11).strokePath();
        }
      }
      g.restore();
    }
  }

  recordBraking(car, brake, previousForward, dt) {
    const state = this.state(car);
    const t = RaceEffects.tuning;
    const brakingHard = brake && previousForward >= t.skidSpeed
      && previousForward - car._lastVF >= t.deceleration * dt;
    state.brakeFor = brakingHard ? state.brakeFor + dt : 0;
  }

  wheelEffects(car, hint) {
    const state = this.state(car), t = RaceEffects.tuning;
    const now = this.scene.elapsed, speed = car.speed;
    const visible = this.visible(car.x, car.y);
    const braking = visible && state.brakeFor >= t.brakeTime && speed >= t.skidSpeed;
    if (!braking) {
      for (const previous of state.previous) previous.active = false;
    }
    if (!visible) return;
    const dust = !this.rain && this.dusty && speed >= t.dustSpeed && now >= state.dustAt
      && (car.offTrack || car.surfaceMix > .12);
    const skid = braking && now >= state.markAt;
    const smoke = !this.rain && skid && speed >= t.smokeSpeed && now >= state.smokeAt;
    const water = this.rain > 0 && speed >= t.waterSpeed && now >= state.waterAt && car.surfaceMix < .55;
    if (!dust && !skid && !water) return;

    const [rear, spread] = RaceEffects.rearAxles[car.vehicle.id];
    const fx = Math.cos(car.heading), fy = Math.sin(car.heading);
    const intensity = Math.min(1, speed / t.fullDustSpeed);
    const rearX = car.x + fx * rear, rearY = car.y + fy * rear;
    if (dust) state.dustAt = now + this.profile.dustInterval / (.45 + intensity * .55);
    if (skid) state.markAt = now + t.wheelInterval;
    if (smoke) state.smokeAt = now + t.smokeInterval;
    if (water) state.waterAt = now + this.profile.dustInterval / ((.65 + .65 * this.rain) * (.65 + intensity * .35));
    for (let i = 0; i < 2; i++) {
      const side = i === 0 ? -spread : spread;
      const x = rearX - fy * side, y = rearY + fx * side;
      const previous = state.previous[i];
      const onRoad = this.scene._nearestRoadSegment(x, y, hint).distance <= this.roadHalf - 1.5;
      const sideSpeed = (Math.random() - .5) * (16 + intensity * 23);
      const vx = -car.vx * .13 - fy * sideSpeed;
      const vy = -car.vy * .13 + fx * sideSpeed;
      if (!onRoad) {
        previous.active = false;
        if (dust) {
          this.emit('dust', x, y, vx, vy, state);
          if (this.grass && (this.quality !== 'low' || i === 0)) {
            this.emit('turf', x, y, vx * 1.45, vy * 1.45, state);
          }
        }
      } else {
        if (water && (this.quality !== 'low' || i === 0)) {
          const splash = Math.sign(side) * (25 + speed * .08);
          this.emit('water', x, y, vx * .65 - fy * splash, vy * .65 + fx * splash, state);
        }
        if (!skid) continue;
        if (previous.active) this.addMark(previous.x, previous.y, x, y, hint);
        previous.active = true;
        previous.x = x;
        previous.y = y;
        if (smoke && (this.quality !== 'low' || i === 0)) this.emit('smoke', x, y, vx, vy, state);
      }
    }
  }

  addMark(ax, ay, bx, by, hint) {
    const length = Math.hypot(bx - ax, by - ay);
    // Reject jumps and chords that cut through the edge on sharp turns.
    const middle = length > 1 && length < 47
      && this.scene._nearestRoadSegment((ax + bx) / 2, (ay + by) / 2, hint);
    if (!middle || middle.distance > this.roadHalf - 1.5) return;
    if (this.markCount >= this.profile.markLimit) this.trimMarks(this.profile.markLimit - 1);
    const mark = this.segments[(this.markStart + this.markCount) % this.segments.length];
    mark.ax = ax; mark.ay = ay; mark.bx = bx; mark.by = by; mark.born = this.clock;
    this.markCount++;
  }

  trimMarks(limit) {
    const drop = Math.max(0, this.markCount - limit);
    this.markCount -= drop;
    this.markStart = (this.markStart + drop) % this.segments.length;
  }

  impact(a, aShape, b, bShape, nx, ny, speed) {
    const owner = this.state(a), other = bShape.fixed ? null : this.state(b);
    const now = this.scene.elapsed;
    if (now < owner.impactAt || (other && now < other.impactAt)) return;
    const radius = (shape, x, y) => shape.circle ? shape.radius
      : shape.halfLength * Math.abs(x * shape.ax + y * shape.ay)
        + shape.halfWidth * Math.abs(y * shape.ax - x * shape.ay);
    const tx = -ny, ty = nx;
    const u = a.x * tx + a.y * ty, v = b.x * tx + b.y * ty;
    const ra = radius(aShape, tx, ty), rb = radius(bShape, tx, ty);
    const tangent = (Math.max(u - ra, v - rb) + Math.min(u + ra, v + rb)) / 2;
    const normal = (a.x * nx + a.y * ny + radius(aShape, nx, ny)
      + b.x * nx + b.y * ny - radius(bShape, nx, ny)) / 2;
    const x = normal * nx + tangent * tx, y = normal * ny + tangent * ty;
    if (!this.visible(x, y, 32)) return;
    owner.impactAt = now + RaceEffects.tuning.impactInterval;
    if (other) other.impactAt = owner.impactAt;
    const strength = Math.min(1, speed / RaceEffects.tuning.fullImpactSpeed);
    const count = Math.max(2, Math.round(this.profile.sparkCount * strength));
    for (let i = 0; i < count; i++) {
      const along = (i % 2 ? 1 : -1) * (70 + Math.random() * 140) * (.6 + strength * .4);
      const scatter = (Math.random() - .5) * 110;
      this.emit('impact', x, y, tx * along + nx * scatter, ty * along + ny * scatter, owner);
    }
  }

  update(dt) {
    this.clock += dt;
    if (this.clock >= this.nextAmbient) {
      this.nextAmbient = this.clock + this.profile.ambientInterval;
      const view = this.camera.worldView;
      if (view.width > 0 && view.height > 0) {
        const x = view.left + view.width * Math.random();
        const y = view.top + view.height * Math.random();
        const wind = range => range.min + Math.random() * (range.max - range.min);
        this.emit('ambient', x, y, wind(this.wind.speedX), wind(this.wind.speedY));
      }
    }
    if (this.clock < this.nextDraw) return;
    this.nextDraw = this.clock + RaceEffects.tuning.markRefresh;
    this.trimMarks(this.profile.markLimit);
    const life = this.profile.markLife;
    while (this.markCount && this.clock - this.segments[this.markStart].born >= life) {
      this.trimMarks(this.markCount - 1);
    }
    if (!this.markCount && !this.drewMarks) return;
    this.marks.clear();
    this.drewMarks = this.markCount > 0;
    for (let i = 0; i < this.markCount; i++) {
      const { ax, ay, bx, by, born } = this.segments[(this.markStart + i) % this.segments.length];
      if (!this.visible(bx, by)) continue;
      const fade = Math.min(1, (1 - (this.clock - born) / life) * 1.6);
      this.marks.lineStyle(this.profile.markWidth, 0x181b20, .5 * fade);
      this.marks.lineBetween(ax, ay, bx, by);
      if (this.highDetail) {
        this.marks.lineStyle(1, 0x101317, .25 * fade);
        this.marks.lineBetween(ax, ay, bx, by);
      }
    }
  }
}
