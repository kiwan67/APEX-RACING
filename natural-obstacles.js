/* Deterministic scenery and solid obstacles off the racing surface. */
class ObstacleIndex {
  constructor(obstacles, cellSize = 144) {
    this.cellSize = cellSize;
    this.cells = new Map();
    this.visualCells = new Map();
    this.maxRadius = 0;
    for (const obstacle of obstacles) {
      const key = this.key(Math.floor(obstacle.x / cellSize), Math.floor(obstacle.y / cellSize));
      if (!this.cells.has(key)) this.cells.set(key, { solids: [], traffic: [] });
      const cell = this.cells.get(key);
      cell.solids.push(obstacle);
      if (obstacle.s !== undefined) cell.traffic.push(obstacle);
      this.maxRadius = Math.max(this.maxRadius, obstacle.radius);
    }
  }

  key(x, y) { return x + ':' + y; }

  near(x, y, radius, nearby = [], trafficOnly = false) {
    const reach = radius + this.maxRadius, cell = this.cellSize;
    nearby.length = 0;
    for (let row = Math.floor((y - reach) / cell); row <= Math.floor((y + reach) / cell); row++) {
      for (let col = Math.floor((x - reach) / cell); col <= Math.floor((x + reach) / cell); col++) {
        const bucket = this.cells.get(this.key(col, row));
        if (!bucket) continue;
        for (const o of trafficOnly ? bucket.traffic : bucket.solids) {
          if ((o.x - x) ** 2 + (o.y - y) ** 2 <= (radius + o.radius) ** 2) nearby.push(o);
        }
      }
    }
    return nearby.sort((a, b) => a.id - b.id);
  }

  addVisual(sprite, tree = false, shadow = false, decorative = false) {
    const size = this.cellSize;
    const x = sprite.x + (.5 - (sprite.originX ?? .5)) * (sprite.displayWidth ?? 0);
    const y = sprite.y + (.5 - (sprite.originY ?? .5)) * (sprite.displayHeight ?? 0);
    const key = this.key(Math.floor(x / size), Math.floor(y / size));
    if (!this.visualCells.has(key)) this.visualCells.set(key, []);
    const halfWidth = (sprite.displayWidth ?? 0) / 2, halfHeight = (sprite.displayHeight ?? 0) / 2;
    const turn = Math.abs(Math.sin(sprite.rotation ?? 0)), straight = Math.abs(Math.cos(sprite.rotation ?? 0));
    this.visualCells.get(key).push({ sprite, tree, shadow, decorative, x, y,
      extentX: halfWidth * straight + halfHeight * turn, extentY: halfHeight * straight + halfWidth * turn });
    sprite.setVisible(false);
  }

  eachVisual(left, top, right, bottom, visit) {
    const size = this.cellSize;
    for (let y = Math.floor(top / size); y <= Math.floor(bottom / size); y++) {
      for (let x = Math.floor(left / size); x <= Math.floor(right / size); x++) {
        const cell = this.visualCells.get(this.key(x, y));
        if (cell) for (const entry of cell) visit(entry);
      }
    }
  }
}

const NaturalObstacles = (() => {
  const forest = {
    budget: 800, spacing: 45, jitter: 44, trunkMin: 10, trunkMax: 18,
    trunkGap: 36, runoffGap: 64, runoffDepth: 64, regionSize: 235,
    tints: ['#183b27', '#66652d', '#506834', '#356b36', '#799653'],
  };

  function randomFrom(seed) {
    let state = seed >>> 0;
    return () => {
      state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
      return state / 0x100000000;
    };
  }

  function distanceToTrack(samples, x, y) {
    let best = Infinity;
    for (const p of samples) {
      const dx = x - p.x, dy = y - p.y;
      const along = Math.max(0, Math.min(p.segLen, dx * p.tx + dy * p.ty));
      best = Math.min(best, (dx - along * p.tx) ** 2 + (dy - along * p.ty) ** 2);
    }
    return Math.sqrt(best);
  }

  function isInfield(samples, x, y) {
    let inside = false;
    for (let i = 0, j = samples.length - 1; i < samples.length; j = i++) {
      const a = samples[i], b = samples[j];
      if ((a.y > y) !== (b.y > y) && x < a.x + (y - a.y) * (b.x - a.x) / (b.y - a.y)) inside = !inside;
    }
    return inside;
  }

  function generate({ samples, boosts, oils }, theme, seed, furniture, bounds) {
    const { width, height, roadHalf, bodyWidth, bodyRadius, worldMargin, grid } = bounds;
    const margin = 2 * bodyWidth;
    const obstacles = [], zones = [];
    if (theme !== 'Forest' && theme !== 'Desert') return { obstacles, zones, margin };
    const tree = theme === 'Forest';
    const random = randomFrom(seed ^ 0xd71a286b);
    const pads = [...boosts, ...oils];
    const start = samples[0];
    const spawns = grid.map(slot => ({
      x: start.x - start.tx * slot.back + start.nx * slot.lateral,
      y: start.y - start.ty * slot.back + start.ny * slot.lateral,
    }));
    const budget = tree ? forest.budget : 30;
    const candidates = [];
    const queue = (x, y, score, kind) => candidates.push({ x, y, score, kind });

    // The inside of a tight bend is a candidate even on a circuit without parallel lanes.
    for (let i = 0; i < samples.length; i += 3) {
      const p = samples[i];
      if (Math.abs(p.curv) < .0024) continue;
      const side = -Math.sign(p.curv);
      for (const depth of [roadHalf + margin + 25, roadHalf + margin + 89, roadHalf + margin + 150]) {
        const jitter = (random() - .5) * 92;
        queue(p.x + side * p.nx * depth + p.tx * jitter, p.y + side * p.ny * depth + p.ty * jitter,
          2 + Math.min(2, Math.abs(p.curv) * 260) + random(), 'bend');
      }
    }

    // Compare separated stretches using arc length and the direct chord between them.
    const links = [];
    for (let i = 0; i < samples.length; i += 5) {
      const a = samples[i];
      for (let j = i + 10; j < samples.length; j += 5) {
        const b = samples[j], dx = b.x - a.x, dy = b.y - a.y;
        const chord = Math.hypot(dx, dy);
        const arc = Math.min(b.s - a.s, samples.totalLen - (b.s - a.s));
        if (chord < 2 * (roadHalf + margin + 12) || chord > 950 || arc < chord * 1.55 + 100) continue;
        if (Math.abs(dx * a.tx + dy * a.ty) > chord * .65 ||
            Math.abs(dx * b.tx + dy * b.ty) > chord * .65 ||
            !isInfield(samples, (a.x + b.x) / 2, (a.y + b.y) / 2)) continue;
        links.push({ a, b, dx, dy, chord, score: (arc - chord) / chord });
      }
    }
    links.sort((a, b) => b.score - a.score);
    for (const link of links) {
      const x = (link.a.x + link.b.x) / 2, y = (link.a.y + link.b.y) / 2;
      if (zones.some(zone => Math.hypot(x - zone.x, y - zone.y) < 148)) continue;
      zones.push({ ...link, x, y });
      for (const t of [.27, .39, .5, .61, .73]) {
        const jitter = (random() - .5) * 158 / link.chord;
        queue(link.a.x + link.dx * t - link.dy * jitter, link.a.y + link.dy * t + link.dx * jitter,
          4.7 + Math.min(3, link.score) + random(), 'gap');
      }
      if (zones.length >= 14) break;
    }

    if (tree) {
      const phases = Array.from({ length: 4 }, () => random() * Math.PI * 2);
      for (let row = 0; row < height; row += forest.spacing) {
        for (let col = 0; col < width; col += forest.spacing) {
          const x = col + (random() - .5) * forest.jitter;
          const y = row + (random() - .5) * forest.jitter;
          const u = x / forest.regionSize, v = y / forest.regionSize;
          const density = .75 + .21 * Math.sin(u + v * .55 + phases[0]) * Math.cos(v - u * .42 + phases[1])
            + .21 * Math.sin(u * 2.6 + phases[2]) * Math.cos(v * 2.1 + phases[3]);
          if (random() < density) queue(x, y, density + random(), 'forest');
        }
      }
    } else {
      for (let row = 90; row < height - 90; row += 143) {
        for (let col = 90; col < width - 90; col += 143) {
          queue(col + (random() - .5) * 132, row + (random() - .5) * 132, random() * 2, 'infield');
        }
      }
    }
    candidates.sort((a, b) => b.score - a.score);

    // The same validation is applied regardless of the candidate's origin.
    for (const { x, y, kind } of candidates) {
      if (obstacles.length === budget) break;
      const radius = tree ? forest.trunkMin + random() * (forest.trunkMax - forest.trunkMin) : 12 + random() * 6;
      const clearance = bodyWidth + radius;
      const edge = worldMargin + clearance;
      if (x < edge || y < edge || x > width - edge || y > height - edge) continue;
      if (!tree && !isInfield(samples, x, y)) continue;
      const trackDistance = distanceToTrack(samples, x, y);
      const minimum = roadHalf + margin + radius;
      if (trackDistance < minimum) continue;
      const inRunoff = tree && trackDistance < minimum + forest.runoffDepth;
      if (spawns.some(p => Math.hypot(x - p.x, y - p.y) < bodyRadius + clearance)
        || Math.hypot(x - start.x, y - start.y) < roadHalf + clearance
        || pads.some(pad => Math.hypot(x - pad.p.x, y - pad.p.y) < roadHalf + clearance + pad.len / 2)
        || furniture.some(o => Math.hypot(x - o.x, y - o.y) < clearance + o.radius)
        || obstacles.some(o => {
          const gap = tree ? (inRunoff || o.inRunoff ? forest.runoffGap : forest.trunkGap) : bodyWidth + 14;
          return (x - o.x) ** 2 + (y - o.y) ** 2 < (radius + o.radius + gap) ** 2;
        })) continue;
      const key = tree ? (radius >= 14 ? 'tree_large' : 'tree_small') : 'rock' + (1 + Math.floor(random() * 3));
      const tone = Math.floor(random() * (tree ? forest.tints.length : 3));
      const rotation = random() * Math.PI * 2;
      const entry = { x, y, radius, kind, tree, key, tone, rotation };
      if (tree) {
        const crownX = x - radius * .3, crownY = y - radius * 1.5;
        let crownClearance = distanceToTrack(samples, crownX, crownY) - (roadHalf + 22);
        for (const object of furniture) {
          crownClearance = Math.min(crownClearance, Math.hypot(crownX - object.x, crownY - object.y) - object.radius);
        }
        // Bound the rotated sprite, including its offset from the trunk.
        entry.crown = Math.min(radius * (6.1 + random() * 1.4), crownClearance * Math.SQRT2);
        entry.inRunoff = inRunoff;
      }
      obstacles.push(entry);
    }
    return { obstacles, zones, margin };
  }

  function makeTextures(scene) {
    for (const key of ['tree_large', 'tree_small', 'rock1', 'rock2', 'rock3']) {
      const source = scene.textures.get(key).getSourceImage();
      const rock = key.startsWith('rock');
      const tints = rock ? ['#a68a62', '#967a5e', '#bb9d78'] : forest.tints;
      if (!rock) {
        const simple = scene.textures.createCanvas(key + '-simple', 24, 24);
        const ctx = simple.getContext('2d');
        ctx.drawImage(source, 0, 0, 24, 24);
        ctx.globalCompositeOperation = 'source-atop';
        ctx.fillStyle = '#47673888';
        ctx.fillRect(0, 0, 24, 24);
        simple.refresh();
      }
      for (const [i, tint] of tints.entries()) {
        const texture = scene.textures.createCanvas(key + '-natural-' + i, source.width, source.height);
        const ctx = texture.getContext();
        ctx.drawImage(source, 0, 0);
        ctx.globalCompositeOperation = 'source-atop';
        ctx.fillStyle = tint + (rock ? 'cf' : '82');
        ctx.fillRect(0, 0, source.width, source.height);
        texture.refresh();
      }
    }
    const base = scene.textures.createCanvas('tree-trunk', 64, 64);
    const ctx = base.getContext();
    const bark = ctx.createLinearGradient(11, 8, 49, 54);
    bark.addColorStop(0, '#a98557');
    bark.addColorStop(.67, '#735134');
    bark.addColorStop(1, '#4c3425');
    ctx.fillStyle = bark;
    ctx.strokeStyle = '#483722';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(32, 32, 27, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.strokeStyle = '#c49a6d90';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(32, 32, 15, Math.PI * 1.02, Math.PI * 1.83);
    ctx.stroke();
    base.refresh();
  }

  return { randomFrom, distanceToTrack, generate, makeTextures };
})();
