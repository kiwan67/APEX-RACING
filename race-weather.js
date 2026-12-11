/* Race conditions are resolved once before launch. Rendering uses the race camera. */
class RaceWeather {
  static weather = {
    sunny: { label: 'Ensolarado', icon: '☀', description: 'Pista seca e luz direta.',
      grip: 1, brake: 1, acceleration: 1, rain: 0, fog: 0, shadow: 1, tint: 0xffffff },
    cloudy: { label: 'Nublado', icon: '☁', description: 'Luz fria e sombras difusas.',
      grip: 1, brake: 1, acceleration: 1, rain: 0, fog: 0, shadow: .66, tint: 0xdbe4f3 },
    'light-rain': { label: 'Chuva leve', icon: '☂', description: 'Pista úmida e frenagem um pouco mais longa.',
      grip: .90, brake: .95, acceleration: 1, rain: .48, fog: .09, shadow: .67, tint: 0xd9e7f4 },
    'heavy-rain': { label: 'Chuva intensa', icon: '☔', description: 'Pista molhada, menor visibilidade e frenagem mais longa.',
      grip: .80, brake: .85, acceleration: .95, rain: 1, fog: .25, shadow: .58, tint: 0xc8daed },
    fog: { label: 'Neblina', icon: '≋', description: 'Visibilidade reduzida à distância. Aderência normal.',
      grip: 1, brake: 1, acceleration: 1, rain: 0, fog: .50, shadow: .62, tint: 0xdce9ef },
  };

  static periods = {
    day: { label: 'Dia', icon: '☀', tint: 0xffffff, stretch: 1, preview: '#355368' },
    sunset: { label: 'Pôr do sol', icon: '◒', tint: 0xffdbab, stretch: 1.85, preview: '#794b39' },
    night: { label: 'Noite', icon: '☾', tint: 0x8a9fc1, stretch: 1, preview: '#1d2a53' },
  };

  static presets = { performance: 16, low: 42, medium: 78, high: 130, ultra: 168 };

  static preference(value, choices, fallback) {
    return typeof value === 'string' && (value === 'random' || Object.hasOwn(choices, value)) ? value : fallback;
  }

  static resolve(config, random = Math.random) {
    const pick = (value, prev, choices, fallback) => {
      const preference = this.preference(value, choices, fallback);
      if (preference !== 'random') return preference;
      if (typeof prev === 'string' && Object.hasOwn(choices, prev)) return prev;
      const keys = Object.keys(choices);
      return keys[Math.floor(random() * keys.length)];
    };
    return Object.freeze({
      weather: pick(config?.weatherPreset, config?.conditions?.weather, this.weather, 'sunny'),
      period: pick(config?.dayPeriod, config?.conditions?.period, this.periods, 'day'),
    });
  }

  static multiplyTint(a, b) {
    const channel = shift => Math.round(((a >> shift) & 255) * ((b >> shift) & 255) / 255);
    return (channel(16) << 16) | (channel(8) << 8) | channel(0);
  }

  static color(tint) { return '#' + tint.toString(16).padStart(6, '0'); }

  static paintPreview(ctx, width, height, conditions) {
    const weather = this.weather[conditions.weather], period = this.periods[conditions.period];
    if (conditions.weather === 'sunny' && conditions.period === 'day') return;
    const gradient = ctx.createLinearGradient(0, 0, width, height);
    gradient.addColorStop(0, period.preview + '70');
    gradient.addColorStop(1, this.color(weather.tint) + (conditions.period === 'night' ? '16' : '2e'));
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, width, height);
  }

  static makeTextures(scene) {
    const glow = scene.textures.createCanvas('weather-glow', 96, 96);
    const ctx = glow.getContext();
    const radial = ctx.createRadialGradient(48, 48, 0, 48, 48, 48);
    radial.addColorStop(0, '#ffffffff');
    radial.addColorStop(.33, '#ffffff96');
    radial.addColorStop(1, '#ffffff00');
    ctx.fillStyle = radial;
    ctx.fillRect(0, 0, 96, 96);
    glow.refresh();

    const beam = scene.textures.createCanvas('weather-beam', 192, 144);
    const lamp = beam.getContext();
    const pixels = lamp.createImageData(192, 144);
    for (let x = 0; x < 192; x++) {
      const spread = 8 + x * .19;
      const falloff = (1 - x / 192) ** 1.5 * .82;
      for (let y = 0; y < 144; y++) {
        const distance = Math.min(Math.abs(y - 61), Math.abs(y - 83)) / spread;
        if (distance >= 1) continue;
        const edge = Math.max(0, (distance - .36) / .64);
        const offset = (y * 192 + x) * 4;
        pixels.data[offset] = 202;
        pixels.data[offset + 1] = 227;
        pixels.data[offset + 2] = 255;
        pixels.data[offset + 3] = 255 * falloff * (1 - edge * edge * (3 - 2 * edge));
      }
    }
    lamp.putImageData(pixels, 0, 0);
    beam.refresh();
  }

  constructor(scene, canvas, conditions, quality) {
    this.scene = scene;
    this.canvas = canvas;
    this.weather = RaceWeather.weather[conditions.weather];
    this.period = RaceWeather.periods[conditions.period];
    this.night = conditions.period === 'night';
    this.sunset = conditions.period === 'sunset';
    this.tint = RaceWeather.multiplyTint(this.weather.tint, this.period.tint);
    this.context = this.weather.rain || this.weather.fog ? canvas.getContext('2d') : null;
    this.reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
    this.clock = 0;
    // Fixed pool of evenly distributed drops. Positions are derived from the visual clock.
    this.drops = this.weather.rain ? Array.from({ length: RaceWeather.presets.ultra }, (_, i) => ({
      x: (i * .61803398875) % 1, y: (i * .75487766625) % 1, speed: .78 + (i * .41421356 % 1) * .48,
    })) : [];
    this.setQuality(quality);
    canvas.hidden = !this.context;
    scene.events.once('shutdown', () => { canvas.hidden = true; });
  }

  setQuality(quality, graphics) {
    this.quality = quality;
    this.width = 0;
    this.gradient = null;
    this.shadows = graphics?.shadows ?? quality !== 'performance';
    this.nextPaint = 0;
    this.dropCount = Math.round((RaceWeather.presets[quality] ?? RaceWeather.presets.medium) * this.weather.rain);
  }

  tintScenery(objects) {
    if (this.tint === 0xffffff) return;
    for (const object of objects) {
      if (object.setTint) object.setTint(RaceWeather.multiplyTint(object.tintTopLeft ?? 0xffffff, this.tint));
    }
  }

  addTrackLights(start, boosts) {
    if (!this.night) return;
    const light = (x, y, width, height, tint, alpha) => {
      const image = this.scene.add.image(x, y, 'weather-glow')
        .setDisplaySize(width, height).setTint(tint).setAlpha(alpha).setBlendMode('ADD').setDepth(1.4);
      this.scene.obstacleIndex?.addVisual(image);
      return image;
    };
    light(start.x - start.tx * 62, start.y - start.ty * 62, 340, 295, 0xcadfff, .32);
    for (const { p } of boosts) {
      light(p.x, p.y, 196, 136, 0x22caff, .30).setRotation(Math.atan2(p.ty, p.tx));
    }
  }

  setupCar(car) {
    if (this.night) {
      car.headlight.setTexture('weather-beam').setOrigin(0, .5).setBlendMode('ADD').setAlpha(.75);
    }
    if (this.sunset) {
      car.weatherShadow = this.scene.add.image(car.x + 21, car.y + 12, 'weather-glow')
        .setDisplaySize(106, 44).setTint(0x160d12).setAlpha(.48).setRotation(.48).setDepth(2.75);
      car.weatherSheen = this.scene.add.image(car.x, car.y, 'weather-glow')
        .setDisplaySize(44, 23).setTint(0xffbd75).setAlpha(.23).setBlendMode('ADD').setDepth(3.01);
    }
  }

  updateCar(car, braking, damageShade) {
    if (car.weatherDamageShade !== damageShade) {
      car.weatherDamageShade = damageShade;
      const tint = RaceWeather.multiplyTint(this.tint, damageShade);
      if (tint !== 0xffffff) car.sprite.setTint(tint);
    }
    if (car.weatherSheen) {
      car.weatherSheen.setVisible(this.quality !== 'performance');
      car.weatherShadow.setVisible(this.shadows);
      car.weatherSheen.setPosition(car.x, car.y).setRotation(car.heading);
      car.weatherShadow.setPosition(car.x + 21, car.y + 12);
    }
    const speed = car.speed;
    if (this.night || braking || speed < 80) {
      const fx = Math.cos(car.heading), fy = Math.sin(car.heading);
      car.brake.setPosition(car.x - fx * 26, car.y - fy * 26);
      car.headlight.setPosition(car.x + fx * (this.night ? 24 : 30), car.y + fy * (this.night ? 24 : 30));
    }
    car.brake.setVisible(this.night || braking).setAlpha(braking ? 1 : .43);
    car.headlight.setVisible(this.night || speed < 80);
    if (this.night) car.headlight.setRotation(car.heading);
    else if (speed < 80) car.headlight.setAlpha(.6 - speed / 80 * .5);
  }

  render(dt) {
    const ctx = this.context;
    if (!ctx || this.canvas.hidden) return;
    const camera = this.scene.cameras.main;
    const { width, height } = camera;
    if (width < 1 || height < 1) return;
    const elapsed = Math.min(dt, .1);
    this.clock += elapsed;
    this.nextPaint -= elapsed;
    if (this.quality === 'performance' && this.nextPaint > 0 && width === this.width && height === this.height) return;
    this.nextPaint = .043;
    if (width !== this.width || height !== this.height) {
      this.width = width;
      this.height = height;
      const ceiling = { performance: .65, low: .72, medium: .82, high: .93, ultra: 1 }[this.quality] ?? 1;
      const scale = Math.min(ceiling, Math.sqrt(1050000 / (width * height)));
      this.canvas.width = Math.max(1, Math.floor(width * scale));
      this.canvas.height = Math.max(1, Math.floor(height * scale));
      ctx.setTransform(this.canvas.width / width, 0, 0, this.canvas.height / height, 0, 0);
      if (this.weather.fog) {
        const reach = Math.min(width, height);
        this.gradient = ctx.createRadialGradient(0, 0, reach * .26, 0, 0, reach * .77);
        const color = this.night ? '#8b9fba' : '#c7d5dd';
        this.gradient.addColorStop(0, color + '00');
        this.gradient.addColorStop(.50, color + (this.quality === 'performance' ? '38' : '50'));
        this.gradient.addColorStop(1, color);
      }
    }
    ctx.clearRect(0, 0, width, height);
    if (this.gradient) {
      const { player } = this.scene;
      const x = width / 2 + (player.x - camera.midPoint.x) * camera.zoom;
      const y = height / 2 + (player.y - camera.midPoint.y) * camera.zoom;
      ctx.save();
      ctx.translate(x, y);
      ctx.globalAlpha = this.weather.fog;
      ctx.fillStyle = this.gradient;
      ctx.fillRect(-x, -y, width, height);
      ctx.restore();
    }
    if (!this.dropCount || this.reducedMotion.matches) return;
    const wind = 175, fall = 720 + 270 * this.weather.rain;
    ctx.strokeStyle = this.night ? '#c4deff' : '#e5f3ff';
    ctx.lineWidth = this.weather.rain > .8 ? 1.2 : .9;
    ctx.globalAlpha = .21 + .10 * this.weather.rain;
    ctx.beginPath();
    for (let i = 0; i < this.dropCount; i++) {
      const drop = this.drops[i];
      const x = (drop.x + this.clock * wind / width) % 1 * width;
      const y = (drop.y + this.clock * fall * drop.speed / height) % 1 * height;
      const length = (14 + 16 * this.weather.rain) * drop.speed;
      ctx.moveTo(x, y);
      ctx.lineTo(x + length * .21, y + length);
    }
    ctx.stroke();
    ctx.globalAlpha = 1;
  }
}
