/* Presentation for the existing, unrotated Phaser race camera. */
class RaceCamera {
  static defaults = { dynamicZoom: true, lookAhead: true, shake: 'normal', speedLines: true, peripheral: true };

  static tuning = {
    baseZoom: 1, minZoom: .80, maxZoom: 1.15, gridZoom: 1,
    zoomCurve: [[0, 1.15], [.22, 1.10], [.52, 1], [.80, .90], [1, .80]],
    zoomOut: .40, zoomIn: .70, zoomDeadband: .003,
    speedTime: .22, directionTime: .25, centerTime: .16, finishCenterTime: .48,
    lookTime: .32, lookFraction: .15, lookStart: .12, headingWeight: .14,
    curveWeight: .28, curvePreview: 210, recoveryDistance: 110,
    shakeMinSpeed: 55, shakeFullSpeed: 290, shakeMin: 2, shakeMax: 7,
    shakeMinTime: .08, shakeMaxTime: .22, contactGap: .16, shakeCooldown: .13,
    shakeReference: 720, shakeFrequency: 14,
    lineStart: .75, lineFull: 1.08, peripheralStart: .92, peripheralFull: 1.12,
    effectRise: .24, effectFall: .48, lineAlpha: .32, edgeWidth: .12,
    overlayMaxPixels: 1920 * 1080,
    maxFrameTime: .10,
  };

  static quality = {
    low: { lines: 8, lineScale: .65, peripheral: 0, shake: .55, look: .85 },
    medium: { lines: 14, lineScale: .85, peripheral: .06, shake: .8, look: 1 },
    high: { lines: 22, lineScale: 1, peripheral: .10, shake: 1, look: 1 },
  };

  static validate(value) {
    const defaults = this.defaults;
    return {
      dynamicZoom: typeof value?.dynamicZoom === 'boolean' ? value.dynamicZoom : defaults.dynamicZoom,
      lookAhead: typeof value?.lookAhead === 'boolean' ? value.lookAhead : defaults.lookAhead,
      shake: ['off', 'soft', 'normal'].includes(value?.shake) ? value.shake : defaults.shake,
      speedLines: typeof value?.speedLines === 'boolean' ? value.speedLines : defaults.speedLines,
      peripheral: typeof value?.peripheral === 'boolean' ? value.peripheral : defaults.peripheral,
    };
  }

  constructor(scene, canvas) {
    this.scene = scene;
    this.camera = scene.cameras.main;
    this.canvas = canvas;
    this.context = canvas.getContext('2d');
    this.motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    this.contacts = new WeakMap();
    this.baseSpeed = scene.player.profile.maxSpeed;
    this.relativeSpeed = this.filteredSpeed = this.lookX = this.lookY = 0;
    this.directionX = this.directionY = this.lines = this.peripheral = this.lineTravel = 0;
    this.shakeAge = this.shakeDuration = this.shakeAmplitude = this.shakePixels = 0;
    this.nextShake = 0;
    this.pendingImpact = 0;
    this.bypassed = false;
    this.x = this.lastX = scene.player.x;
    this.y = this.lastY = scene.player.y;
    this.zoom = this.targetZoom = RaceCamera.tuning.baseZoom * RaceCamera.tuning.gridZoom;
    this.camera.setZoom(this.zoom * (scene.renderScale ?? 1)).centerOn(this.x, this.y);
    this.canvas.hidden = true;
  }

  configure(visual) {
    this.settings = visual.camera;
    this.profile = RaceCamera.quality[visual.effectsQuality]
      ?? RaceCamera.quality[visual.effectsQuality === 'ultra' ? 'high' : 'low'];
  }

  hideOverlay() {
    this.canvas.hidden = true;
  }

  static unit(value) { return Math.min(1, Math.max(0, value)); }

  static ease(value) {
    const t = this.unit(value);
    return t * t * (3 - 2 * t);
  }

  static approach(current, target, seconds, dt) {
    // Reach 95% of the change in the configured time.
    return current + (target - current) * -Math.expm1(-3 * dt / seconds);
  }

  static zoomFor(speed) {
    const t = this.tuning;
    const curve = t.zoomCurve;
    let i = 1;
    while (i < curve.length - 1 && speed > curve[i][0]) i++;
    const [start, near] = curve[i - 1], [end, far] = curve[i];
    const ratio = near + (far - near) * this.unit((speed - start) / (end - start));
    return t.baseZoom * Math.min(t.maxZoom, Math.max(t.minZoom, ratio));
  }

  contact(other, closingSpeed, time) {
    const t = RaceCamera.tuning;
    const previous = this.contacts.get(other) ?? -Infinity;
    this.contacts.set(other, time);
    if (closingSpeed < t.shakeMinSpeed) return;
    if (time - previous >= t.contactGap && time >= this.nextShake) {
      this.pendingImpact = Math.max(this.pendingImpact, closingSpeed);
    }
  }

  update(dt, countdown, finished) {
    const { camera, scene, profile, settings } = this;
    const car = scene.player, t = RaceCamera.tuning;
    const approach = RaceCamera.approach;
    dt = Math.min(dt, t.maxFrameTime);
    const speed = car.speed;
    const enabled = !this.motion.matches && !this.bypassed;
    const racing = enabled && !countdown && !finished;
    this.relativeSpeed = speed / this.baseSpeed;
    this.filteredSpeed = approach(this.filteredSpeed, this.relativeSpeed, t.speedTime, dt);
    const neutralZoom = t.baseZoom * t.gridZoom;
    const dynamicZoom = racing && settings.dynamicZoom;
    const zoom = dynamicZoom ? RaceCamera.zoomFor(this.filteredSpeed) : neutralZoom;
    const endpoint = this.relativeSpeed === 0 || this.relativeSpeed >= 1;
    if (!dynamicZoom || endpoint || Math.abs(this.targetZoom - zoom) >= t.zoomDeadband) this.targetZoom = zoom;
    this.zoom = approach(this.zoom, this.targetZoom, this.targetZoom < this.zoom ? t.zoomOut : t.zoomIn, dt);
    const renderScale = scene.renderScale ?? 1;
    camera.setZoom(this.zoom * renderScale);

    const viewSize = Math.min(camera.width, camera.height) / renderScale;
    const hasDirection = racing && speed > this.baseSpeed * t.lookStart;
    const forwardX = Math.cos(car.heading), forwardY = Math.sin(car.heading);
    let motionX = 0, motionY = 0;
    if (hasDirection) {
      motionX = car.vx / speed;
      motionY = car.vy / speed;
    }
    if (!finished) {
      this.directionX = approach(this.directionX, motionX, t.directionTime, dt);
      this.directionY = approach(this.directionY, motionY, t.directionTime, dt);
    }
    const limit = t.lookFraction * viewSize / this.zoom;
    const distance = racing && settings.lookAhead
      ? limit * profile.look * RaceCamera.ease((this.filteredSpeed - t.lookStart) / (1 - t.lookStart))
      : 0;
    let aimX = this.directionX, aimY = this.directionY;
    if (distance > 0 && hasDirection) {
      const facing = Math.max(0, motionX * forwardX + motionY * forwardY) * t.headingWeight;
      aimX += (forwardX - aimX) * facing;
      aimY += (forwardY - aimY) * facing;
      const current = scene.samples[car._lastIdx];
      if (!car.offTrack && current && motionX * current.tx + motionY * current.ty > .55) {
        const s = (car.s + t.curvePreview * RaceCamera.unit(this.filteredSpeed)) % scene.samples.totalLen;
        const next = scene.samples[scene._sampleIndexAt(s)];
        const x = next.x + next.tx * (s - next.s) - car.x;
        const y = next.y + next.ty * (s - next.s) - car.y;
        const length = Math.hypot(x, y);
        if (length > 0 && x * motionX + y * motionY > 0) {
          aimX += (x / length - aimX) * t.curveWeight;
          aimY += (y / length - aimY) * t.curveWeight;
        }
      }
    }
    const recovered = Math.hypot(car.x - this.lastX, car.y - this.lastY) > t.recoveryDistance + speed * dt;
    this.lastX = car.x;
    this.lastY = car.y;
    this.lookX = recovered ? 0 : approach(this.lookX, aimX * distance, t.lookTime, dt);
    this.lookY = recovered ? 0 : approach(this.lookY, aimY * distance, t.lookTime, dt);
    if (recovered) this.directionX = this.directionY = 0;
    const centerTime = finished ? t.finishCenterTime : t.centerTime;
    this.x = recovered ? car.x : approach(this.x, car.x, centerTime, dt);
    this.y = recovered ? car.y : approach(this.y, car.y, centerTime, dt);

    if (recovered) {
      this.pendingImpact = 0;
      this.shakeAge = this.shakeDuration;
    }
    this.updateShake(dt, racing, viewSize);
    // Keep the framing correction bounded even when tracking lags after a sharp turn.
    const dx = this.x + this.lookX - car.x, dy = this.y + this.lookY - car.y;
    const correction = Math.min(1, (limit || 1) / (Math.hypot(dx, dy) || 1));
    const phase = this.shakeAge * t.shakeFrequency * Math.PI * 2;
    camera.centerOn(
      car.x + dx * correction + this.shakePixels * Math.sin(phase) / this.zoom,
      car.y + dy * correction + this.shakePixels * .65 * Math.cos(phase) / this.zoom,
    );

    const temporaryGain = Math.max(
      RaceCamera.unit((car.boostTimer ?? 0) / .22),
      .55 * (car.slipstream?.level ?? 0),
    );
    const lineTarget = racing && settings.speedLines
      ? Math.min(1, RaceCamera.ease((this.relativeSpeed - t.lineStart) / (t.lineFull - t.lineStart))
        * (1 + .18 * temporaryGain)) : 0;
    const edgeTarget = racing && settings.peripheral && profile.peripheral > 0
      ? RaceCamera.ease((this.relativeSpeed - t.peripheralStart) / (t.peripheralFull - t.peripheralStart)) : 0;
    this.lines = approach(this.lines, lineTarget, lineTarget > this.lines ? t.effectRise : t.effectFall, dt);
    this.peripheral = approach(this.peripheral, edgeTarget, edgeTarget > this.peripheral ? t.effectRise : t.effectFall, dt);
    if (!enabled || speed < 1 || countdown) this.lines = this.peripheral = 0;
    if (this.lines >= .005) this.lineTravel = (this.lineTravel + dt * (1 + this.filteredSpeed)) % 1;
    this.renderOverlay(camera.width, camera.height);
  }

  updateShake(dt, racing, viewSize) {
    const t = RaceCamera.tuning;
    if (racing && this.settings.shake !== 'off' && this.pendingImpact) {
      const force = RaceCamera.unit((this.pendingImpact - t.shakeMinSpeed) / (t.shakeFullSpeed - t.shakeMinSpeed));
      this.shakeAmplitude = t.shakeMin + (t.shakeMax - t.shakeMin) * force;
      this.shakeDuration = t.shakeMinTime + (t.shakeMaxTime - t.shakeMinTime) * force;
      this.shakeAge = 0;
      this.nextShake = this.scene.elapsed + t.shakeCooldown;
    }
    this.pendingImpact = 0;
    this.shakeAge = Math.min(this.shakeDuration, this.shakeAge + dt);
    const decay = this.shakeDuration > 0 ? Math.max(0, 1 - this.shakeAge / this.shakeDuration) : 0;
    const scale = Math.min(1, viewSize / t.shakeReference) * this.profile.shake
      * (this.settings.shake === 'soft' ? .5 : 1);
    this.shakePixels = this.motion.matches || this.bypassed || this.settings.shake === 'off'
      ? 0 : this.shakeAmplitude * decay ** 2 * scale;
  }

  renderOverlay(width, height) {
    const { canvas, context: ctx, profile } = this;
    const t = RaceCamera.tuning;
    if (!ctx || width < 1 || height < 1 || (this.lines < .005 && this.peripheral < .005)) {
      canvas.hidden = true;
      return;
    }
    if (this.overlayWidth !== width || this.overlayHeight !== height) {
      this.overlayWidth = width;
      this.overlayHeight = height;
      const scale = Math.min(1, Math.sqrt(t.overlayMaxPixels / (width * height)));
      canvas.width = Math.max(1, Math.floor(width * scale));
      canvas.height = Math.max(1, Math.floor(height * scale));
      ctx.setTransform(canvas.width / width, 0, 0, canvas.height / height, 0, 0);
      this.edgeGradient = ctx.createLinearGradient(0, 0, width, 0);
      this.edgeGradient.addColorStop(0, '#152436');
      this.edgeGradient.addColorStop(t.edgeWidth, '#15243600');
      this.edgeGradient.addColorStop(1 - t.edgeWidth, '#15243600');
      this.edgeGradient.addColorStop(1, '#152436');
    }
    canvas.hidden = false;
    ctx.clearRect(0, 0, width, height);
    if (this.peripheral >= .005 && profile.peripheral > 0) {
      ctx.globalAlpha = this.peripheral * profile.peripheral;
      ctx.fillStyle = this.edgeGradient;
      ctx.fillRect(0, 0, width, height);
    }
    const directionLength = Math.hypot(this.directionX, this.directionY);
    if (this.lines < .005 || directionLength < .05) return;
    const directionX = this.directionX / directionLength;
    const directionY = this.directionY / directionLength;
    const size = Math.min(width, height);
    const edge = Math.min(size * .10, 75);
    ctx.strokeStyle = '#e4f3ff';
    ctx.lineWidth = profile.lines > 8 ? 1.35 : 1;
    for (let i = 0; i < profile.lines; i++) {
      const offset = (i * .61803398875 + this.lineTravel) % 1;
      const left = i % 2 === 0;
      const inset = edge * (.40 + .18 * ((i * .41421356237) % 1));
      const travel = (offset - .5) * edge * .8;
      const horizontal = (left ? 1 : -1) * directionX;
      const startInset = inset - horizontal * travel;
      const x = left ? startInset : width - startInset;
      const y = height * (.39 + .22 * ((i * .75487766625) % 1)) - directionY * travel;
      let length = edge * (.20 + .24 * offset);
      if (horizontal > 0) length = Math.min(length, startInset / horizontal);
      if (horizontal < 0) length = Math.min(length, (edge - startInset) / -horizontal);
      ctx.globalAlpha = this.lines * t.lineAlpha * profile.lineScale * Math.min(1, directionLength) * 4 * offset * (1 - offset);
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x - directionX * length, y - directionY * length);
      ctx.stroke();
    }
  }

  inspect() {
    return {
      zoom: this.zoom, targetZoom: this.targetZoom, relativeSpeed: this.relativeSpeed,
      lookAhead: { x: this.lookX, y: this.lookY }, shakePixels: this.shakePixels,
      speedLines: this.lines, peripheral: this.peripheral, fps: this.scene.game.loop.actualFps,
      bypassed: this.bypassed,
    };
  }
}
