/* Static circuit materials and markings. Geometry is supplied by the race scene. */
const CircuitArt = (() => {
  const TILE_SIZE = 512;
  const materials = new Map();
  let undergrowth;
  let reflections;
  const palettes = {
    asphalt: [63, 67, 73],
    Forest: [82, 120, 62],
    Desert: [186, 157, 112],
    Lake: [39, 96, 134],
    shoulder: [132, 121, 97],
  };

  function hash(x, y, seed) {
    let value = Math.imul(x ^ seed, 0x9e3779b1) ^ Math.imul(y, 0x85ebca77);
    value = Math.imul(value ^ (value >>> 16), 0x7feb352d);
    return ((value ^ (value >>> 15)) >>> 0) / 0x100000000;
  }

  function noise(x, y, size, seed) {
    const period = TILE_SIZE / size;
    const col = Math.floor(x / size), row = Math.floor(y / size);
    const u = x / size - col, v = y / size - row;
    const sx = u * u * (3 - 2 * u), sy = v * v * (3 - 2 * v);
    const a = hash(col, row, seed);
    const b = hash((col + 1) % period, row, seed);
    const c = hash(col, (row + 1) % period, seed);
    const d = hash((col + 1) % period, (row + 1) % period, seed);
    return (a + (b - a) * sx) * (1 - sy) + (c + (d - c) * sx) * sy - 0.5;
  }

  function material(name) {
    if (materials.has(name)) return materials.get(name);
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = TILE_SIZE;
    const ctx = canvas.getContext('2d');
    const pixels = ctx.createImageData(TILE_SIZE, TILE_SIZE);
    const base = palettes[name];
    for (let y = 0; y < TILE_SIZE; y++) {
      for (let x = 0; x < TILE_SIZE; x++) {
        const patch = noise(x, y, 64, 11);
        const fleck = hash(x, y, 49) - 0.5;
        const aggregate = noise(x, y, 4, 23);
        let shade = patch * 11 + aggregate * 8 + fleck * 12;
        if (name === 'Forest') {
          const blades = hash(x, y >> 1, 79) - 0.5;
          shade = patch * 29 + noise(x, y, 32, 39) * 10 + aggregate * 10 + blades * 14;
        } else if (name === 'Lake') {
          const ripple = Math.sin(y * Math.PI / 8 + Math.sin(x * Math.PI / 64) * 1.4);
          shade = patch * 16 + ripple * 2 + aggregate * 3;
        } else if (name !== 'asphalt') {
          shade = patch * 17 + aggregate * 14 + fleck * 23;
        }
        const offset = (y * TILE_SIZE + x) * 4;
        pixels.data[offset] = base[0] + shade;
        pixels.data[offset + 1] = base[1] + shade;
        pixels.data[offset + 2] = base[2] + shade;
        pixels.data[offset + 3] = 255;
      }
    }
    ctx.putImageData(pixels, 0, 0);
    materials.set(name, canvas);
    return canvas;
  }

  function point(sample, offset) {
    return [sample.x + sample.nx * offset, sample.y + sample.ny * offset];
  }

  function quad(path, a, b, outerA, outerB, innerA, innerB) {
    const points = [point(a, outerA), point(b, outerB), point(b, innerB), point(a, innerA)];
    const area = points.reduce((sum, [x, y], i) => {
      const [nextX, nextY] = points[(i + 1) % points.length];
      return sum + x * nextY - y * nextX;
    }, 0);
    if (area < 0) points.reverse();
    path.moveTo(...points[0]);
    for (let i = 1; i < points.length; i++) path.lineTo(...points[i]);
    path.closePath();
  }

  function paintGeometry(samples, half, seed) {
    const road = new Path2D(), shoulder = new Path2D(), feather = new Path2D(), seam = new Path2D();
    const paint = new Path2D(), rubber = new Path2D();
    const curbs = Array.from({ length: 2 }, () => Array.from({ length: 4 }, () => new Path2D()));
    const bevel = new Path2D(), wear = new Path2D();
    const curbThreshold = 0.0022;
    const straight = samples.findIndex(p => Math.abs(p.curv) < curbThreshold);
    let curbSide = 0, curbLength = 0, curbIndex = 0;
    const margin = p => half + 10 + 7 * Math.sin(2 * Math.PI * p.s / samples.totalLen * 13 + seed % 7);
    const drift = (p, lane) => 6 * Math.sin(2 * Math.PI * p.s / samples.totalLen * 7 + lane);
    for (let j = 0; j < samples.length; j++) {
      const i = (j + Math.max(0, straight)) % samples.length;
      const a = samples[i], b = samples[(i + 1) % samples.length];
      quad(road, a, b, half, half, -half, -half);
      const edgeA = margin(a), edgeB = margin(b);
      quad(shoulder, a, b, edgeA, edgeB, -edgeA, -edgeB);
      quad(feather, a, b, edgeA + 5, edgeB + 5, -edgeA - 5, -edgeB - 5);
      quad(seam, a, b, half + 2, half + 2, -half - 2, -half - 2);
      for (const side of [-1, 1]) quad(paint, a, b, side * (half - 4), side * (half - 4), side * (half - 6), side * (half - 6));

      const side = -Math.sign(a.curv);
      if (Math.abs(a.curv) >= 0.0026) {
        const fade = Math.min(1, (Math.abs(a.curv) - 0.0026) * 650);
        for (const lane of [24, 47, 73]) {
          const start = side * lane + drift(a, lane);
          const end = side * lane + drift(b, lane);
          const width = (lane === 47 ? 4 : 2.5) * fade;
          quad(rubber, a, b, start + width, end + width, start, end);
        }
      }
      const outer = side * (half - 1), inner = side * (half - 13);
      const [ax, ay] = point(a, outer), [bx, by] = point(b, outer);
      const advances = (bx - ax) * a.tx + (by - ay) * a.ty > 0;
      if (Math.abs(a.curv) < curbThreshold || !advances) {
        curbSide = 0;
        continue;
      }
      if (side !== curbSide) {
        curbSide = side;
        curbLength = 0;
        curbIndex = 0;
      } else if (curbLength >= 18) {
        curbLength = 0;
        curbIndex++;
      }
      curbLength += Math.hypot(bx - ax, by - ay);
      const tone = Math.floor(hash(i - (i % 5), curbIndex, seed) * 4);
      quad(curbs[curbIndex % 2][tone], a, b, outer, outer, inner, inner);
      quad(bevel, a, b, outer, outer, outer - side * 2.2, outer - side * 2.2);
      if (hash(i, side, seed) > 0.73) {
        quad(wear, a, b, inner + side * 5, inner + side * 7, inner + side * 3, inner + side * 4);
      }
    }
    return { road, shoulder, feather, seam, paint, rubber, curbs, bevel, wear };
  }

  function startAndGrid(ctx, start, half, grid) {
    ctx.save();
    ctx.translate(start.x, start.y);
    ctx.rotate(Math.atan2(start.ty, start.tx));
    const cols = Math.round(half * 2 / 11);
    const cell = half * 2 / cols;
    ctx.fillStyle = '#eae9dd';
    ctx.fillRect(-12, -half, 24, half * 2);
    ctx.fillStyle = '#282b31';
    for (let col = 0; col < cols; col++) {
      ctx.fillRect(col % 2 ? 0 : -10, col * cell - half, 10, cell);
    }
    ctx.strokeStyle = '#efefe6';
    ctx.lineWidth = 2;
    for (const { back, lateral } of grid) {
      const x = -back, y = lateral;
      ctx.beginPath();
      ctx.moveTo(x - 26, y - 25);
      ctx.lineTo(x + 34, y - 25);
      ctx.lineTo(x + 34, y + 25);
      ctx.lineTo(x - 26, y + 25);
      ctx.stroke();
      ctx.fillStyle = '#eac362';
      ctx.fillRect(x + 35, y - 6, 3, 12);
    }
    ctx.restore();
  }

  function paintForestFloor(scene, ctx, trees, seed, climate, top, bottom, quality) {
    undergrowth ??= ['#354c2c', '#678343', '#869354', '#81704b'].map((color, kind) => {
      const stamp = document.createElement('canvas');
      stamp.width = 42;
      stamp.height = 32;
      const brush = stamp.getContext('2d');
      brush.fillStyle = color;
      for (let i = 0; i < 7; i++) {
        const x = 10 + hash(i, 4, kind) * 22, y = 8 + hash(i, 5, kind) * 16;
        brush.beginPath();
        brush.ellipse(x, y, kind === 0 ? 8 : 2.5, kind === 0 ? 5 : 5.5,
          (hash(i, 6, kind) - .5) * 1.9, 0, Math.PI * 2);
        brush.fill();
      }
      return stamp;
    });
    const trunk = scene.textures.get('tree-trunk').getSourceImage();
    for (const [i, { x, y, radius }] of trees.entries()) {
      if (y < top - 90 || y > bottom + 90) continue;
      for (let j = 0; j < (quality.detail === 0 ? 0 : quality.detail < 3 ? 2 : 4); j++) {
        const stamp = undergrowth[Math.floor(hash(i, j, seed) * undergrowth.length)];
        const scale = .45 + hash(j, i, seed ^ 93) * .7;
        const angle = hash(i, j, seed ^ 753) * Math.PI * 2;
        const distance = radius + 9 + hash(j, i, seed ^ 401) * 24;
        ctx.globalAlpha = .55;
        ctx.drawImage(stamp, x + Math.cos(angle) * distance - stamp.width * scale / 2,
          y + Math.sin(angle) * distance - stamp.height * scale / 2, stamp.width * scale, stamp.height * scale);
      }
      ctx.globalAlpha = 1;
      const stretch = climate?.period.stretch ?? 1;
      const shadow = climate?.weather.shadow ?? 1;
      if (quality.shadows ?? quality.detail > 0) {
        ctx.fillStyle = '#17252a';
        ctx.globalAlpha = .27 * shadow;
        ctx.beginPath();
        ctx.ellipse(x + radius * .88 * stretch, y + radius * .72, radius * 2.25 * stretch, radius * 1.3, .23, 0, Math.PI * 2);
        ctx.fill();
        if (shadow < 1 && quality.detail >= 3) {
          ctx.globalAlpha = .08;
          ctx.beginPath();
          ctx.ellipse(x + radius * stretch, y + radius * .76, radius * 2.8 * stretch, radius * 1.65, .23, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.globalAlpha = 1;
      }
      const size = radius * 64 / 27;
      ctx.drawImage(trunk, x - size / 2, y - size / 2, size, size);
    }
  }

  function wetReflectionPattern(ctx) {
    if (!reflections) {
      reflections = document.createElement('canvas');
      reflections.width = reflections.height = TILE_SIZE;
      const paint = reflections.getContext('2d');
      for (let i = 0; i < 18; i++) {
        const x = 30 + hash(i, 0, 291) * 450, y = 40 + hash(i, 1, 291) * 430;
        paint.save();
        paint.translate(x, y);
        paint.scale(1.85, .24);
        const gleam = paint.createRadialGradient(0, 0, 0, 0, 0, 55);
        gleam.addColorStop(0, '#b1d4f098');
        gleam.addColorStop(.44, '#92b4d255');
        gleam.addColorStop(1, '#92b4d200');
        paint.fillStyle = gleam;
        paint.fillRect(-55, -55, 110, 110);
        paint.restore();
      }
    }
    return ctx.createPattern(reflections, 'repeat');
  }

  function bake(scene, { width, height, half, samples, theme, seed, grid, trees = [], climate,
    quality = { detail: 3, ground: 1 } }) {
    const paths = paintGeometry(samples, half, seed);
    const canvas = document.createElement('canvas');
    const density = quality.ground;
    const tilePixels = Math.round(TILE_SIZE * density);
    const scale = tilePixels / TILE_SIZE;
    canvas.width = Math.ceil(width * scale);
    const keys = [];
    scene.events.once('shutdown', () => keys.forEach(key => scene.textures.remove(key)));
    for (let y = 0; y < height; y += TILE_SIZE) {
      const stripTop = y;
      const rows = Math.min(TILE_SIZE, height - y);
      canvas.height = Math.ceil(rows * scale);
      const ctx = canvas.getContext('2d', { alpha: false });
      ctx.setTransform(scale, 0, 0, scale, 0, -y * scale);
      const phase = new DOMMatrix().translate(seed % TILE_SIZE, (seed >>> 11) % TILE_SIZE);
      const pattern = name => {
        const fill = ctx.createPattern(material(name), 'repeat');
        fill.setTransform(phase);
        return fill;
      };
      const fill = (path, style) => { ctx.fillStyle = style; ctx.fill(path); };
      const mottling = (light, dark) => {
        for (let i = 0; i < 24; i++) {
          const x = hash(i, 1, seed) * width, y = hash(i, 2, seed) * height;
          const radius = 120 + hash(i, 3, seed) * 320;
          if (y + radius < stripTop || y - radius > stripTop + rows) continue;
          const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius);
          gradient.addColorStop(0, i % 2 === 0 ? light : dark);
          gradient.addColorStop(1, 'transparent');
          ctx.fillStyle = gradient;
          ctx.fillRect(x - radius, y - radius, radius * 2, radius * 2);
        }
      };
      ctx.fillStyle = pattern(theme);
      ctx.fillRect(0, 0, width, height);
      mottling('#e5d8a923', '#151f2129');
      if (theme === 'Forest' && trees.length) paintForestFloor(scene, ctx, trees, seed, climate, y, y + rows, quality);
      if (theme !== 'Lake') {
        const gravel = pattern('shoulder');
        ctx.globalAlpha = 0.12;
        fill(paths.feather, gravel);
        ctx.globalAlpha = theme === 'Forest' ? 0.29 : 0.16;
        fill(paths.shoulder, gravel);
        ctx.globalAlpha = 1;
      }
      fill(paths.seam, '#20283085');
      fill(paths.road, pattern('asphalt'));
      ctx.save();
      ctx.clip(paths.road);
      mottling('#adb6c121', '#10141a24');
      if (climate?.weather.rain) {
        const wet = climate.weather.rain;
        ctx.globalAlpha = .27 * wet;
        ctx.fillStyle = '#071622';
        ctx.fillRect(0, 0, width, height);
        if (quality.reflections ?? quality.detail >= 2) {
          ctx.globalAlpha = (quality.detail === 2 ? .46 : .72) * wet;
          ctx.fillStyle = wetReflectionPattern(ctx);
          ctx.fillRect(0, 0, width, height);
        }
        ctx.globalAlpha = 1;
      }
      fill(paths.rubber, '#1b1e2470');
      fill(paths.paint, '#e9ebe4ce');
      const curbColors = [
        ['#cd383a', '#ca3337', '#d74441', '#d13d3f'],
        ['#f0eee2', '#e4e1d7', '#ebe8db', '#f4f1e5'],
      ];
      paths.curbs.forEach((tones, row) => tones.forEach((path, tone) => fill(path, curbColors[row][tone])));
      fill(paths.bevel, '#17192356');
      fill(paths.wear, '#554f4a4d');
      startAndGrid(ctx, samples[0], half, grid);
      ctx.restore();
      if (climate && climate.tint !== 0xffffff) {
        ctx.globalCompositeOperation = 'multiply';
        ctx.fillStyle = RaceWeather.color(climate.tint);
        ctx.fillRect(0, 0, width, height);
        if (quality.detail >= 2 && climate.weather.shadow < 1) {
          ctx.globalCompositeOperation = 'saturation';
          ctx.globalAlpha = .19;
          ctx.fillStyle = '#87909a';
          ctx.fillRect(0, 0, width, height);
          ctx.globalAlpha = 1;
        }
        ctx.globalCompositeOperation = 'source-over';
      }

      for (let x = 0; x < width; x += TILE_SIZE) {
        const columns = Math.min(TILE_SIZE, width - x);
        const w = Math.ceil(columns * scale), h = canvas.height;
        const key = 'circuit-surface-' + x + '-' + y;
        const texture = scene.textures.createCanvas(key, w, h);
        keys.push(key);
        texture.getContext().drawImage(canvas, Math.round(x * scale), 0, w, h, 0, 0, w, h);
        texture.refresh();
        const image = scene.add.image(x, y, key).setOrigin(0).setDisplaySize(columns, rows);
        scene.obstacleIndex?.addVisual(image);
      }
    }
    canvas.width = 0;
  }

  function preloadMaterials() {
    for (const name of Object.keys(palettes)) material(name);
  }

  return { bake, preloadMaterials };
})();
