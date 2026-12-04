(() => {
  'use strict';

  const SPR = window.AQ_SPRITES;
  const KEY = 'aquarius.tank.v1';
  const MAX_ITEMS = 60;
  const NAME_MAX = 20;
  const K = 0.45;          // perspective: the back glass looks 1/(1+K) the size of the front glass
  const FOG_N = 6;         // baked fog levels, front to back
  const FOG = '#3d8494';   // what things fade towards the further back they are
  const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

  const $ = (id) => document.getElementById(id);
  const wrap = $('aq-tank-wrap');
  const cv = $('aq-tank');
  const ctx = cv.getContext('2d');
  const tray = $('aq-tray');
  const ghost = $('aq-ghost');
  const gctx = ghost.getContext('2d');
  const toastEl = $('aq-toast');
  const banner = $('aq-shared');
  const dlg = $('aq-rename');
  const dlgInput = dlg.querySelector('input');

  const rand = (a, b) => a + Math.random() * (b - a);
  const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
  const isPlaceable = (t) => Object.hasOwn(SPR, t) && (SPR[t].kind === 'fish' || SPR[t].kind === 'decor');
  const isFish = (it) => SPR[it.type].kind === 'fish';
  const beh = (it) => SPR[it.type].beh || 'swim';
  const canvas = (w, h) => Object.assign(document.createElement('canvas'), { width: w, height: h });

  // ---- Sprites: bake each pixel grid, plus a dark outline, into a 1x canvas + hit mask ----
  const toRGBA = (() => {
    const g = canvas(1, 1).getContext('2d', { willReadFrequently: true });
    return (col) => { g.clearRect(0, 0, 1, 1); g.fillStyle = col; g.fillRect(0, 0, 1, 1); return [...g.getImageData(0, 0, 1, 1).data]; };
  })();

  const base = {};
  for (const [id, d] of Object.entries(SPR)) {
    const pad = d.outline === false ? 0 : 1;
    const w = d.px[0].length + pad * 2, h = d.px.length + pad * 2;
    const pal = {};
    for (const [k, v] of Object.entries(d.pal)) pal[k] = toRGBA(v);
    let px = new Array(w * h).fill(null);
    d.px.forEach((row, y) => [...row].forEach((ch, x) => { if (pal[ch]) px[(y + pad) * w + x + pad] = pal[ch]; }));
    if (pad) {
      const at = (x, y) => (x >= 0 && y >= 0 && x < w && y < h ? px[y * w + x] : null);
      px = px.map((p, i) => {
        if (p) return p;
        const x = i % w, y = (i - x) / w;
        const n = at(x, y + 1) || at(x, y - 1) || at(x - 1, y) || at(x + 1, y);
        return n && [n[0] * 0.4 + 10, n[1] * 0.4 + 18, n[2] * 0.4 + 26, 255]; // darker, cooler shade of its neighbour
      });
    }
    const c = canvas(w, h), g = c.getContext('2d'), img = g.createImageData(w, h), mask = new Uint8Array(w * h);
    px.forEach((p, i) => { if (p) { img.data.set(p, i * 4); mask[i] = 1; } });
    g.putImageData(img, 0, 0);
    base[id] = { c, w, h, mask };
  }

  // Sprites pre-scaled to S with hard pixels, one copy per fog level, made on first use. They're then
  // drawn smoothly at their depth scale, so far-off things also come out a touch soft.
  let cache = new Map();
  function spr(id, lv) {
    let c = cache.get(id + lv);
    if (!c) {
      const b = base[id];
      c = canvas(b.w * S, b.h * S);
      const g = c.getContext('2d');
      g.imageSmoothingEnabled = false;
      g.drawImage(b.c, 0, 0, c.width, c.height);
      if (lv) {
        g.globalCompositeOperation = 'source-atop';
        g.globalAlpha = lv / (FOG_N - 1) * 0.5;
        g.fillStyle = FOG;
        g.fillRect(0, 0, c.width, c.height);
      }
      cache.set(id + lv, c);
    }
    return c;
  }
  const fogLv = (z) => Math.round(clamp(z, 0, 1) * (FOG_N - 1));

  // ---- 3D layout ----
  // World space is the inside of the tank: x across and y down, in device pixels of the front glass;
  // z from 0 (front glass) to 1 (back glass). Everything is projected towards a vanishing point VP
  // that drifts with the pointer, so the tank shifts with parallax. Items store x, y, z in 0..1.
  let W = 0, H = 0, DPR = 1, S = 0;
  let F = { l: 0, t: 0, w: 1, h: 1 };   // the front glass
  let D = 1;                              // tank depth in px, for swim speeds along z
  let WY = 0, FLOOR = 0, SLOPE = 0;       // water line, sand line at the front glass, sand rise to the back
  const VP = { x: 0, y: 0 }, vp0 = { x: 0, y: 0 };
  const look = { x: 0, y: 0, tx: 0, ty: 0 };

  const sc = (z) => 1 / (1 + K * z);
  const proj = (x, y, z) => { const s = sc(z); return [VP.x + (F.l + x - VP.x) * s, VP.y + (F.t + y - VP.y) * s, s]; };
  const unproj = (sx, sy, z) => { const s = sc(z); return [VP.x + (sx - VP.x) / s - F.l, VP.y + (sy - VP.y) / s - F.t]; };
  const floorAt = (z) => FLOOR - SLOPE * z;
  // Depth of the sand under screen row sy: solves sy = proj(_, floorAt(z), z) for z.
  const floorZ = (sy) => { const d = sy - VP.y, q = d * K + SLOPE; return q > 0 ? (F.t + FLOOR - VP.y - d) / q : 1; };
  // How squashed a flat circle on a horizontal plane at (y, z) looks (1 = seen from straight above).
  const flat = (y, z) => Math.abs(proj(0, y, z + 0.05)[1] - proj(0, y, z - 0.05)[1]) / (0.1 * D * sc(z));
  function aim() {
    VP.x = vp0.x + look.x * F.w * 0.1;
    VP.y = vp0.y + look.y * F.h * 0.06;
  }

  function clampFish(f) {
    const b = base[f.type], hw = b.w * S / 2, hh = b.h * S / 2;
    f.z = beh(f) === 'glass' ? 0 : clamp(f.z, 0.03, 0.97);
    f.x = clamp(f.x, hw / F.w, 1 - hw / F.w);
    f.y = clamp(f.y, (WY + hh) / F.h, (floorAt(f.z) - hh) / F.h);
  }

  // ---- State ----
  let items = [];   // fish: {type,x,y,z,vx,vy,vz,tx,ty,tz,wait,dir,face,...,name}  decor: {type,x,z,phase,puff,open}
  let food = [];
  let bubbles = [];
  let ripples = [];
  let shared = false;
  let hover = null;
  let t = 0;
  let stoneTimer = 0;
  const STONE = { k: 'stone', x: 0.94, z: 0.86 };   // the air stone is part of the tank, not an item
  const motes = Array.from({ length: 70 }, () => ({ x: Math.random(), y: Math.random(), z: Math.random(), ph: rand(0, 6.28) }));
  const RAYS = [[0.1, 0.35, 0.05], [0.28, 0.7, 0.07], [0.47, 0.2, 0.04], [0.63, 0.55, 0.06], [0.82, 0.8, 0.05]];

  function resize() {
    const r = wrap.getBoundingClientRect();
    DPR = Math.min(2, window.devicePixelRatio || 1); // pixel art gains nothing past 2x, and it's a lot of fill
    W = Math.max(200, Math.round(r.width * DPR));
    H = Math.max(200, Math.round(r.height * DPR));
    cv.width = W;
    cv.height = H;
    const s = Math.max(2, Math.round(Math.min(r.width, r.height) / 165 * DPR));
    if (s !== S) cache = new Map();
    S = s;
    const mx = Math.max(S * 6, Math.round(W * 0.035));
    const mt = Math.max(S * 11, Math.round(H * 0.075));
    const mb = Math.max(S * 9, Math.round(H * 0.08));
    F = { l: mx, t: mt, w: W - mx * 2, h: H - mt - mb };
    D = F.w * 0.5;
    WY = S * 5;
    FLOOR = F.h - Math.max(S * 9, Math.round(F.h * 0.11));
    SLOPE = F.h * 0.07;
    vp0.x = F.l + F.w / 2;
    vp0.y = F.t + F.h * 0.2;
    aim();
    paintStatic();
    for (const it of items) if (isFish(it)) clampFish(it);
  }

  // ---- Textures, painted at sprite-pixel resolution once per resize ----
  let waterGrad, airCol, backTex, backFrame, floorTex, floorFrame, floorBig, floorFog, subTex, woodTex;
  let bPat = [], fPat = [];
  const caustics = makeCaustics();

  // A tileable, looping caustic net: bright where two Voronoi cells meet, as the cells wander.
  function makeCaustics() {
    const N = 64, FRAMES = 24, pts = [];
    for (let i = 0; i < 11; i++) pts.push({ x: rand(0, N), y: rand(0, N), r: rand(2, 5), a: rand(0, 6.28), s: Math.random() < 0.5 ? -1 : 1 });
    const frames = [];
    for (let f = 0; f < FRAMES; f++) {
      const ang = f / FRAMES * Math.PI * 2;
      const P = pts.map((p) => [p.x + Math.cos(ang * p.s + p.a) * p.r, p.y + Math.sin(ang * p.s + p.a) * p.r]);
      const c = canvas(N, N), g = c.getContext('2d'), img = g.createImageData(N, N);
      for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
        let d1 = 1e9, d2 = 1e9;
        for (const [px, py] of P) {
          let dx = Math.abs(x - px) % N, dy = Math.abs(y - py) % N;
          dx = Math.min(dx, N - dx);
          dy = Math.min(dy, N - dy);
          const d = dx * dx + dy * dy;
          if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) d2 = d;
        }
        const e = Math.sqrt(d2) - Math.sqrt(d1);
        img.data.set([235, 255, 240, e < 1 ? 200 : e < 2.2 ? 80 : 0], (y * N + x) * 4);
      }
      g.putImageData(img, 0, 0);
      frames.push(c);
    }
    return frames;
  }

  function paintStatic() {
    const tw = Math.ceil(F.w / S), th = Math.ceil(F.h / S);
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    airCol = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim() || '#faf6ec';

    waterGrad = ctx.createLinearGradient(0, F.t, 0, F.t + F.h);
    waterGrad.addColorStop(0, '#93d3cc');
    waterGrad.addColorStop(0.55, '#4f9fad');
    waterGrad.addColorStop(1, '#2c6c80');

    // Back wall: a painted reef backdrop, the way it looks through a tank's worth of water.
    backTex = canvas(tw, th);
    const bg = backTex.getContext('2d');
    const top = [128, 200, 196], bot = [30, 86, 108], BANDS = 10;
    for (let i = 0; i < BANDS; i++) {
      const k = i / (BANDS - 1);
      bg.fillStyle = `rgb(${top.map((v, j) => Math.round(v + (bot[j] - v) * k))})`;
      bg.fillRect(0, Math.floor(i * th / BANDS), tw, Math.ceil(th / BANDS) + 1);
    }
    const range = (y0, amp, f, col, hi, ph) => {
      for (let x = 0; x < tw; x++) {
        const n = 0.55 + 0.25 * Math.sin(x * f + ph) + 0.15 * Math.sin(x * f * 2.7 + ph * 2) + 0.05 * Math.sin(x * f * 7.1);
        const y = Math.round(th * y0 - amp * th * n - (rnd() < 0.25 ? 1 : 0));
        bg.fillStyle = col; bg.fillRect(x, y, 1, th - y);
        bg.fillStyle = hi; bg.fillRect(x, y, 1, 1);
      }
    };
    range(0.68, 0.24, 0.045, '#4b93a0', '#6fb0b6', 1);
    bg.fillStyle = '#3f8592';
    for (let i = 0; i < tw / 8; i++) {
      const x = rnd() * tw, len = th * (0.1 + rnd() * 0.2), yb = th * (0.72 + rnd() * 0.1);
      for (let y = 0; y < len; y++) bg.fillRect(Math.round(x + Math.sin(y * 0.25 + i) * 1.5), Math.round(yb - y), 1, 1);
    }
    range(0.86, 0.2, 0.07, '#367a8a', '#4f97a2', 4);
    backFrame = canvas(tw, th);
    bPat = caustics.map((c) => backFrame.getContext('2d').createPattern(c, 'repeat'));

    // Sand floor seen from above, back glass at row 0, with ripples, grit and the odd pebble.
    const fd = 40;
    floorTex = canvas(tw, fd);
    const fg = floorTex.getContext('2d');
    fg.fillStyle = '#e3cf9f';
    fg.fillRect(0, 0, tw, fd);
    for (let y = 0; y < fd; y++) for (let x = 0; x < tw; x++) {
      const r = rnd();
      const ripple = Math.sin(y * 1.3 + Math.sin(x * 0.09) * 1.8) > 0.82;
      const col = r < 0.012 ? '#9a8e7e' : r < 0.07 ? '#cdb57f' : r < 0.12 ? '#f4e8c8' : ripple ? '#d6bf8a' : null;
      if (col) { fg.fillStyle = col; fg.fillRect(x, y, 1, 1); }
    }
    floorFrame = canvas(tw, fd);
    const ffg = floorFrame.getContext('2d');
    fPat = caustics.map((c) => ffg.createPattern(c, 'repeat'));
    floorFog = ffg.createLinearGradient(0, 0, 0, fd);
    floorFog.addColorStop(0, 'rgba(61,132,148,0.55)');
    floorFog.addColorStop(1, 'rgba(61,132,148,0)');
    floorBig = canvas(tw * S, fd * S);
    floorBig.getContext('2d').imageSmoothingEnabled = false;

    // Sand and gravel layers pressed against the front glass.
    const sh = Math.ceil((F.h - FLOOR) / S) + 3, gravel = Math.round(sh * 0.45);
    subTex = canvas(tw, sh);
    const sg = subTex.getContext('2d');
    sg.fillStyle = '#dcc690';
    sg.fillRect(0, 0, tw, sh);
    for (let x = 0; x < tw; x++) {
      const gy = gravel + Math.round(Math.sin(x * 0.3) + rnd() * 1.5);
      sg.fillStyle = '#5e5448';
      sg.fillRect(x, gy, 1, sh - gy);
      for (let y = 2; y < gy; y++) {
        const r = rnd();
        if (r < 0.08) { sg.fillStyle = '#c4ab74'; sg.fillRect(x, y, 1, 1); } else if (r < 0.13) { sg.fillStyle = '#efe0b6'; sg.fillRect(x, y, 1, 1); }
      }
    }
    const pebbles = ['#8a8478', '#a59c8c', '#6d675e', '#b8ae9a', '#7a6a58', '#9a8a70'];
    for (let i = 0; i < tw * (sh - gravel) / 3; i++) {
      const x = Math.floor(rnd() * tw), y = gravel + Math.floor(rnd() * (sh - gravel)), s = rnd() < 0.35 ? 3 : 2;
      sg.fillStyle = pebbles[Math.floor(rnd() * pebbles.length)];
      sg.fillRect(x, y, s, s);
      sg.fillStyle = 'rgba(255,255,255,0.35)'; sg.fillRect(x, y, 1, 1);
      sg.fillStyle = 'rgba(0,0,0,0.3)'; sg.fillRect(x + s - 1, y + s - 1, 1, 1);
    }
    for (let x = 0; x < tw; x++) {
      const y0 = Math.round(1 + Math.sin(x * 0.21) * 0.6 + Math.sin(x * 0.07 + 2) * 0.8);
      sg.clearRect(x, 0, 1, y0);
      sg.fillStyle = '#f0e2b8';
      sg.fillRect(x, y0, 1, 1);
    }
    const dark = sg.createLinearGradient(0, gravel, 0, sh);
    dark.addColorStop(0, 'rgba(20,14,8,0)');
    dark.addColorStop(1, 'rgba(20,14,8,0.45)');
    sg.fillStyle = dark;
    sg.fillRect(0, gravel, tw, sh - gravel);

    // Wood grain for the stand.
    const ww = Math.ceil(W / S) + 2;
    woodTex = canvas(ww, 24);
    const wg = woodTex.getContext('2d');
    wg.fillStyle = '#8b5a36';
    wg.fillRect(0, 0, ww, 24);
    for (let y = 0; y < 24; y++) for (let x = 0; x < ww;) {
      const len = 3 + Math.floor(rnd() * 14);
      if (rnd() < 0.35) { wg.fillStyle = rnd() < 0.5 ? '#76482a' : '#a06e44'; wg.fillRect(x, y, len, 1); }
      x += len;
    }
  }

  // Per frame, at texture resolution: lay the moving caustics over the sand and the backdrop.
  function compose() {
    const f = reduceMotion ? 0 : Math.floor(t * 10) % caustics.length;
    const ox = reduceMotion ? 0 : (t * 1.2) % 64, oy = reduceMotion ? 0 : (t * 0.7) % 64;
    let g = floorFrame.getContext('2d');
    const fw = floorFrame.width, fh = floorFrame.height;
    g.globalCompositeOperation = 'copy';
    g.drawImage(floorTex, 0, 0);
    g.globalCompositeOperation = 'lighter';
    g.globalAlpha = 0.35;
    g.fillStyle = fPat[f];
    g.setTransform(1, 0, 0, 1, ox, oy);
    g.fillRect(-ox, -oy, fw, fh);
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalCompositeOperation = 'source-over';
    g.globalAlpha = 1;
    g.fillStyle = floorFog;
    g.fillRect(0, 0, fw, fh);
    floorBig.getContext('2d').drawImage(floorFrame, 0, 0, floorBig.width, floorBig.height);

    g = backFrame.getContext('2d');
    g.globalCompositeOperation = 'copy';
    g.drawImage(backTex, 0, 0);
    g.globalCompositeOperation = 'lighter';
    g.globalAlpha = 0.12;
    g.fillStyle = bPat[(f + 9) % caustics.length];
    g.setTransform(1, 0, 0, 1, -ox, oy / 2);
    g.fillRect(ox, -oy / 2, backFrame.width, backFrame.height);
    g.setTransform(1, 0, 0, 1, 0, 0);
    g.globalCompositeOperation = 'source-over';
    g.globalAlpha = 1;
  }

  function newFish(type, x, y, z, name) {
    const dir = Math.random() < 0.5 ? -1 : 1;
    const f = {
      type, x, y, z, vx: 0, vy: 0, vz: 0, tx: null, ty: 0, tz: 0, wait: 0, dir, face: dir, ang: 0,
      phase: rand(0, 6.28), wag: rand(0, 6.28), puff: 0, squish: 0, pulse: rand(0, 3),
      ox: rand(-10, 10), oy: rand(-6, 6), oz: rand(-14, 14), // spot in the school, in sprite px
      name: name || '',
    };
    clampFish(f);
    return f;
  }
  const newDecor = (type, x, z) => ({ type, x: clamp(x, 0.02, 0.98), z: clamp(z, 0.02, 0.98), phase: rand(0, 6.28), puff: rand(1, 4), open: 0 });

  function addItem(type, at) {
    if (items.length >= MAX_ITEMS) { toast('The tank is full'); return; }
    const it = SPR[type].kind === 'fish'
      ? newFish(type, rand(0.1, 0.9), rand(0.15, 0.8), rand(0.1, 0.8))
      : newDecor(type, rand(0.08, 0.92), rand(0.05, 0.95));
    if (at) {
      if (isFish(it)) it.z = 0.3;
      place(it, at);
    }
    items.push(it);
    save();
  }

  // Put an item where the pointer let go: fish keep their depth, decor lands on the sand under the pointer.
  function place(it, at) {
    if (isFish(it)) {
      const [x, y] = unproj(at.x, at.y, beh(it) === 'glass' ? 0 : it.z);
      it.x = x / F.w; it.y = y / F.h; it.tx = null;
      clampFish(it);
    } else {
      it.z = clamp(floorZ(at.y), 0.02, 0.98);
      it.x = clamp(unproj(at.x, at.y, it.z)[0] / F.w, 0.02, 0.98);
    }
  }

  function removeItem(it) {
    items = items.filter((x) => x !== it);
    if (hover === it) hover = null;
  }

  // ---- Save / load / share ----
  const r3 = (v) => Math.round(v * 1000) / 1000;
  function serialize() {
    return {
      v: 2,
      i: items.map((it) => isFish(it)
        ? (it.name ? [it.type, r3(it.x), r3(it.y), r3(it.z), it.name] : [it.type, r3(it.x), r3(it.y), r3(it.z)])
        : [it.type, r3(it.x), r3(it.z)]),
    };
  }

  // Untrusted input (share links, old saves): accept only known types and sane numbers.
  // v1 tanks were flat: fish were [type, x, y, name] and decor [type, x, d] with d = 0 at the back.
  function load(obj) {
    if (!obj || !Array.isArray(obj.i)) return false;
    const v1 = obj.v !== 2;
    const unit = (v) => (Number.isFinite(v) ? clamp(v, 0, 1) : Math.random());
    items = [];
    for (const a of obj.i.slice(0, MAX_ITEMS)) {
      if (!Array.isArray(a) || !isPlaceable(a[0])) continue;
      if (SPR[a[0]].kind === 'fish') {
        const name = a[v1 ? 3 : 4];
        items.push(newFish(a[0], unit(a[1]), unit(a[2]), v1 ? rand(0.15, 0.85) : unit(a[3]), typeof name === 'string' ? name.slice(0, NAME_MAX) : ''));
      } else {
        items.push(newDecor(a[0], unit(a[1]), v1 ? 1 - unit(a[2]) : unit(a[2])));
      }
    }
    return true;
  }

  function save() {
    if (shared) return;
    try { localStorage.setItem(KEY, JSON.stringify(serialize())); } catch { /* storage full or blocked */ }
  }

  function loadMine() {
    let ok = false;
    try { ok = load(JSON.parse(localStorage.getItem(KEY))); } catch { ok = false; }
    if (!ok) starterTank();
  }

  function starterTank() {
    items = [
      newDecor('kelp', 0.08, 0.85), newDecor('driftwood', 0.36, 0.8), newDecor('castle', 0.68, 0.92),
      newDecor('sword', 0.86, 0.6), newDecor('grass', 0.2, 0.55), newDecor('rock', 0.3, 0.3),
      newDecor('anemone', 0.52, 0.35), newDecor('chest', 0.76, 0.22), newDecor('mossball', 0.17, 0.12),
      newDecor('starfish', 0.6, 0.06),
      newFish('clown', 0.5, 0.6, 0.35), newFish('angel', 0.3, 0.35, 0.6), newFish('betta', 0.72, 0.3, 0.3),
      newFish('cory', 0.6, 1, 0.45), newFish('cory', 0.66, 1, 0.5), newFish('shrimp', 0.42, 1, 0.15),
      newFish('snail', 0.12, 0.7, 0),
      ...[0, 1, 2, 3, 4].map((i) => newFish('tetra', 0.4 + i * 0.03, 0.3 + i * 0.02, 0.5)),
    ];
  }

  const b64e = (s) => btoa(String.fromCharCode(...new TextEncoder().encode(s)))
    .replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const b64d = (s) => new TextDecoder().decode(
    Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0)));

  async function share() {
    const url = location.origin + location.pathname + '#t=' + b64e(JSON.stringify(serialize()));
    try {
      await navigator.clipboard.writeText(url);
      toast('Link copied. Send it to a friend!');
    } catch {
      window.prompt('Copy this link to share your tank:', url);
    }
  }

  function leaveShared(keep) {
    shared = false;
    history.replaceState(null, '', location.pathname);
    banner.hidden = true;
    if (keep) { save(); toast('Saved as your tank'); } else loadMine();
  }

  // ---- Simulation (positions are 0..1, speeds are px/s) ----
  function pickTarget(f) {
    const d = SPR[f.type], b = beh(f);
    const tmp = { type: f.type, x: rand(0, 1), y: f.y + rand(-0.25, 0.25), z: rand(0, 1) };
    if (b === 'bottom') tmp.y = Math.random() < 0.8 ? 1 : f.y - 0.15;
    if (b === 'hover') { tmp.x = f.x + rand(-0.12, 0.12); tmp.y = f.y + rand(-0.15, 0.15); tmp.z = f.z + rand(-0.15, 0.15); }
    const home = d.host && Math.random() < 0.7 && items.find((o) => o.type === d.host);
    if (home) {
      tmp.x = home.x + rand(-0.03, 0.03);
      tmp.z = home.z + rand(-0.04, 0.04);
      tmp.y = (floorAt(home.z) - base[home.type].h * S * 0.8) / F.h;
    }
    clampFish(tmp);
    f.tx = tmp.x; f.ty = tmp.y; f.tz = tmp.z;
    f.wait = rand(4, 9);
  }

  function nearestFood(f, settled) {
    let best = Infinity, meal = null;
    for (const p of food) {
      if (settled && p.y * F.h < floorAt(p.z) - S * 2) continue;
      const d = ((p.x - f.x) * F.w) ** 2 + ((p.y - f.y) * F.h) ** 2 + ((p.z - f.z) * D) ** 2;
      if (d < best) { best = d; meal = p; }
    }
    return meal;
  }
  const eat = (meal) => { food = food.filter((p) => p !== meal); };

  // Ease the velocity towards (target, speed), move, and face the way we're going. Returns distance left.
  function steer(f, tx, ty, tz, want, dt, yk) {
    const dx = tx - f.x * F.w, dy = ty - f.y * F.h, dz = tz - f.z * D, dist = Math.hypot(dx, dy, dz) || 1;
    const k = Math.min(1, dt * 2);
    f.vx += (dx / dist * want - f.vx) * k;
    f.vy += (dy / dist * want * yk - f.vy) * k;
    f.vz += (dz / dist * want * 0.8 - f.vz) * k;
    f.x += f.vx * dt / F.w;
    f.y += f.vy * dt / F.h;
    f.z += f.vz * dt / D;
    clampFish(f);
    if (Math.abs(f.vx) > S * 0.6) f.dir = f.vx < 0 ? -1 : 1;
    return dist;
  }

  function updateFish(f, dt) {
    const d = SPR[f.type], b = beh(f), cruise = d.speed * S;
    if (b === 'jelly') return drift(f, dt, cruise);
    if (b === 'glass') return creep(f, dt, cruise);
    const meal = nearestFood(f, b === 'crawl');
    if (b === 'crawl') return walk(f, dt, cruise, meal);
    let tx, ty, tz, want;
    if (meal) {
      tx = meal.x * F.w; ty = meal.y * F.h; tz = meal.z * D; want = cruise * 1.8;
    } else {
      const lead = b === 'school' ? items.find((o) => o.type === f.type && !(o === drag?.item && drag.moved)) : null;
      if (lead && lead !== f) {
        tx = lead.x * F.w + f.ox * S; ty = lead.y * F.h + f.oy * S; tz = lead.z * D + f.oz * S;
        want = cruise * clamp(Math.hypot(tx - f.x * F.w, ty - f.y * F.h, tz - f.z * D) / (S * 10), 0.2, 1.5);
      } else {
        f.wait -= dt;
        if (f.tx === null || f.wait < 0 || Math.hypot((f.tx - f.x) * F.w, (f.ty - f.y) * F.h, (f.tz - f.z) * D) < S * 3) pickTarget(f);
        tx = f.tx * F.w; ty = f.ty * F.h; tz = f.tz * D;
        want = cruise * clamp(Math.hypot(tx - f.x * F.w, ty - f.y * F.h, tz - f.z * D) / (S * 10), 0.25, 1);
      }
    }
    const dist = steer(f, tx, ty, tz, want, dt, b === 'hover' ? 1 : 0.7);
    if (meal && dist < S * 3) eat(meal);
  }

  // Shrimp: wander over the sand, and go for food once it has sunk.
  function walk(f, dt, sp, meal) {
    f.wait -= dt;
    if (!meal && (f.tx === null || f.wait < 0)) { f.tx = f.x + rand(-0.2, 0.2); f.tz = f.z + rand(-0.25, 0.25); f.wait = rand(3, 8); }
    const tx = meal ? meal.x : f.tx, tz = meal ? meal.z : f.tz;
    const dx = (tx - f.x) * F.w, dz = (tz - f.z) * D, dist = Math.hypot(dx, dz);
    const v = dist > S ? sp * (meal ? 1.5 : 1) : 0;
    f.vx = dist ? dx / dist * v : 0;
    f.vz = dist ? dz / dist * v : 0;
    f.vy = 0;
    f.x += f.vx * dt / F.w;
    f.z += f.vz * dt / D;
    f.y = 1;
    clampFish(f); // stands it on the sand
    if (Math.abs(f.vx) > S * 0.3) f.dir = f.vx < 0 ? -1 : 1;
    if (meal && dist < S * 2) eat(meal);
  }

  // Snail: creeps over the inside of the front glass, turning to face where it's going.
  function creep(f, dt, sp) {
    f.wait -= dt;
    if (f.tx === null || f.wait < 0 || Math.hypot((f.tx - f.x) * F.w, (f.ty - f.y) * F.h) < S) {
      f.tx = rand(0.05, 0.95); f.ty = rand(0.1, 0.95); f.wait = rand(15, 30);
    }
    const dx = (f.tx - f.x) * F.w, dy = (f.ty - f.y) * F.h, dist = Math.hypot(dx, dy) || 1;
    f.vx = dx / dist * sp;
    f.vy = dy / dist * sp;
    f.x += f.vx * dt / F.w;
    f.y += f.vy * dt / F.h;
    clampFish(f);
    f.dir = f.vx < 0 ? -1 : 1;
    f.ang += (Math.atan2(f.vy, Math.abs(f.vx)) - f.ang) * Math.min(1, dt * 2);
  }

  // Jellyfish: a pulse pushes it up, then it sinks and drifts.
  function drift(f, dt, sp) {
    if ((f.pulse -= dt) < 0) {
      f.pulse = rand(2, 3.5);
      f.vy = -sp * 5; f.vx += rand(-1, 1) * sp; f.vz += rand(-1, 1) * sp;
      f.squish = 1;
    }
    f.squish = Math.max(0, f.squish - dt * 2);
    f.vy = Math.min(f.vy + sp * 4 * dt, sp * 0.8);
    f.vx *= 1 - Math.min(1, dt * 0.4);
    f.vz *= 1 - Math.min(1, dt * 0.4);
    f.x += f.vx * dt / F.w;
    f.y += f.vy * dt / F.h;
    f.z += f.vz * dt / D;
    const { x, y, z } = f;
    clampFish(f);
    if (f.x !== x) f.vx = -f.vx;
    if (f.z !== z) f.vz = -f.vz;
    if (f.y > y) f.vy = Math.abs(f.vy) * 0.3; // bumped the surface
  }

  function spawnFood(px, py) {
    const z = rand(0.12, 0.5), [wx, wy] = unproj(px, py, z);
    for (let i = 0; i < 4 && food.length < 40; i++) {
      const fz = clamp(z + rand(-0.05, 0.05), 0, 1);
      food.push({
        k: 'food', z: fz, age: 0, seed: rand(0, 6.28),
        x: clamp((wx + rand(-1, 1) * S * 5) / F.w, 0.02, 0.98),
        y: clamp((wy + rand(-1, 1) * S * 2) / F.h, WY / F.h, floorAt(fz) / F.h),
      });
    }
    ripples.push({ x: clamp(wx / F.w, 0, 1), z, age: 0 });
    // Puffers right next to the tap get a fright.
    for (const f of items) {
      if (!SPR[f.type].puff) continue;
      const r = screenRect(f);
      if (Math.hypot(r.x + r.w / 2 - px, r.y + r.h / 2 - py) < 90 * DPR) f.puff = 2.5;
    }
  }

  function bubble(x, y, z) {
    if (bubbles.length > 150) return;
    const r = Math.random();
    bubbles.push({
      k: 'bub', x, y, z: clamp(z + rand(-0.02, 0.02), 0, 1), vy: rand(10, 16) * S, ph: rand(0, 6.28),
      kind: r < 0.35 ? 'bubble1' : r < 0.7 ? 'bubble3' : r < 0.92 ? 'bubble4' : 'bubble6',
    });
  }

  function update(dt) {
    t += dt;
    if (!reduceMotion) {
      const k = Math.min(1, dt * 1.5);
      look.x += (look.tx + Math.sin(t * 0.13) * 0.3 - look.x) * k;
      look.y += (look.ty + Math.sin(t * 0.09 + 1) * 0.2 - look.y) * k;
    }
    aim();
    for (const it of items) {
      if (it === drag?.item && drag.moved) continue;
      if (isFish(it)) {
        updateFish(it, dt);
        it.face += clamp(it.dir - it.face, -dt * 6, dt * 6);
        it.wag += dt * (5 + 8 * Math.min(1.5, Math.hypot(it.vx, it.vy, it.vz) / (SPR[it.type].speed * S)));
        it.puff = Math.max(0, it.puff - dt);
      } else {
        const d = SPR[it.type];
        it.open = Math.max(0, it.open - dt);
        if (d.bubbles && (it.puff -= dt) < 0) {
          it.puff = rand(3, 7);
          it.open = 1.6;
          const top = floorAt(it.z) - base[it.type].h * S * 0.75;
          for (let i = 0; i < 5; i++) bubble(it.x + rand(-1, 1) * S / F.w, (top - i * S * 3) / F.h, it.z);
        }
      }
    }
    for (const p of food) {
      p.age += dt;
      if (p.y * F.h < floorAt(p.z) - S) { p.y += S * 5 * dt / F.h; p.x += Math.sin(p.age * 3 + p.seed) * S * 2 * dt / F.w; }
    }
    food = food.filter((p) => p.age < 25);
    if ((stoneTimer -= dt) < 0) {
      stoneTimer = rand(0.15, 0.4);
      bubble(STONE.x + rand(-1, 1) * S / F.w, (floorAt(STONE.z) - S * 2) / F.h, STONE.z);
    }
    for (const b of bubbles) {
      b.y -= b.vy * dt / F.h;
      b.x += Math.sin(t * 3 + b.ph) * S * 2 * dt / F.w;
      if (b.y * F.h < WY) { b.dead = true; if (ripples.length < 30) ripples.push({ x: b.x, z: b.z, age: 0 }); }
    }
    bubbles = bubbles.filter((b) => !b.dead);
    for (const r of ripples) r.age += dt;
    ripples = ripples.filter((r) => r.age < 0.9);
    for (const m of motes) {
      m.x = (m.x + Math.sin(t * 0.3 + m.ph) * 0.003 * dt + 1) % 1;
      m.y += (0.2 + Math.sin(t * 0.4 + m.ph) * 0.5) * 0.01 * dt;
      if (m.y > 1) { m.y = 0; m.x = Math.random(); }
    }
  }

  // ---- Drawing ----
  function poly(pts) {
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
    ctx.closePath();
    ctx.fill();
  }

  // Draw a pre-scaled sprite a row at a time, each row nudged sideways by off(row) sprite px.
  function drawRows(img, x, y, off) {
    for (let j = 0, n = img.height / S; j < n; j++) {
      ctx.drawImage(img, 0, j * S, img.width, S, x + off(j) * S, y + j * S, img.width, S + 1);
    }
  }

  function drawStand() {
    const pad = S * 5, T = S * 3, zf = -0.05, zb = 1.05;
    ctx.fillStyle = '#a8764c';
    poly([proj(-pad, F.h, zf), proj(F.w + pad, F.h, zf), proj(F.w + pad, F.h, zb), proj(-pad, F.h, zb)]);
    const a = proj(-pad, F.h, zf), b = proj(F.w + pad, F.h + T, zf), fw = b[0] - a[0];
    const ins = S * 3, cw = fw - ins * 2, cy = b[1];
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(woodTex, 0, 0, Math.ceil(fw / S), 3, a[0], a[1], fw, cy - a[1]);
    ctx.drawImage(woodTex, 0, 3, Math.ceil(cw / S), 21, a[0] + ins, cy, cw, Math.max(S * 21, H - cy));
    ctx.imageSmoothingEnabled = true;
    ctx.fillStyle = 'rgba(255,225,180,0.4)';
    ctx.fillRect(a[0], a[1], fw, Math.max(1, S / 2));
    ctx.fillStyle = 'rgba(40,20,8,0.35)';
    ctx.fillRect(a[0] + ins, cy, cw, H - cy);
    ctx.fillStyle = 'rgba(20,10,4,0.5)';
    ctx.fillRect(a[0] + ins, cy, cw, S);                        // shadow under the top
    ctx.fillRect(a[0] + ins + cw / 2 - S / 4, cy, Math.max(1, S / 2), H - cy); // door seam
    ctx.fillStyle = '#d8b070';
    for (const x of [a[0] + ins + cw / 2 - S * 2.5, a[0] + ins + cw / 2 + S * 1.5]) ctx.fillRect(x, cy + S * 4, S, S * 2);
    // the tank's shadow on the stand, just in front of the glass
    const s0 = proj(0, F.h, 0), s1 = proj(0, F.h, zf), gr = ctx.createLinearGradient(0, s0[1], 0, s1[1]);
    gr.addColorStop(0, 'rgba(30,16,6,0.45)');
    gr.addColorStop(1, 'rgba(30,16,6,0)');
    ctx.fillStyle = gr;
    ctx.fillRect(s0[0] - S * 2, s0[1], F.w * s0[2] + S * 4, s1[1] - s0[1]);
  }

  function drawBack() {
    const [bx, by, s] = proj(0, 0, 1), bw = F.w * s, bh = F.h * s, N = 28;
    const tw = backFrame.width, th = backFrame.height;
    for (let i = 0; i < N; i++) {
      const off = reduceMotion ? 0 : Math.sin(t * 1.1 + i * 0.6) * S * 0.4;
      ctx.drawImage(backFrame, 0, i * th / N, tw, th / N, bx + off, by + i * bh / N, bw, bh / N + 1);
    }
  }

  // The insides of the two side panes.
  function drawSides() {
    for (const x of [0, F.w]) {
      const a = proj(x, 0, 0), b = proj(x, 0, 1);
      const gr = ctx.createLinearGradient(a[0], 0, b[0], 0);
      gr.addColorStop(0, 'rgba(200,245,236,0.24)');
      gr.addColorStop(1, 'rgba(200,245,236,0.05)');
      ctx.fillStyle = gr;
      poly([a, b, proj(x, floorAt(1), 1), proj(x, FLOOR, 0)]);
    }
  }

  // Sand: one strip per texture row, each scaled for its depth.
  function drawFloor() {
    const rows = floorFrame.height, bw = floorBig.width;
    for (let i = 0; i < rows; i++) {
      const z0 = 1 - i / rows, z1 = 1 - (i + 1) / rows;
      const a = proj(0, floorAt(z0), z0), b = proj(F.w, floorAt(z0), z0);
      const c = proj(0, floorAt(z1), z1), d = proj(F.w, floorAt(z1), z1);
      const xl = (a[0] + c[0]) / 2, xr = (b[0] + d[0]) / 2;
      ctx.drawImage(floorBig, 0, i * S, bw, S, xl, a[1], xr - xl, c[1] - a[1] + 0.75);
    }
  }

  // Glass seams at the back corners and along the top of the side panes.
  function drawBackEdges() {
    const tl = proj(0, 0, 1), tr = proj(F.w, 0, 1), bl = proj(0, floorAt(1), 1), br = proj(F.w, floorAt(1), 1);
    const lines = [[tl, bl], [tr, br], [tl, tr], [proj(0, 0, 0), tl], [proj(F.w, 0, 0), tr]];
    for (const [col, w] of [['rgba(16,40,44,0.45)', S * 0.7], ['rgba(210,250,242,0.45)', Math.max(1, S * 0.3)]]) {
      ctx.strokeStyle = col;
      ctx.lineWidth = w;
      ctx.beginPath();
      for (const [p, q] of lines) { ctx.moveTo(p[0], p[1]); ctx.lineTo(q[0], q[1]); }
      ctx.stroke();
    }
  }

  // Shafts of lamp light, each at its own depth so they shift with parallax.
  function drawRays() {
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (const [rx, z, rw] of RAYS) {
      const a = reduceMotion ? 0.06 : 0.035 + 0.04 * (0.5 + 0.5 * Math.sin(t * 0.5 + rx * 20));
      const sway = reduceMotion ? 0 : Math.sin(t * 0.2 + rx * 9) * F.w * 0.02;
      const x0 = rx * F.w + sway, w = rw * F.w, lean = F.h * 0.22, yb = floorAt(z);
      const p = [proj(x0, WY, z), proj(x0 + w, WY, z), proj(x0 + w * 1.6 + lean, yb, z), proj(x0 - w * 0.3 + lean, yb, z)];
      const gr = ctx.createLinearGradient(0, p[0][1], 0, p[2][1]);
      gr.addColorStop(0, `rgba(255,250,225,${a})`);
      gr.addColorStop(1, 'rgba(255,250,225,0)');
      ctx.fillStyle = gr;
      poly(p);
    }
    ctx.restore();
  }

  function drawShadows() {
    const squash = Math.min(0.3, flat(floorAt(0.5), 0.5)); // sprites are side-on, so keep shadows flat
    ctx.fillStyle = 'rgb(8,36,44)';
    for (const it of items) {
      if ((it === drag?.item && drag.moved) || beh(it) === 'glass') continue;
      const fish = isFish(it), fy = floorAt(it.z), [x, y, s] = proj(it.x * F.w, fy, it.z);
      const k = fish ? 1 - clamp((fy - it.y * F.h) / (F.h * 0.7), 0, 1) : 1;
      const rx = base[it.type].w * S * s * (fish ? 0.35 : 0.48) * (1.4 - 0.4 * k);
      ctx.globalAlpha = (fish ? 0.22 : 0.3) * k;
      ctx.beginPath();
      ctx.ellipse(x, y, rx, Math.max(1, rx * squash), 0, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
  }

  function drawMotes(far) {
    ctx.fillStyle = '#f0fff8';
    for (const m of motes) {
      if ((m.z > 0.5) !== far) continue;
      const [x, y, s] = proj(m.x * F.w, WY + m.y * (floorAt(m.z) - WY), m.z), k = Math.max(1, S * s * 0.5);
      ctx.globalAlpha = 0.12 + 0.3 * (1 - m.z);
      ctx.fillRect(x, y, k, k);
    }
    ctx.globalAlpha = 1;
  }

  function drawFish(f) {
    const d = SPR[f.type], b = beh(f), img = spr(f.type, fogLv(f.z)), bw = img.width, bh = img.height;
    let [x, y, s] = proj(f.x * F.w, f.y * F.h, f.z);
    if (!reduceMotion && b !== 'crawl' && b !== 'glass') y += Math.sin(t * 2.2 + f.phase) * S * 0.6 * s;
    let kx = s, ky = s;
    if (f.puff) { const p = 1 + 0.4 * clamp(Math.min(f.puff / 0.5, (2.5 - f.puff) / 0.15), 0, 1); kx *= p; ky *= p; }
    if (b === 'jelly') { kx *= 1 + 0.1 * f.squish; ky *= 1 - 0.14 * f.squish; }
    ctx.save();
    ctx.translate(x, y);
    // Turning around squashes the sprite through edge-on, like a fish turning in 3D.
    ctx.scale(Math.abs(f.face) < 0.15 ? Math.sign(f.face || 1) * 0.15 : f.face, 1);
    if (f.ang) ctx.rotate(f.ang);
    ctx.scale(kx, ky);
    const x0 = -bw / 2, y0 = -bh / 2;
    if (b === 'jelly' && !reduceMotion) {
      const n = bh / S;
      drawRows(img, x0, y0, (j) => (j < d.bell ? 0 : Math.round(Math.sin(t * 2.4 + f.phase - j * 0.55) * (j - d.bell) / (n - d.bell) * 1.5)));
    } else if (d.tail && !reduceMotion) {
      const tc = Math.round(base[f.type].w * d.tail);
      for (let c = 0; c < tc; c++) {
        const off = Math.round(Math.sin(f.wag - c * 0.8) * (1 - c / tc) * 1.2) * S;
        ctx.drawImage(img, c * S, 0, S, bh, x0 + c * S, y0 + off, S + 1, bh);
      }
      ctx.drawImage(img, tc * S, 0, bw - tc * S, bh, x0 + tc * S, y0, bw - tc * S, bh);
    } else {
      ctx.drawImage(img, x0, y0);
    }
    ctx.restore();
  }

  function drawDecor(it) {
    const d = SPR[it.type], img = spr(it.open > 0 && d.open ? d.open : it.type, fogLv(it.z));
    const [x, y, s] = proj(it.x * F.w, floorAt(it.z) + S, it.z); // sunk a pixel into the sand
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(s, s);
    const x0 = -img.width / 2, y0 = -img.height;
    if (d.sway && !reduceMotion) {
      const n = img.height / S;
      drawRows(img, x0, y0, (j) => Math.round(Math.sin(t * 1.4 + it.phase + j * 0.28) * d.sway * (1 - j / n)));
    } else {
      ctx.drawImage(img, x0, y0);
    }
    ctx.restore();
  }

  function drawFood(p) {
    const [x, y, s] = proj(p.x * F.w, p.y * F.h, p.z), k = Math.max(1, S * s);
    ctx.fillStyle = '#7a4a22';
    ctx.fillRect(x, y, k * 1.5, k);
    ctx.fillStyle = '#c8873e';
    ctx.fillRect(x, y, k * 0.75, k * 0.5);
  }

  function drawBubble(b) {
    const img = spr(b.kind, 0), [x, y, s] = proj(b.x * F.w, b.y * F.h, b.z), w = img.width * s, h = img.height * s;
    ctx.drawImage(img, x - w / 2, y - h / 2, w, h);
  }

  function drawStone() {
    const z = STONE.z, X = STONE.x * F.w, img = spr('airstone', fogLv(z));
    const [x, y, s] = proj(X, floorAt(z) + S, z), w = img.width * s, h = img.height * s;
    const top = proj(X + S * 2, -S * 3, z);
    ctx.fillStyle = 'rgba(28,46,48,0.55)';  // air line, up the corner and over the rim
    ctx.fillRect(top[0], top[1], Math.max(1, S * 0.8 * s), y - h - top[1]);
    ctx.drawImage(img, x - w / 2, y - h, w, h);
  }

  // The underside of the water surface, with glints and rings where bubbles popped.
  function drawSurface() {
    const a = proj(0, WY, 0), c = proj(F.w, WY, 1);
    const gr = ctx.createLinearGradient(0, a[1], 0, c[1]);
    gr.addColorStop(0, 'rgba(232,252,248,0.7)');
    gr.addColorStop(1, 'rgba(170,226,220,0.3)');
    ctx.fillStyle = gr;
    poly([a, proj(F.w, WY, 0), c, proj(0, WY, 1)]);
    ctx.fillStyle = 'rgba(255,255,255,0.55)';
    const step = S * 3;
    for (let i = 0; i < 8; i++) {
      const z = (i + 0.5) / 8, s = sc(z);
      for (let x = (i * 7) % step; x < F.w; x += step) {
        const v = Math.sin(x / S * 0.21 + t * 1.7 + i * 1.9) + Math.sin(x / S * 0.05 - t * 0.6 + i);
        if (v > 1.25) { const p = proj(x, WY, z); ctx.fillRect(p[0], p[1], step * s, Math.max(1, S * s * 0.5)); }
      }
    }
    const squash = flat(WY, 0.5);
    for (const r of ripples) {
      const [x, y, s] = proj(r.x * F.w, WY, r.z), k = r.age / 0.9, rx = (2 + k * 10) * S * s;
      ctx.strokeStyle = `rgba(255,255,255,${0.7 * (1 - k)})`;
      ctx.lineWidth = Math.max(1, S * 0.4 * s);
      ctx.beginPath();
      ctx.ellipse(x, y, rx, Math.max(1, rx * squash), 0, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  // The strip of air above the water, and the bright meniscus line along the front glass.
  function drawAir() {
    ctx.fillStyle = airCol;
    ctx.globalAlpha = 0.82;
    ctx.fillRect(F.l, F.t, F.w, WY);
    ctx.globalAlpha = 1;
    ctx.fillStyle = 'rgba(190,236,228,0.35)';
    ctx.fillRect(F.l, F.t, F.w, WY);
    const k = Math.max(1, Math.round(S / 2));
    ctx.fillStyle = 'rgba(255,255,255,0.85)';
    for (let x = 0; x < F.w; x += S) {
      const o = reduceMotion ? 0 : Math.round(Math.sin(x / S * 0.3 + t * 2) * 0.6);
      ctx.fillRect(F.l + x, F.t + WY - k + o * k, S, k);
    }
    ctx.fillStyle = 'rgba(30,80,90,0.25)';
    ctx.fillRect(F.l, F.t + WY, F.w, k);
  }

  function drawSubstrate() {
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(subTex, F.l, F.t + FLOOR - S * 3, subTex.width * S, subTex.height * S);
    ctx.imageSmoothingEnabled = true;
  }

  // Reflections on the front pane (sliding a little against the parallax) and greener, thicker-looking edges.
  function drawGlass() {
    const shift = (VP.x - vp0.x) * -0.3;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (const [x, w, a] of [[0.1, 0.13, 0.06], [0.27, 0.025, 0.08], [0.74, 0.06, 0.04]]) {
      const x0 = F.l + F.w * x + shift, ww = F.w * w, lean = F.h * 0.35;
      const gr = ctx.createLinearGradient(0, F.t, 0, F.t + F.h);
      gr.addColorStop(0, `rgba(255,255,255,${a})`);
      gr.addColorStop(0.7, `rgba(255,255,255,${a * 0.3})`);
      gr.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = gr;
      poly([[x0 + lean, F.t], [x0 + lean + ww, F.t], [x0 + ww, F.t + F.h], [x0, F.t + F.h]]);
    }
    ctx.restore();
    const e = S * 10;
    for (const [x, dir] of [[F.l, 1], [F.l + F.w, -1]]) {
      const gr = ctx.createLinearGradient(x, 0, x + dir * e, 0);
      gr.addColorStop(0, 'rgba(120,200,185,0.35)');
      gr.addColorStop(1, 'rgba(120,200,185,0)');
      ctx.fillStyle = gr;
      ctx.fillRect(dir > 0 ? x : x - e, F.t, e, F.h);
    }
  }

  // LED bar sitting on the side panes. We look at it from below, so we see its glowing underside.
  function drawLamp() {
    const x0 = F.w * 0.03, x1 = F.w * 0.97, z0 = 0.08, z1 = 0.26, zm = 0.17, yt = -S * 6, yb = -S * 3.5;
    ctx.fillStyle = '#2b2f34';
    for (const x of [x0 + S * 2, x1 - S * 3]) {
      const p = proj(x, yb, zm), q = proj(x, 0, zm);
      ctx.fillRect(p[0], p[1], S * p[2], q[1] - p[1]);
    }
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    const g0 = proj(x0, yb, zm), g1 = proj(x0, WY, zm);
    const gr = ctx.createLinearGradient(0, g0[1], 0, g1[1]);
    gr.addColorStop(0, 'rgba(255,244,210,0.28)');
    gr.addColorStop(1, 'rgba(255,244,210,0.04)');
    ctx.fillStyle = gr;
    poly([g0, proj(x1, yb, zm), proj(x1, WY, zm), g1]);
    ctx.restore();
    ctx.fillStyle = '#1e2125';
    for (const x of [x0, x1]) poly([proj(x, yt, z0), proj(x, yt, z1), proj(x, yb, z1), proj(x, yb, z0)]);
    ctx.fillStyle = '#fff3d0';
    poly([proj(x0, yb, z0), proj(x1, yb, z0), proj(x1, yb, z1), proj(x0, yb, z1)]);
    const f = [proj(x0, yt, z0), proj(x1, yt, z0), proj(x1, yb, z0), proj(x0, yb, z0)];
    ctx.fillStyle = '#2b2f34';
    poly(f);
    ctx.fillStyle = '#4a5159';
    ctx.fillRect(f[0][0], f[0][1], f[1][0] - f[0][0], Math.max(1, S / 2));
  }

  // The glass box itself: corner edges, silicone seams, the top edge, and a black base trim.
  function drawFrame() {
    const g = Math.max(2, Math.round(S * 1.25)), k = Math.max(1, Math.round(S / 2));
    const L = F.l, R = F.l + F.w, T = F.t, B = F.t + F.h;
    ctx.fillStyle = 'rgba(150,214,202,0.9)';
    ctx.fillRect(L - g, T, g, F.h);
    ctx.fillRect(R, T, g, F.h);
    ctx.fillStyle = 'rgba(255,255,255,0.75)';
    ctx.fillRect(L - g, T, k, F.h);
    ctx.fillRect(R + g - k, T, k, F.h);
    ctx.fillStyle = 'rgba(16,28,30,0.7)';
    ctx.fillRect(L, T, k, F.h);
    ctx.fillRect(R - k, T, k, F.h);
    ctx.fillStyle = 'rgba(205,245,236,0.95)';
    ctx.fillRect(L - g, T - k, F.w + g * 2, k);
    ctx.fillStyle = '#1c2023';
    ctx.fillRect(L - g - k, B - S * 2, F.w + (g + k) * 2, S * 2 + k);
    ctx.fillStyle = '#3c444b';
    ctx.fillRect(L - g - k, B - S * 2, F.w + (g + k) * 2, k);
  }

  function screenRect(it) {
    const b = base[it.type];
    const [x, y, s] = isFish(it) ? proj(it.x * F.w, it.y * F.h, it.z) : proj(it.x * F.w, floorAt(it.z) + S, it.z);
    const w = b.w * S * s, h = b.h * S * s;
    return { x: x - w / 2, y: isFish(it) ? y - h / 2 : y - h, w, h, s };
  }

  function drawLabel(f) {
    const text = f.name || SPR[f.type].name, r = screenRect(f), u = DPR;
    ctx.font = `600 ${13 * u}px Literata, Georgia, serif`;
    const w = ctx.measureText(text).width + 14 * u, h = 22 * u;
    const x = clamp(r.x + r.w / 2 - w / 2, 4 * u, W - w - 4 * u), y = Math.max(4 * u, r.y - h - 6 * u);
    ctx.fillStyle = 'rgba(250,246,236,0.92)';
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, h / 2);
    ctx.fill();
    ctx.fillStyle = '#2e2922';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x + 7 * u, y + h / 2 + 0.5 * u);
  }

  function draw() {
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, W, H);
    ctx.imageSmoothingEnabled = true;
    compose();
    drawStand();

    ctx.save();
    ctx.beginPath();
    ctx.rect(F.l, F.t, F.w, F.h);
    ctx.clip();
    ctx.fillStyle = waterGrad;
    ctx.fillRect(F.l, F.t, F.w, F.h);
    drawBack();
    drawSides();
    drawFloor();
    drawBackEdges();
    drawRays();
    drawShadows();
    drawMotes(true);
    const list = [...items, ...food, ...bubbles, STONE].sort((a, b) => b.z - a.z); // far to near
    for (const o of list) {
      if (o.type) { if (!(o === drag?.item && drag.moved)) (isFish(o) ? drawFish : drawDecor)(o); }
      else if (o.k === 'food') drawFood(o);
      else if (o.k === 'bub') drawBubble(o);
      else drawStone();
    }
    drawMotes(false);
    drawSurface();
    drawAir();
    drawSubstrate();
    drawGlass();
    ctx.restore();

    drawLamp();
    drawFrame();
    if (hover && items.includes(hover) && !drag) drawLabel(hover);
    if (!items.length) {
      ctx.font = `italic ${18 * DPR}px Literata, Georgia, serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = 'rgba(255,255,255,0.9)';
      ctx.fillText('Drag fish and plants in from below', F.l + F.w / 2, F.t + F.h * 0.4);
      ctx.textAlign = 'start';
    }
  }

  let last = performance.now();
  function frame(now) {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    update(dt);
    draw();
    requestAnimationFrame(frame);
  }

  // ---- Hit testing (per pixel, nearest first, so you can grab a fish through a gap in the kelp) ----
  function hitTest(px, py) {
    for (const it of items.slice().sort((a, b) => a.z - b.z)) {
      const r = screenRect(it), b = base[it.type], k = S * r.s;
      if (px < r.x - k || py < r.y - k || px > r.x + r.w + k || py > r.y + r.h + k) continue;
      let sx = Math.floor((px - r.x) / k);
      const sy = Math.floor((py - r.y) / k);
      if (isFish(it) && it.face < 0) sx = b.w - 1 - sx;
      for (let oy = -1; oy <= 1; oy++) for (let ox = -1; ox <= 1; ox++) {
        const x = sx + ox, y = sy + oy;
        if (x >= 0 && y >= 0 && x < b.w && y < b.h && b.mask[y * b.w + x]) return it;
      }
    }
    return null;
  }

  // ---- Dragging: from the tray (new item) or inside the tank (move / drag out to remove) ----
  let drag = null;
  let suppressClick = false;

  const local = (e) => {
    const r = cv.getBoundingClientRect();
    return { x: (e.clientX - r.left) * DPR, y: (e.clientY - r.top) * DPR };
  };
  const inRect = (r, e) => e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
  const anchor = (it) => (isFish(it) ? proj(it.x * F.w, it.y * F.h, it.z) : proj(it.x * F.w, floorAt(it.z) + S, it.z));

  // The ghost is the sprite at the size it has at its depth; offsets are kept in device px.
  function startGhost(type, flip, s) {
    const b = base[type], w = b.w * S * s / DPR, h = b.h * S * s / DPR;
    ghost.width = b.w;
    ghost.height = b.h;
    gctx.clearRect(0, 0, b.w, b.h);
    gctx.drawImage(b.c, 0, 0);
    ghost.style.width = w + 'px';
    ghost.style.height = h + 'px';
    ghost.style.display = 'block';
    drag.ax = -w / 2;
    drag.ay = SPR[type].kind === 'fish' ? -h / 2 : -h;
    drag.flip = flip ? ' scaleX(-1)' : '';
  }
  const moveGhost = (e) => {
    ghost.style.transform = `translate(${e.clientX + drag.ox / DPR + drag.ax}px, ${e.clientY + drag.oy / DPR + drag.ay}px)${drag.flip}`;
  };

  tray.addEventListener('pointerdown', (e) => {
    const btn = e.target.closest('[data-type]');
    if (!btn || e.button > 0) return;
    const type = btn.dataset.type;
    drag = { type, fromTray: true, sx: e.clientX, sy: e.clientY, ox: 0, oy: 0, s: sc(SPR[type].kind === 'fish' ? 0.3 : 0.4), moved: false };
  });

  // Click (or Enter/Space) on a tray item drops it somewhere random: the keyboard path.
  tray.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-type]');
    if (!btn) return;
    if (suppressClick) { suppressClick = false; return; }
    addItem(btn.dataset.type);
  });

  cv.addEventListener('pointerdown', (e) => {
    if (e.button > 0) return;
    const p = local(e), it = hitTest(p.x, p.y);
    let ox = 0, oy = 0, s = 1;
    if (it) {
      const a = anchor(it);
      ox = a[0] - p.x; oy = a[1] - p.y; s = a[2];
    }
    drag = { type: it?.type, item: it, canvas: true, sx: e.clientX, sy: e.clientY, px: p.x, py: p.y, ox, oy, s, moved: false };
    cv.setPointerCapture(e.pointerId);
  });

  window.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'mouse') {
      look.tx = (e.clientX / innerWidth) * 2 - 1;
      look.ty = (e.clientY / innerHeight) * 2 - 1;
    }
    if (!drag) {
      if (e.target === cv && e.pointerType === 'mouse') {
        const p = local(e), it = hitTest(p.x, p.y);
        hover = it && isFish(it) ? it : null;
        cv.style.cursor = it ? 'grab' : 'default';
      }
      return;
    }
    if (!drag.type) return; // pressed on empty water: that's a feed tap, not a drag
    if (!drag.moved) {
      if (Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) < 6) return;
      drag.moved = true;
      startGhost(drag.type, drag.item && isFish(drag.item) && drag.item.face < 0, drag.s);
      if (drag.item) tray.classList.add('removing');
      document.body.style.cursor = 'grabbing';
    }
    moveGhost(e);
  });

  window.addEventListener('pointerup', (e) => {
    if (!drag) return;
    const d = drag;
    endDrag();
    if (!d.moved) {
      if (d.canvas && d.item && isFish(d.item)) openRename(d.item);
      else if (d.canvas && !d.item) spawnFood(d.px, d.py);
      return; // tray taps are handled by the click listener
    }
    if (d.fromTray) {
      // A drag that ends back on its button would also fire a click; swallow just that one.
      suppressClick = true;
      setTimeout(() => { suppressClick = false; });
    }
    const p = local(e);
    const at = { x: p.x + d.ox, y: p.y + d.oy };
    const overTank = inRect(cv.getBoundingClientRect(), e);
    if (d.item) {
      if (!overTank || inRect(tray.getBoundingClientRect(), e)) {
        removeItem(d.item);
        toast(`${d.item.name || SPR[d.item.type].name} removed`);
      } else {
        place(d.item, at);
      }
      save();
    } else if (overTank) {
      addItem(d.type, at);
    }
  });

  window.addEventListener('pointercancel', endDrag);

  function endDrag() {
    drag = null;
    ghost.style.display = 'none';
    tray.classList.remove('removing');
    document.body.style.cursor = '';
  }

  cv.addEventListener('pointerleave', () => { if (!drag) hover = null; });

  // ---- Rename dialog ----
  let renaming = null;
  function openRename(f) {
    renaming = f;
    dlg.querySelector('[data-species]').textContent = SPR[f.type].name.toLowerCase();
    dlgInput.value = f.name;
    dlg.returnValue = '';
    dlg.showModal();
    dlgInput.select();
  }
  dlg.querySelector('[data-cancel]').addEventListener('click', () => dlg.close('cancel'));
  dlg.addEventListener('close', () => {
    if (dlg.returnValue === 'ok' && renaming && items.includes(renaming)) {
      renaming.name = dlgInput.value.trim().slice(0, NAME_MAX);
      save();
    }
    renaming = null;
  });

  // ---- Tray: buttons built from the sprite list, a tab per group ----
  for (const [id, d] of Object.entries(SPR)) {
    if (d.kind !== 'fish' && d.kind !== 'decor') continue;
    const b = base[id];
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'aq-item';
    btn.dataset.type = id;
    btn.setAttribute('aria-label', `Add ${d.name.toLowerCase()}`);
    const thumb = document.createElement('canvas');
    thumb.width = b.w; thumb.height = b.h;
    thumb.getContext('2d').drawImage(b.c, 0, 0);
    const k = Math.max(1, Math.floor(Math.min(48 / b.w, 34 / b.h) * 2) / 2);
    thumb.style.width = b.w * k + 'px';
    thumb.style.height = b.h * k + 'px';
    const label = document.createElement('span');
    label.textContent = d.name;
    btn.append(thumb, label);
    tray.querySelector(`[data-group="${d.kind}"]`).append(btn);
  }
  const tabs = tray.querySelectorAll('[data-tab]'), groups = tray.querySelectorAll('[data-group]');
  for (const tab of tabs) {
    tab.addEventListener('click', () => {
      for (const x of tabs) x.setAttribute('aria-pressed', String(x === tab));
      for (const g of groups) g.hidden = g.dataset.group !== tab.dataset.tab;
    });
  }
  // A mouse wheel scrolls the item strip sideways.
  for (const g of groups) {
    g.addEventListener('wheel', (e) => {
      if (Math.abs(e.deltaY) <= Math.abs(e.deltaX) || g.scrollWidth <= g.clientWidth) return;
      g.scrollLeft += e.deltaY;
      e.preventDefault();
    }, { passive: false });
  }

  $('aq-share').addEventListener('click', share);
  $('aq-clear').addEventListener('click', () => {
    if (items.length && window.confirm('Empty the whole tank?')) { items = []; food = []; save(); }
  });
  banner.querySelector('[data-keep]').addEventListener('click', () => leaveShared(true));
  banner.querySelector('[data-mine]').addEventListener('click', () => leaveShared(false));

  let toastTimer = 0;
  function toast(msg) {
    toastEl.textContent = msg;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2200);
  }

  // ---- Boot ----
  resize();
  new ResizeObserver(resize).observe(wrap);
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', paintStatic);
  window.addEventListener('hashchange', () => location.reload());

  const m = location.hash.match(/^#t=([\w-]+)$/);
  if (m) {
    try { shared = load(JSON.parse(b64d(m[1]))); } catch { shared = false; }
    if (!shared) toast("That share link didn't work");
  }
  if (!shared) loadMine();
  banner.hidden = !shared;

  requestAnimationFrame(frame);
})();
