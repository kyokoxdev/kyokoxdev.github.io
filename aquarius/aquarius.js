(() => {
  'use strict';

  const SPR = window.AQ_SPRITES;
  const KEY = 'aquarius.tank.v1';
  const MAX_ITEMS = 60;
  const NAME_MAX = 20;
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

  // ---- Sprites: bake each pixel grid into a tiny canvas + hit mask ----
  const baked = {};
  for (const [id, d] of Object.entries(SPR)) {
    const h = d.px.length, w = d.px[0].length;
    const c = document.createElement('canvas');
    c.width = w; c.height = h;
    const g = c.getContext('2d');
    const mask = new Uint8Array(w * h);
    d.px.forEach((row, y) => [...row].forEach((ch, x) => {
      const col = d.pal[ch];
      if (col) { g.fillStyle = col; g.fillRect(x, y, 1, 1); mask[y * w + x] = 1; }
    }));
    baked[id] = { c, w, h, mask };
  }

  // ---- Layout ----
  let W = 0, H = 0, S = 4, floorTop = 0, bg = null;
  const swimTop = () => S * 6;
  const bandTop = () => floorTop + S * 3;
  const bandRange = () => Math.max(1, H - S * 2 - bandTop());
  const decorY = (it) => bandTop() + it.d * bandRange(); // bottom edge of decor
  const depthAt = (y) => clamp((y - bandTop()) / bandRange(), 0, 1);

  function clampFish(f) {
    const b = baked[f.type], hw = b.w * S / 2, hh = b.h * S / 2;
    f.x = clamp(f.x, hw, W - hw);
    f.y = clamp(f.y, swimTop() + hh, floorTop + S * 2 - hh);
  }

  function resize() {
    const r = wrap.getBoundingClientRect();
    const oldW = W, oldFloor = floorTop;
    W = Math.max(200, Math.round(r.width));
    H = Math.max(200, Math.round(r.height));
    const dpr = window.devicePixelRatio || 1;
    cv.width = Math.round(W * dpr);
    cv.height = Math.round(H * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.imageSmoothingEnabled = false;
    S = clamp(Math.round(Math.min(H, W) / 125), 2, 6);
    floorTop = H - Math.max(S * 12, Math.round(H * 0.15));
    bg = paintBackground();
    if (oldW) {
      for (const it of items) {
        it.x *= W / oldW;
        if (isFish(it)) { it.y *= floorTop / oldFloor; clampFish(it); it.tx = null; }
        else it.x = clamp(it.x, 0, W);
      }
    }
  }

  // Water + sand painted once per resize, at sprite-pixel resolution.
  function paintBackground() {
    const bw = Math.ceil(W / S), bh = Math.ceil(H / S), ft = Math.floor(floorTop / S);
    const c = document.createElement('canvas');
    c.width = bw; c.height = bh;
    const g = c.getContext('2d');
    const top = [176, 224, 212], bot = [52, 118, 136], BANDS = 9;
    g.fillStyle = `rgb(${bot.join()})`;
    g.fillRect(0, 0, bw, bh); // under the wavy sand edge
    for (let i = 0; i < BANDS; i++) {
      const k = i / (BANDS - 1);
      g.fillStyle = `rgb(${top.map((v, j) => Math.round(v + (bot[j] - v) * k)).join()})`;
      g.fillRect(0, Math.floor(i * ft / BANDS), bw, Math.ceil(ft / BANDS) + 1);
    }
    let seed = 7;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    for (let x = 0; x < bw; x++) {
      const y0 = ft + Math.round(Math.sin(x * 0.13) + Math.sin(x * 0.047 + 1) * 1.2);
      g.fillStyle = '#d9c391';
      g.fillRect(x, y0, 1, 1);
      g.fillStyle = '#e8d6a8';
      g.fillRect(x, y0 + 1, 1, bh - y0);
      for (let y = y0 + 2; y < bh; y++) {
        const r = rnd();
        if (r < 0.06) { g.fillStyle = '#cdb57f'; g.fillRect(x, y, 1, 1); }
        else if (r < 0.1) { g.fillStyle = '#f4e8c8'; g.fillRect(x, y, 1, 1); }
      }
    }
    return c;
  }

  // ---- State ----
  let items = [];   // fish: {type,x,y,vx,vy,tx,ty,wait,dir,phase,name}  decor: {type,x,d,phase,puff}
  let food = [];
  let bubbles = [];
  let shared = false;
  let hover = null;
  let t = 0;
  let stoneTimer = 0;

  function newFish(type, x, y, name) {
    const f = { type, x, y, vx: 0, vy: 0, tx: null, ty: 0, wait: 0, dir: Math.random() < 0.5 ? -1 : 1, phase: rand(0, 6.28), name: name || '' };
    clampFish(f);
    return f;
  }
  const newDecor = (type, x, d) => ({ type, x: clamp(x, 0, W), d: clamp(d, 0, 1), phase: rand(0, 6.28), puff: rand(1, 4) });

  function addItem(type, p) {
    if (items.length >= MAX_ITEMS) { toast('The tank is full'); return; }
    if (SPR[type].kind === 'fish') {
      items.push(p ? newFish(type, p.x, p.y) : newFish(type, rand(0, W), rand(swimTop(), floorTop)));
    } else {
      items.push(p ? newDecor(type, p.x, depthAt(p.y)) : newDecor(type, rand(S * 8, W - S * 8), Math.random()));
    }
    save();
  }

  function removeItem(it) {
    items = items.filter((x) => x !== it);
    if (hover === it) hover = null;
  }

  // ---- Save / load / share ----
  const r3 = (v) => Math.round(v * 1000) / 1000;
  function serialize() {
    return {
      v: 1,
      i: items.map((it) => isFish(it)
        ? (it.name ? [it.type, r3(it.x / W), r3(it.y / floorTop), it.name] : [it.type, r3(it.x / W), r3(it.y / floorTop)])
        : [it.type, r3(it.x / W), r3(it.d)]),
    };
  }

  // Untrusted input (share links, old saves): accept only known types and sane numbers.
  function load(obj) {
    if (!obj || !Array.isArray(obj.i)) return false;
    const unit = (v) => (Number.isFinite(v) ? clamp(v, 0, 1) : Math.random());
    items = [];
    for (const a of obj.i.slice(0, MAX_ITEMS)) {
      if (!Array.isArray(a) || !isPlaceable(a[0])) continue;
      const nx = unit(a[1]), ny = unit(a[2]);
      if (SPR[a[0]].kind === 'fish') {
        items.push(newFish(a[0], nx * W, ny * floorTop, typeof a[3] === 'string' ? a[3].slice(0, NAME_MAX) : ''));
      } else {
        items.push(newDecor(a[0], nx * W, ny));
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
      newDecor('grass', W * 0.18, 0.3), newDecor('rock', W * 0.3, 0.75),
      newDecor('kelp', W * 0.78, 0.2), newDecor('chest', W * 0.62, 0.65),
      newFish('clown', W * 0.4, floorTop * 0.5), newFish('tetra', W * 0.6, floorTop * 0.35),
      newFish('tetra', W * 0.65, floorTop * 0.4),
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

  // ---- Simulation ----
  function pickTarget(f) {
    f.tx = rand(0, W);
    f.ty = f.y + rand(-1, 1) * H * 0.25;
    const tmp = { type: f.type, x: f.tx, y: f.ty };
    clampFish(tmp);
    f.tx = tmp.x; f.ty = tmp.y;
    f.wait = rand(4, 9);
  }

  function updateFish(f, dt) {
    const cruise = SPR[f.type].speed * S;
    let tx, ty, want, meal = null;
    let best = Infinity;
    for (const p of food) {
      const d = (p.x - f.x) ** 2 + (p.y - f.y) ** 2;
      if (d < best) { best = d; meal = p; }
    }
    if (meal) {
      tx = meal.x; ty = meal.y; want = cruise * 1.8;
    } else {
      f.wait -= dt;
      if (f.tx === null || f.wait < 0 || Math.hypot(f.tx - f.x, f.ty - f.y) < S * 3) pickTarget(f);
      tx = f.tx; ty = f.ty;
      want = cruise * clamp(Math.hypot(tx - f.x, ty - f.y) / (S * 10), 0.25, 1);
    }
    const dx = tx - f.x, dy = ty - f.y, dist = Math.hypot(dx, dy) || 1;
    const k = Math.min(1, dt * 2);
    f.vx += (dx / dist * want - f.vx) * k;
    f.vy += (dy / dist * want * 0.7 - f.vy) * k;
    f.x += f.vx * dt;
    f.y += f.vy * dt;
    clampFish(f);
    if (Math.abs(f.vx) > S * 0.6) f.dir = f.vx < 0 ? -1 : 1;
    if (meal && dist < S * 3) food = food.filter((p) => p !== meal);
  }

  function spawnFood(x, y) {
    for (let i = 0; i < 4 && food.length < 40; i++) {
      food.push({ x: x + rand(-1, 1) * S * 5, y: clamp(y + rand(-1, 1) * S * 2, swimTop(), floorTop), age: 0, seed: rand(0, 6.28) });
    }
  }

  function bubble(x, y) {
    if (bubbles.length > 150) return;
    const r = Math.random();
    bubbles.push({ x, y, kind: r < 0.4 ? 'bubble1' : r < 0.8 ? 'bubble3' : 'bubble4', vy: rand(10, 16) * S, ph: rand(0, 6.28) });
  }

  function update(dt) {
    t += dt;
    for (const it of items) {
      if (it === drag?.item && drag.moved) continue;
      if (isFish(it)) updateFish(it, dt);
      else if (SPR[it.type].bubbles && (it.puff -= dt) < 0) {
        it.puff = rand(2, 5);
        const b = baked[it.type], top = decorY(it) - b.h * S;
        for (let i = 0; i < 4; i++) bubble(it.x + rand(-1, 1) * S * 2, top - i * S * 3);
      }
    }
    const floor = floorTop + S * 2;
    for (const p of food) {
      p.age += dt;
      if (p.y < floor) { p.y += S * 5 * dt; p.x += Math.sin(p.age * 3 + p.seed) * S * 2 * dt; }
    }
    food = food.filter((p) => p.age < 25);
    if ((stoneTimer -= dt) < 0) { stoneTimer = rand(0.2, 0.5); bubble(W - S * 12 + rand(-1, 1) * S, floorTop + S); }
    for (const b of bubbles) { b.y -= b.vy * dt; b.x += Math.sin(t * 3 + b.ph) * S * 2 * dt; }
    bubbles = bubbles.filter((b) => b.y > S * 3);
  }

  // ---- Drawing ----
  function drawSprite(id, x, y, flip, sway, phase) {
    const b = baked[id], w = b.w * S;
    x = Math.round(x); y = Math.round(y);
    if (sway && !reduceMotion) {
      for (let j = 0; j < b.h; j++) {
        const off = Math.round(Math.sin(t * 1.4 + phase + j * 0.28) * sway * (1 - j / b.h));
        ctx.drawImage(b.c, 0, j, b.w, 1, x + off * S, y + j * S, w, S);
      }
    } else if (flip) {
      ctx.save();
      ctx.translate(x + w, y);
      ctx.scale(-1, 1);
      ctx.drawImage(b.c, 0, 0, w, b.h * S);
      ctx.restore();
    } else {
      ctx.drawImage(b.c, x, y, w, b.h * S);
    }
  }

  function rectOf(it) {
    const b = baked[it.type], w = b.w * S, h = b.h * S;
    return isFish(it) ? { x: it.x - w / 2, y: it.y - h / 2, w, h } : { x: it.x - w / 2, y: decorY(it) - h, w, h };
  }

  function drawItem(it) {
    if (it === drag?.item && drag.moved) return;
    const r = rectOf(it);
    if (isFish(it)) {
      const bob = reduceMotion ? 0 : Math.sin(t * 2.2 + it.phase) * S * 0.6;
      drawSprite(it.type, r.x, r.y + bob, it.dir < 0);
    } else {
      drawSprite(it.type, r.x, r.y, false, SPR[it.type].sway, it.phase);
    }
  }

  function drawRays() {
    ctx.save();
    for (let i = 0; i < 5; i++) {
      const sway = reduceMotion ? 0 : Math.sin(t * 0.25 + i * 1.9) * W * 0.03;
      const x0 = W * (0.06 + i * 0.21) + sway;
      const a = reduceMotion ? 0.12 : 0.08 + 0.07 * (0.5 + 0.5 * Math.sin(t * 0.6 + i * 1.7));
      const grad = ctx.createLinearGradient(0, 0, 0, floorTop);
      grad.addColorStop(0, `rgba(255,252,235,${a})`);
      grad.addColorStop(1, 'rgba(255,252,235,0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(x0, 0);
      ctx.lineTo(x0 + W * 0.05, 0);
      ctx.lineTo(x0 + W * 0.05 + floorTop * 0.35, floorTop);
      ctx.lineTo(x0 - W * 0.03 + floorTop * 0.35, floorTop);
      ctx.fill();
    }
    ctx.restore();
  }

  function drawSurface() {
    ctx.fillStyle = 'rgba(255,255,255,0.35)';
    for (let x = 0; x < W; x += S) {
      const y = Math.round(1 + Math.sin(x / S * 0.25 + (reduceMotion ? 0 : t * 1.8)) * 0.7);
      ctx.fillRect(x, y * S, S, S);
    }
  }

  function drawLabel(f) {
    const text = f.name || SPR[f.type].name;
    const r = rectOf(f);
    ctx.font = '600 13px Literata, Georgia, serif';
    const w = ctx.measureText(text).width + 14;
    const x = clamp(f.x - w / 2, 4, W - w - 4), y = Math.max(4, r.y - 28);
    ctx.fillStyle = 'rgba(250,246,236,0.92)';
    ctx.beginPath();
    ctx.roundRect(x, y, w, 22, 11);
    ctx.fill();
    ctx.fillStyle = '#2e2922';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, x + 7, y + 11.5);
  }

  function draw() {
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(bg, 0, 0, bg.width * S, bg.height * S);
    drawRays();
    drawSurface();
    drawSprite('airstone', W - S * 15, floorTop + S * 1);

    const decor = items.filter((it) => !isFish(it)).sort((a, b) => a.d - b.d);
    decor.filter((it) => it.d < 0.5).forEach(drawItem);   // back row, behind fish
    ctx.fillStyle = '#8a5a2b';
    for (const p of food) ctx.fillRect(Math.round(p.x), Math.round(p.y), S, S);
    items.filter(isFish).forEach(drawItem);
    decor.filter((it) => it.d >= 0.5).forEach(drawItem);  // front row, in front of fish
    for (const b of bubbles) drawSprite(b.kind, b.x, b.y);

    if (hover && items.includes(hover) && !drag) drawLabel(hover);
    if (!items.length) {
      ctx.font = 'italic 18px Literata, Georgia, serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = 'rgba(255,255,255,0.85)';
      ctx.fillText('Drag fish and plants in from below', W / 2, floorTop / 2);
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

  // ---- Hit testing (per pixel, so you can grab a fish behind a kelp gap) ----
  function hitTest(px, py) {
    const decor = items.filter((it) => !isFish(it)).sort((a, b) => a.d - b.d);
    const order = [...decor.filter((it) => it.d < 0.5), ...items.filter(isFish), ...decor.filter((it) => it.d >= 0.5)];
    for (let i = order.length - 1; i >= 0; i--) {
      const it = order[i], r = rectOf(it), b = baked[it.type];
      if (px < r.x - S || py < r.y - S || px > r.x + r.w + S || py > r.y + r.h + S) continue;
      let sx = Math.floor((px - r.x) / S), sy = Math.floor((py - r.y) / S);
      if (isFish(it) && it.dir < 0) sx = b.w - 1 - sx;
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
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };
  const inRect = (r, e) => e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;

  function startGhost(type, flip) {
    const b = baked[type];
    ghost.width = b.w; ghost.height = b.h;
    gctx.clearRect(0, 0, b.w, b.h);
    gctx.drawImage(b.c, 0, 0);
    ghost.style.width = b.w * S + 'px';
    ghost.style.height = b.h * S + 'px';
    ghost.style.display = 'block';
    drag.ax = -b.w * S / 2;
    drag.ay = SPR[type].kind === 'fish' ? -b.h * S / 2 : -b.h * S;
    drag.flip = flip ? ' scaleX(-1)' : '';
  }
  const moveGhost = (e) => {
    ghost.style.transform = `translate(${e.clientX + drag.ox + drag.ax}px, ${e.clientY + drag.oy + drag.ay}px)${drag.flip}`;
  };

  tray.addEventListener('pointerdown', (e) => {
    const btn = e.target.closest('[data-type]');
    if (!btn || e.button > 0) return;
    drag = { type: btn.dataset.type, fromTray: true, sx: e.clientX, sy: e.clientY, ox: 0, oy: 0, moved: false };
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
    let ox = 0, oy = 0;
    if (it) {
      ox = it.x - p.x;
      oy = (isFish(it) ? it.y : decorY(it)) - p.y;
    }
    drag = { type: it?.type, item: it, canvas: true, sx: e.clientX, sy: e.clientY, px: p.x, py: p.y, ox, oy, moved: false };
    cv.setPointerCapture(e.pointerId);
  });

  window.addEventListener('pointermove', (e) => {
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
      startGhost(drag.type, drag.item && isFish(drag.item) && drag.item.dir < 0);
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
      } else if (isFish(d.item)) {
        d.item.x = at.x; d.item.y = at.y; d.item.tx = null; clampFish(d.item);
      } else {
        d.item.x = clamp(at.x, 0, W); d.item.d = depthAt(at.y);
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

  // ---- Tray buttons, built from the sprite list ----
  for (const [id, d] of Object.entries(SPR)) {
    if (d.kind !== 'fish' && d.kind !== 'decor') continue;
    const b = baked[id];
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'aq-item';
    btn.dataset.type = id;
    btn.setAttribute('aria-label', `Add ${d.name.toLowerCase()}`);
    const thumb = document.createElement('canvas');
    thumb.width = b.w; thumb.height = b.h;
    thumb.getContext('2d').drawImage(b.c, 0, 0);
    const k = Math.max(1, Math.floor(Math.min(44 / b.w, 32 / b.h)));
    thumb.style.width = b.w * k + 'px';
    thumb.style.height = b.h * k + 'px';
    const label = document.createElement('span');
    label.textContent = d.name;
    btn.append(thumb, label);
    tray.querySelector(`[data-group="${d.kind}"]`).append(btn);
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
