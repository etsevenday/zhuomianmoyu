// 六角色成衣图的渲染（B14，ART-003-01—04；角色皮肤与特效接入 V7 §1—3）。
//
// 分工：页面（Blazor）只画每个角色的命中区和数据 —— svg 里的 g.bear，带 data-role/hat/cloth/rod（装备）、data-foot（脚点）、
// data-float（落漂点）、data-face（朝向）；这里每帧读这些数据，在同一个 svg 里的 canvas.rig（foreignObject）上画角色、竿、线、浮漂和特效，
// 并把实际画出来的点写回 g.bear 的 data-* 和 probe()，给验收量。g.bear 被页面去掉（换装、离房、切图），这里的角色和特效当帧就一起没了。
//
// 资源（开发记录 §2.4）：开局只取清单 manifest.json（地址带构建号，B14-94）；某个角色第一次要画时才取它的状态文件 states/F0x.<哈希>.json，
// 再取这一张成衣图和这一根竿的图（B14-30）。清单和状态文件是素材脚本按"基础穿戴数据 → round-v8 → crane-v9"的顺序合好的，
// 角色要等状态文件和这张图都到了才创建（B14-09），没到之前不画（不会先闪别的图）；换装时新图没到，先照旧画上一张。
//
// 画法照美术包 role-rig.js 的公式在这里重写（行号见开发记录 §2.3、§2.5）：
//   设计坐标 = 角色画布的设计像素，原点放在脚点（清单 ground 对齐内核给的脚点）；场景单位 = 设计像素 × SCALE，
//   SCALE、竿长 ROD_SCALE、竿角 ROD_ANGLE 取场景美术交接 map-layouts.json 的 partyReference（1600×900 运行画布：0.99、0.78、+0.4）。
//   绘制顺序：后层特效 → 接触阴影 → 水波 → 角色 → 竿 → 近爪（同一张变形后的图按 nearPaw 裁出来盖在竿柄上）→ 钓线 → 浮漂/钩 → 前层特效。
//   动作：提竿 290 毫秒、钓中 1540、落空 3160（终姿停 2000）；提竿不打断正在播的钓中、落空（02 §2 的短动作互相打断只在提竿之间）。
window.moyuRig = (() => {
  'use strict';
  const ROOT = 'img/art/role/';
  const SCALE = 0.99;
  const ROD_SCALE = 0.78;
  const ROD_ANGLE = 0.4;
  /** 预览里没有落漂点：用美术画布里的水点（role-rig.js WATER − GROUND）。 */
  const DEFAULT_FLOAT = [247, 18];
  const TAU = 2 * Math.PI;
  const INK = '#362b26';
  const WARP = 2;
  const WARP_MARGIN = 72 * WARP;
  const RETRY_MS = 3000;

  const clamp = (v, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, v));
  const mix = (a, b, t) => a + (b - a) * t;
  const ease = t => t * t * (3 - 2 * t);
  const interval = (v, a, b) => clamp((v - a) / (b - a));
  const r2 = v => Math.round(v * 100) / 100;

  // ───── 动作数据（role-rig.js clips L14-79） ─────

  const idle = { body: 0, rod: -0.31, flex: 0.32, dx: 0, dy: 0, slack: 0.07, tuck: 0, eyes: 0, pull: 0, nod: 0, recoil: 0, sit: 0, feet: [0, 0] };
  const pose = (body, rod, flex, dx, dy, slack, tuck, eyes = 0, pull = 0, nod = 0, recoil = 0, sit = 0) =>
    ({ body, rod, flex, dx, dy, slack, tuck, eyes, pull, nod, recoil, sit });
  const missDrop = { release: 440, land: 824, x: -34, y: -83 };
  const missSeat = { at: 488, hold: 2000, pose: pose(-0.122, -0.68, 0.27, -33, -79, 0.36, 0, 1, 0, 0, 0.89, 1) };
  const CLIPS = {
    lift: {
      name: 'lift', duration: 290,
      keys: [[0, idle], [34, pose(0.010, -0.25, 0.28, 0, 3, 0.09, 0.28, 0, -0.28, 0.04)], [102, pose(-0.043, -0.61, 0.56, 1, -7, 0.02, -0.7, 0, 1, 0.14)],
        [154, pose(-0.024, -0.46, 0.49, 2, -4, 0.08, -0.3, 0, 0.43, 0.90)], [207, pose(0.012, -0.27, 0.25, 3, -1, 0.13, 0.25, 0, -0.17, 0.46)],
        [249, pose(-0.005, -0.34, 0.36, 1, -1, 0.085, 0, 0, 0.08, -0.11)], [290, idle]],
      waves: [[24, 12], [119, 17]], spray: [],
    },
    catch: {
      name: 'catch', duration: 1540,
      keys: [[0, idle], [190, pose(-0.08, -0.56, 0.73, 1, 0, 0.015, -2, 0, 0.74, 0.22)], [370, pose(-0.16, -0.72, 0.83, -22, -124, 0.025, -3, 0, 1, 0.68)],
        [615, pose(-0.11, -0.64, 0.68, -46, -151, 0.025, -2, 0, 0.66, 0.95)], [850, pose(-0.08, -0.58, 0.63, -39, -136, 0.06, -1, 0, 0.44, 0.5)],
        [1070, pose(-0.11, -0.64, 0.54, -45, -145, 0.08, -1.4, 0, 0.58, 0.72)], [1190, pose(-0.06, -0.51, 0.42, -31, -105, 0.10, 0, 0, 0.26, 0.31)], [1540, idle]],
      waves: [[184, 31], [282, 18]], spray: [[189, 8, 32]],
    },
    miss: {
      name: 'miss', duration: 1160 + missSeat.hold,
      keys: [[0, idle], [136, pose(0, -0.58, 0.58, 0, -6, 0.035, 0)], [249, pose(-0.032, -0.73, 0.22, -17, -63, 0.33, 0, 0.72, 0, 0, 0.65)],
        [352, pose(-0.081, -0.77, 0.30, -31, -84, 0.31, 0, 1, 0, 0, 1, 0.11)],
        [missDrop.release, pose(-0.116, -0.71, 0.24, missDrop.x, missDrop.y, 0.37, 0, 1, 0, 0, 0.94, 0.72)],
        [missSeat.at, missSeat.pose], [missSeat.at + missSeat.hold, missSeat.pose],
        [556 + missSeat.hold, pose(-0.10, -0.64, 0.30, -30, -70, 0.35, 0, 1, 0, 0, 0.73, 0.86)],
        [650 + missSeat.hold, pose(-0.052, -0.57, 0.34, -25, -58, 0.33, 0, 0.94, 0, 0, 0.43, 0.42)],
        [825 + missSeat.hold, pose(-0.014, -0.39, 0.29, -9, -25, 0.27, 0, 0.62, 0, 0, 0.16, 0.055)],
        [1012 + missSeat.hold, pose(0, -0.28, 0.34, 1, -4, 0.13, 0, 0.08, 0, 0, -0.045)], [1160 + missSeat.hold, idle]],
      waves: [[106, 14], [missDrop.land, 9, missDrop.x - 4]], spray: [],
    },
  };
  const POSE_KEYS = ['body', 'rod', 'flex', 'dx', 'dy', 'slack', 'tuck', 'eyes', 'pull', 'nod', 'recoil', 'sit'];

  function interpolate(keys, elapsed, start) {
    for (let i = 1; i < keys.length; i++) {
      const [rt, right] = keys[i];
      if (elapsed > rt) continue;
      const [lt, authored] = keys[i - 1];
      const left = i === 1 ? start : authored;
      const p = ease(interval(elapsed, lt, rt));
      const out = {};
      for (const k of POSE_KEYS) out[k] = mix(left[k], right[k], p);
      return out;
    }
    return { ...idle };
  }

  function footMotion(clip, elapsed, from) {
    const carry = 1 - ease(interval(elapsed, 0, clip.keys[1][0]));
    const unseat = missSeat.at + missSeat.hold;
    return from.map((start, i) => {
      const lift = ease(interval(elapsed, 296 + i * 24, missSeat.at - (1 - i) * 14));
      const recover = 1 - ease(interval(elapsed, unseat + i * 24, unseat + 284 + i * 24));
      return start * carry + (clip.name === 'miss' ? lift * recover : 0);
    });
  }

  // ───── 资源 ─────

  let manifest = null;
  let manifestState = 'idle'; // idle / loading / ok / fail
  let manifestFailAt = 0;
  const states = new Map(); // 角色 → { state, data, failAt }
  const images = new Map(); // 地址 → { state, img, failAt }
  const bodies = new Map(); // 角色|状态键 → 画好的身体纹理等
  const loadLog = []; // B14-09：数据加载和角色创建的先后
  let hold = false; // 开发入口：卡住"状态文件"这一步（只加载基础数据）
  let dotnet = null;

  const note = what => { loadLog.push({ at: Math.round(performance.now()), what }); if (loadLog.length > 400) loadLog.shift(); };
  const build = () => encodeURIComponent(document.querySelector('meta[name="app-build"]')?.content || 'dev');

  function index(m) {
    m.itemById = new Map(m.items.map(it => [it.id, it]));
    m.roleById = new Map(m.roles.map(r => [r.id, r]));
    m.setById = new Map(m.effects.sets.map(s => [s.id, s]));
    return m;
  }

  function needManifest() {
    if (manifestState === 'ok' || manifestState === 'loading') return manifest;
    if (manifestState === 'fail' && performance.now() - manifestFailAt < RETRY_MS) return null;
    manifestState = 'loading';
    fetch(ROOT + 'manifest.json?v=' + build())
      .then(r => { if (!r.ok) throw new Error(String(r.status)); return r.json(); })
      .then(m => {
        manifest = index(m);
        manifestState = 'ok';
        note('manifest');
        window.moyuFx?.configure(m.effects, ROOT);
        dotnet?.invokeMethodAsync('OnRigReady', true).catch(() => { });
      })
      .catch(() => { manifestState = 'fail'; manifestFailAt = performance.now(); });
    return null;
  }

  function needStates(role) {
    if (!manifest) return null;
    let s = states.get(role);
    if (s?.state === 'ok') return s.data;
    if (s?.state === 'loading' || hold) return null;
    if (s?.state === 'fail' && performance.now() - s.failAt < RETRY_MS) return null;
    const def = manifest.roleById.get(role);
    if (!def) return null;
    s = { state: 'loading' };
    states.set(role, s);
    fetch(ROOT + def.states)
      .then(r => { if (!r.ok) throw new Error(String(r.status)); return r.json(); })
      .then(d => { s.data = d; s.state = 'ok'; note('states:' + role); })
      .catch(() => { s.state = 'fail'; s.failAt = performance.now(); });
    return null;
  }

  function needImage(file) {
    const url = ROOT + file;
    let e = images.get(url);
    if (e?.state === 'ok') return e.img;
    if (e?.state === 'loading') return null;
    if (e?.state === 'fail' && performance.now() - e.failAt < RETRY_MS) return null;
    e = { state: 'loading' };
    images.set(url, e);
    const img = new Image();
    img.decoding = 'async';
    img.src = url;
    img.decode().then(() => { e.img = img; e.state = 'ok'; note('image:' + file); })
      .catch(() => { e.state = 'fail'; e.failAt = performance.now(); });
    return null;
  }

  /** 物品 ID → 主题（基础件、不认识的都是 base，B14-78）。 */
  function theme(id) {
    const it = manifest?.itemById.get(id);
    return it ? it.theme : 'base';
  }

  // ───── 身体纹理、接触阴影、天使环（role-rig.js L219-340） ─────

  function makeBody(role, key, st, img) {
    const crop = { x: st.crop[0], y: st.crop[1], w: st.crop[2], h: st.crop[3] };
    const s = Math.min(st.widthCap / crop.w, st.displayHeight / crop.h);
    const dims = { width: crop.w * s, height: crop.h * s };
    const tex = document.createElement('canvas');
    tex.width = Math.ceil(dims.width * WARP);
    tex.height = Math.ceil(dims.height * WARP);
    const g = tex.getContext('2d', { willReadFrequently: true });
    g.imageSmoothingQuality = 'high';
    g.drawImage(img, crop.x, crop.y, crop.w, crop.h, 0, 0, tex.width, tex.height);
    let alpha = null;
    try { alpha = g.getImageData(0, 0, tex.width, tex.height).data; } catch { }
    const body = { role, key, st, img, crop, dims, tex, file: st.file };
    body.shadow = contactShadow(tex, alpha, dims, st.ground);
    body.visible = visibleRows(tex, alpha, dims);
    body.circlet = key.startsWith('gold-sun_') ? angelCirclet(tex, alpha) : null;
    return body;
  }

  function visibleRows(tex, alpha, dims) {
    if (!alpha) return null;
    const { width, height } = tex;
    let top = -1, bottom = -1;
    for (let y = 0; y < height && top < 0; y++) for (let x = 0; x < width; x++) if (alpha[(y * width + x) * 4 + 3] > 20) { top = y; break; }
    for (let y = height - 1; y >= 0 && bottom < 0; y--) for (let x = 0; x < width; x++) if (alpha[(y * width + x) * 4 + 3] > 20) { bottom = y; break; }
    if (top < 0) return null;
    return { top: top / height, bottom: (bottom + 1) / height, height: (bottom + 1 - top) / height * dims.height };
  }

  function contactShadow(tex, alpha, dims, pivot) {
    const { width, height } = tex;
    const sx = dims.width / width, sy = dims.height / height;
    const surface = document.createElement('canvas');
    const pad = 16;
    surface.width = width + pad * 2;
    surface.height = 52;
    const c = surface.getContext('2d');
    const shade = (x, y, rx, ry, op) => {
      c.save();
      c.translate(pad + x, y);
      c.scale(rx, ry);
      const ink = c.createRadialGradient(0, 0, 0, 0, 0, 1);
      ink.addColorStop(0, `rgba(47,39,34,${op})`);
      ink.addColorStop(0.55, `rgba(47,39,34,${op * 0.55})`);
      ink.addColorStop(1, 'rgba(47,39,34,0)');
      c.fillStyle = ink;
      c.fillRect(-1, -1, 2, 2);
      c.restore();
    };
    const depth = new Array(width).fill(0);
    if (alpha) {
      for (let x = 0; x < width; ++x) {
        for (let y = height - 1; y > height * 0.56; --y) {
          if (alpha[(y * width + x) * 4 + 3] > 160 && alpha[((y - 1) * width + x) * 4 + 3] > 160) { depth[x] = y + 1; break; }
        }
      }
    }
    const bottom = Math.max(...depth) || height * pivot[1];
    const tolerance = 6 / sy;
    const runs = [];
    let start = -1;
    for (let x = 0; x <= width; ++x) {
      if (x < width && depth[x] > 0 && depth[x] >= bottom - tolerance) { if (start < 0) start = x; }
      else if (start >= 0) { if (x - start >= 2 / sx) runs.push([start, x]); start = -1; }
    }
    const left = runs.length ? runs[0][0] : width * 0.25;
    const right = runs.length ? runs.at(-1)[1] : width * 0.75;
    const cy = surface.height / 2;
    shade((left + right) / 2, cy + 1, (right - left) * 0.58 + 6 / sx, 5.1 / sy, 0.26);
    for (const [l, r] of runs) shade((l + r) / 2, cy + Math.max(...depth.slice(l, r)) - bottom, (r - l) * 0.55 + 2 / sx, 2.4 / sy, 0.38);
    return {
      surface, x: -pivot[0] * dims.width - pad * sx, y: (bottom - pivot[1] * height - cy) * sy,
      width: surface.width * sx, height: surface.height * sy,
      // 底边（设计坐标，相对脚点）：坐具款的"落地线"，B14-13 量这个
      base: (bottom / height - pivot[1]) * dims.height,
    };
  }

  function angelCirclet(tex, alpha) {
    if (!alpha) return null;
    const { width, height } = tex;
    const band = Math.ceil(height * 0.32);
    let left = width, right = -1, top = -1, bottom = -1;
    for (let y = 0; y < band; y++) {
      let seen = false;
      for (let x = 0; x < width; x++) {
        if (alpha[(y * width + x) * 4 + 3] < 20) continue;
        seen = true;
        left = Math.min(left, x);
        right = Math.max(right, x);
      }
      if (seen) { if (top < 0) top = y; bottom = y; }
      else if (top >= 0 && y - bottom >= 3) break;
    }
    if (right - left < 16 || bottom < top || bottom + 3 >= band) return null;
    const w = right - left, h = bottom - top;
    const points = {};
    for (const [name, [x, y]] of Object.entries({ haloLeft: [0.257, 0.60], haloRight: [0.743, 0.60], haloCrown: [0.50, 0.25], haloBase: [0.50, 0.95] }))
      points[name] = [(left + x * w) / width, (top + y * h) / height];
    const copy = document.createElement('canvas');
    copy.width = width;
    copy.height = height;
    return { texture: copy, ctx: copy.getContext('2d'), points, left: Math.round(left + 0.251 * w), right: Math.round(left + 0.749 * w), reach: w * 0.25, cut: bottom + 2 };
  }

  function flexCirclet(c, original, leftBend, rightBend) {
    const { ctx, left, right, cut, reach } = c;
    const { width } = original;
    ctx.clearRect(0, 0, width, original.height);
    ctx.drawImage(original, 0, cut, width, original.height - cut, 0, cut, width, original.height - cut);
    ctx.drawImage(original, left, 0, right - left, cut, left, 0, right - left, cut);
    for (const [hinge, side, span] of [[left, -1, left], [right, 1, width - right]]) {
      const start = side < 0 ? 0 : right;
      const slope = (side < 0 ? leftBend : rightBend) * side / reach;
      ctx.save();
      ctx.transform(1, slope, 0, 1, 0, -slope * hinge);
      ctx.drawImage(original, start, 0, span, cut, start, 0, span, cut);
      ctx.restore();
    }
  }

  /** 世界树天使环的翼片每 5700 毫秒偶尔轻颤（role-rig.js updateEquipmentMotion L926-951）。 */
  function wingBend(circlet, seed, time) {
    const cycle = Math.floor(time / 5700);
    const vary = i => { const v = Math.sin((seed % 10007 + 13 * cycle + 47 * i) * 12.9898) * 43758.5453; return v - Math.floor(v); };
    const onset = 520 + vary(1) * 2800;
    const t = (time - cycle * 5700 - onset) / (610 + 210 * vary(2));
    const flap = p => p <= 0 || p >= 1 ? 0 : Math.round(10 * circlet.reach * (0.21 + 0.07 * vary(3)) * Math.sin(Math.PI * p) ** 2 * (0.65 - 0.58 * Math.cos(p * TAU * 1.7))) / 10;
    return [flap(t), flap(t - 0.055)];
  }

  // ───── 变形（role-rig.js L168-217、L342-460） ─────

  function bodyTransform(p) {
    const lean = clamp(-p.body / 0.94);
    return { angle: p.body - p.recoil * 0.012, width: 1 + 0.025 * lean, height: 1 - 0.035 * lean, shear: clamp(-p.tuck * 0.011, -0.06, 0.06) };
  }

  function accentMotion(accents, clip, elapsed) {
    if (!clip || clip.name === 'miss' || !accents?.length) return [];
    return accents.flatMap(({ center, radius, direction, delay, lift, catch: caught }) => {
      const start = (clip.name === 'lift' ? 24 : 395) + delay;
      const duration = clip.name === 'lift' ? Math.min(235, clip.duration - start) : 780;
      const t = interval(elapsed, start, start + duration);
      const wag = Math.sin(t * TAU * (clip.name === 'lift' ? 1.02 : 2.15));
      const dx = direction * Math.sin(Math.PI * t) * wag * (clip.name === 'lift' ? lift : caught);
      return Math.abs(dx) < 0.02 ? [] : [{ center, radius, dx }];
    });
  }

  function localShape(piv, p, dims, accents) {
    const { width, height } = dims;
    const footY = piv.ground[1], gripY = piv.grip[1];
    const eyeY = (piv.eyes[0][1] + piv.eyes[1][1]) / 2;
    const influence = (v, c, s) => Math.exp(-(((v - c) / s) ** 2));
    return (u, v) => {
      const above = ease(interval(footY - v, 0, 0.24));
      const paws = p.pull * influence(v, gripY, 0.104) * above;
      const chest = p.pull * influence(v, gripY - 0.12, 0.18) * above;
      const head = p.nod * influence(v, eyeY - 0.025, 0.138) * above;
      const seatRecoil = p.recoil * mix(0.12, 1, ease(interval(footY - v, 0.02, 0.49)));
      let dx = mix(0.7 * chest - 0.8 * head, -3.0 * paws + 0.9 * chest + 1.9 * head, u) - 0.061 * height * seatRecoil;
      const hip = 4.6 * p.sit * ease(1 - clamp(Math.abs(v - (footY - 0.17)) / 0.15));
      const dy = -5.4 * paws - 1.05 * chest + 2.2 * head + 1.6 * seatRecoil + hip;
      for (const { center, radius, dx: sway } of accents) {
        dx += sway * ease(1 - clamp(Math.abs(u - center[0]) / radius[0])) * ease(1 - clamp(Math.abs(v - center[1]) / radius[1]));
      }
      return [u * width + dx, v * height + dy];
    };
  }

  function seatedShape(shape, dims, threshold, lean) {
    return (u, v) => {
      const w = 1 - ease(interval(v, threshold - 0.15, threshold));
      const x = u * dims.width, y = v * dims.height;
      const [px, py] = shape(u, v);
      return [x + w * (px - x + Math.sin(lean) * Math.max(0, threshold - v) * dims.height), y + w * (py - y)];
    };
  }

  const footWarpStart = f => f.center[1] - f.radius[1] * 1.45;
  function toeLift(feet, u, v, turns) {
    let rise = 0;
    feet.forEach(({ center, radius }, i) => {
      const along = (u - center[0]) / radius[0];
      rise += turns[i] * ease(1 - clamp(Math.abs(along))) * ease(interval(v, footWarpStart(feet[i]), center[1])) * mix(0.16, 1, ease(interval(along, -0.42, 0.56)));
    });
    return 4.8 * clamp(rise);
  }

  let toeCtx = null;
  function rockToes(tex, feet, turns) {
    if (!feet?.length || !turns.some(t => t > 0.015)) return tex;
    if (!toeCtx) toeCtx = document.createElement('canvas').getContext('2d');
    const { width, height } = tex;
    if (toeCtx.canvas.width < width) toeCtx.canvas.width = width;
    if (toeCtx.canvas.height < height) toeCtx.canvas.height = height;
    const startY = Math.floor(height * Math.min(...feet.map(footWarpStart)));
    const c = toeCtx;
    const warpedY = (u, v) => v * height - toeLift(feet, u, v, turns) * WARP;
    c.clearRect(0, 0, width, height);
    c.drawImage(tex, 0, 0, width, startY, 0, 0, width, startY);
    for (let col = 0; col < 60; col++) {
      const x = Math.round(width * col / 60), span = Math.round(width * (col + 1) / 60) - x;
      const u = (x + span / 2) / width;
      if (!feet.some(f => Math.abs(u - f.center[0]) < f.radius[0])) {
        c.drawImage(tex, x, startY, span, height - startY, x, startY, span, height - startY);
        continue;
      }
      let sy = startY, dy = startY;
      for (let band = 1; band <= 10; band++) {
        const ny = Math.round(mix(startY, height, band / 10));
        const ndy = Math.round(warpedY(u, ny / height));
        if (ndy > dy) c.drawImage(tex, x, sy, span, ny - sy, x, dy, span, ndy - dy);
        sy = ny;
        dy = ndy;
      }
    }
    return c.canvas;
  }

  let warpCtx = null;
  function bodyPainter(tex, dims, shape, accents) {
    if (!warpCtx) warpCtx = document.createElement('canvas').getContext('2d');
    const c = warpCtx, cv = c.canvas;
    const sw = Math.ceil(dims.width * WARP), sh = Math.ceil(dims.height * WARP);
    if (cv.width < sw + 2 * WARP_MARGIN) cv.width = sw + 2 * WARP_MARGIN;
    if (cv.height < sh + 2 * WARP_MARGIN) cv.height = sh + 2 * WARP_MARGIN;
    c.clearRect(0, 0, cv.width, cv.height);
    const bands = Math.ceil(dims.height / 3.5);
    const rasterY = v => Math.round(WARP_MARGIN + WARP * shape(0, v)[1]);
    let top = rasterY(0);
    for (let i = 0; i < bands; i++) {
      const v = i / bands, next = (i + 1) / bands, y = rasterY(next), mid = (v + next) / 2;
      if (y > top) {
        const cols = accents.some(a => Math.abs(mid - a.center[1]) < a.radius[1]) ? 10 : 1;
        const rasterX = u => Math.round(WARP_MARGIN + WARP * shape(u, mid)[0]);
        let left = rasterX(0);
        for (let col = 0; col < cols; col++) {
          const right = rasterX((col + 1) / cols);
          if (right > left) c.drawImage(tex, sw * col / cols, sh * v, sw / cols, sh * (next - v), left, top, right - left, y - top);
          left = right;
        }
      }
      top = y;
    }
    return cv;
  }

  function jointPoint([px, py], dims, ground, st, [gx, gy]) {
    const lx = px - gx * dims.width, ly = py - gy * dims.height;
    const x = lx * st.width + ly * st.shear, y = ly * st.height;
    const cos = Math.cos(st.angle), sin = Math.sin(st.angle);
    return [ground[0] + x * cos - y * sin, ground[1] + x * sin + y * cos];
  }

  function rodGeometry(grip, p, rodScale) {
    const angle = p.rod + ROD_ANGLE;
    const f = [Math.cos(angle), Math.sin(angle)], n = [-f[1], f[0]];
    const point = (d, o = 0) => [grip[0] + rodScale * (d * f[0] + o * n[0]), grip[1] + rodScale * (d * f[1] + o * n[1])];
    return { point, tip: point(197, 42 * p.flex), bend: p.flex };
  }

  // ───── 竿、线、浮漂、水（role-rig.js L490-705） ─────

  function strokedLine(c, a, b, outer, inner, color) {
    c.beginPath(); c.moveTo(...a); c.lineTo(...b);
    c.lineWidth = outer; c.strokeStyle = INK; c.stroke();
    c.lineWidth = inner; c.strokeStyle = color; c.stroke();
  }

  /** 基础竿：没有竿图，程序画（清单 defaults.BASE_ROD）。返回竿柄、竿尖实际画在哪。 */
  function drawBaseRod(c, rod) {
    const { point, tip, bend } = rod;
    strokedLine(c, point(-18), point(20), 11.6, 7.2, '#795c49');
    c.beginPath(); c.arc(...point(22, 7.6), 5.4, 0, TAU);
    c.fillStyle = '#d0a66f'; c.fill(); c.lineWidth = 2.5; c.strokeStyle = INK; c.stroke();
    c.beginPath(); c.moveTo(...point(14));
    c.bezierCurveTo(...point(65), ...point(143, -15 * bend), ...tip);
    c.lineWidth = 6.7; c.strokeStyle = INK; c.stroke();
    c.lineWidth = 3.35; c.strokeStyle = '#b8926d'; c.stroke();
    return { butt: point(0), tip };
  }

  /** 竿图：图上的竿柄点贴到握点、竿尖点贴到程序算的竿尖（drawRodSkin L525-537）。返回两点按实际变换落在哪。 */
  function drawRodSkin(c, item, img, grip, tip) {
    const [sx, sy] = item.grip, [tx, ty] = item.tip;
    const dx = tip[0] - grip[0], dy = tip[1] - grip[1];
    const scale = Math.hypot(dx, dy) / Math.hypot(tx - sx, ty - sy);
    const rot = Math.atan2(dy, dx) - Math.atan2(ty - sy, tx - sx);
    const m = new DOMMatrix().translate(grip[0], grip[1]).rotate(rot * 180 / Math.PI).scale(scale, scale).translate(-sx, -sy);
    c.save();
    c.transform(m.a, m.b, m.c, m.d, m.e, m.f);
    c.drawImage(img, 0, 0);
    c.restore();
    const at = (x, y) => { const p = m.transformPoint(new DOMPoint(x, y)); return [p.x, p.y]; };
    return { butt: at(sx, sy), tip: at(tx, ty) };
  }

  function drawLine(c, tip, end, slack) {
    const cx = mix(tip[0], end[0], 0.53) + slack * 71, cy = mix(tip[1], end[1], 0.60) + slack * 38;
    c.beginPath(); c.moveTo(tip[0], tip[1]); c.quadraticCurveTo(cx, cy, end[0], end[1]);
    c.strokeStyle = '#4b3d35'; c.lineWidth = 1.55; c.stroke();
    c.strokeStyle = 'rgba(248,229,188,.50)'; c.lineWidth = 0.58; c.stroke();
  }

  function drawFloat(c, [x, y], elapsed) {
    const roll = Math.sin(elapsed / 54) * Math.min(0.27, elapsed / 500);
    c.save(); c.translate(x, y); c.rotate(roll);
    c.fillStyle = '#f2dec0'; c.strokeStyle = INK; c.lineWidth = 1.9;
    c.beginPath(); c.ellipse(0, -2.7, 7, 5.6, 0, 0, TAU); c.fill(); c.stroke();
    c.fillStyle = '#cb8376'; c.beginPath(); c.ellipse(0, -2.7, 6.1, 4.6, 0, Math.PI, TAU); c.fill();
    c.beginPath(); c.moveTo(0, -8.5); c.lineTo(0, -13); c.stroke();
    c.restore();
  }

  function drawHook(c, end, elapsed, bright) {
    c.save(); c.translate(...end); c.rotate(Math.sin(elapsed / 79) * 0.24);
    c.beginPath(); c.moveTo(0, -1); c.lineTo(0, 4); c.bezierCurveTo(1, 11, -10, 13, -9, 4); c.lineTo(-7, 6);
    c.strokeStyle = bright ? '#fff0c7' : '#ad977f'; c.lineWidth = bright ? 3.7 : 2.4; c.stroke();
    c.strokeStyle = '#49382d'; c.lineWidth = 1.35; c.stroke();
    c.restore();
  }

  function drawWater(c, clip, elapsed, [wx, wy]) {
    c.strokeStyle = 'rgba(99,151,148,.34)'; c.lineWidth = 1.25;
    c.beginPath(); c.ellipse(wx, wy, 29, 6, 0, 0, TAU); c.stroke();
    if (!clip) return;
    for (const [start, size, offset = 0] of clip.waves) {
      const t = (elapsed - start) / (size > 20 ? 560 : 430);
      if (t < 0 || t > 1) continue;
      const r = 6 + (size + 20) * t;
      c.beginPath(); c.ellipse(wx + offset, wy, r, 2 + r * 0.18, 0, 0, TAU);
      c.lineWidth = 1.8 - 0.6 * t; c.strokeStyle = `rgba(92,159,161,${(1 - t) * 0.74})`; c.stroke();
    }
  }

  function drawSpray(c, clip, elapsed, water) {
    for (const [start, count, height] of clip?.spray ?? []) {
      const t = (elapsed - start) / 405;
      if (t < 0 || t > 1) continue;
      for (let i = 0; i < count; i++) {
        const side = i % 2 ? -1 : 1, vx = side * (10 + (i * 373 % 34));
        c.beginPath();
        c.ellipse(water[0] + vx * t, water[1] - (height + i * 1.5) * (4 * t * (1 - t)), 1.5 + i % 3 * 0.28, 2.7 + i % 3 * 0.4, side * 0.3, 0, TAU);
        c.fillStyle = `rgba(157,208,208,${(1 - t) * 0.87})`; c.fill();
        c.lineWidth = 0.8; c.strokeStyle = `rgba(86,145,150,${(1 - t) * 0.62})`; c.stroke();
      }
    }
  }

  function drawMissDrop(c, elapsed, water) {
    if (elapsed < missDrop.release || elapsed >= missDrop.land) return;
    const t = interval(elapsed, missDrop.release, missDrop.land);
    c.beginPath();
    c.ellipse(water[0] + missDrop.x - 4 + Math.sin(Math.PI * t) * 1.8, water[1] + (missDrop.y + 8) * (1 - t ** 1.65), 2.0 - t * 0.4, 2.75 + t * 0.68, 0.08, 0, TAU);
    c.fillStyle = 'rgba(152,200,201,.82)'; c.strokeStyle = 'rgba(98,153,156,.72)'; c.lineWidth = 0.85; c.fill(); c.stroke();
  }

  // ───── 眼睛（role-rig.js L727-825） ─────

  function eyeShape(c, x, y, part, radius, sign, delight, style) {
    c.save();
    const closed = ease(part), lid = radius * 1.52;
    if (closed < 1) {
      c.globalAlpha = (1 - closed) * (1 - delight);
      c.fillStyle = INK;
      c.beginPath();
      if (style === 'half-lidded') {
        const extent = radius * (sign > 0 ? 1.63 : 1.22);
        c.strokeStyle = INK; c.lineWidth = lid; c.lineCap = 'round';
        c.moveTo(x - extent, y); c.quadraticCurveTo(x, y - radius * 0.29, x + extent, y + radius * 0.08); c.stroke();
      } else { c.arc(x, y, radius, 0, TAU); c.fill(); }
    }
    if (closed > 0) {
      const extent = radius * (0.8 + 0.75 * closed), h = radius * (0.45 + 0.48 * closed);
      c.globalAlpha = closed;
      c.beginPath(); c.moveTo(x - sign * extent, y - h); c.lineTo(x + sign * extent * 0.82, y); c.lineTo(x - sign * extent, y + h);
      c.strokeStyle = INK; c.lineWidth = style === 'half-lidded' ? lid : radius * 0.78; c.lineCap = 'round'; c.lineJoin = 'round'; c.stroke();
    }
    if (delight > 0) {
      const extent = radius * 1.32;
      c.globalAlpha = delight;
      c.beginPath(); c.moveTo(x - extent, y + radius * 0.33); c.quadraticCurveTo(x, y - radius * 1.26, x + extent, y + radius * 0.33);
      c.strokeStyle = INK; c.lineWidth = style === 'half-lidded' ? lid : radius * 0.72; c.lineCap = 'round'; c.stroke();
    }
    c.restore();
  }

  /** 成衣图的眼部修补：用旁边的毛色盖住瞳孔，再按眨眼 / 眯眼画回去。返回每块修补实际画在哪（设计坐标的矩形）。 */
  function paintedExpression(c, body, shape, origin, clip, elapsed, p) {
    const patches = body.st.eyePatches || [];
    const rects = patches.map(([x, y, w, h]) => {
      const [x0, y0] = shape(x / body.crop.w, y / body.crop.h), [x1, y1] = shape((x + w) / body.crop.w, (y + h) / body.crop.h);
      return [x0 + origin[0], y0 + origin[1], x1 - x0, y1 - y0];
    });
    if (!clip || !patches.length) return rects;
    const squint = clip.name === 'miss' ? p.eyes : 0;
    const blink = clip.name === 'lift' ? 0.57 * Math.sin(Math.PI * interval(elapsed, 38, 154)) : 0;
    if (squint + blink < 0.015) return rects;
    const art = body.img;
    patches.forEach(([x, y, w, h, sx, sy, pad, ink], i) => {
      const [left, top, sw, sh] = rects[i];
      const cx = left + sw / 2, cy = top + sh / 2, thick = (h - 2 * pad) * sh / h;
      c.save();
      c.beginPath(); c.ellipse(cx, cy, sw * 0.54, sh * 0.54, 0, 0, TAU); c.clip();
      c.drawImage(art, body.crop.x + sx, body.crop.y + sy, w, h, left, top, sw, sh);
      const closure = Math.max(blink, Math.min(1, squint / 0.55)), open = 1 - 0.80 * closure;
      const change = ease(interval(squint, 0.36, 0.68));
      c.globalAlpha = 1 - change;
      c.drawImage(art, body.crop.x + x, body.crop.y + y, w, h, left, cy - sh * open / 2, sw, sh * open);
      c.restore();
      if (change < 0.001) return;
      const half = Math.max((w - 2 * pad) * sw / w * 0.46, thick * 0.72), angle = thick * 0.59 * ease(interval(squint, 0.5, 1)), dir = i ? -1 : 1;
      c.save(); c.globalAlpha = change;
      c.beginPath(); c.moveTo(cx - dir * half, cy - angle); c.lineTo(cx + dir * half * 0.6, cy); c.lineTo(cx - dir * half, cy + angle);
      c.strokeStyle = ink || '#34251f'; c.lineWidth = Math.max(0.85, thick * 0.49); c.lineCap = c.lineJoin = 'round'; c.stroke();
      c.restore();
    });
    return rects;
  }

  // ───── 角色 ─────

  const actors = new Map(); // g.bear 元素 → 角色
  let fxSeq = 0;

  function readLook(el) {
    const d = el.dataset;
    return { role: d.role || 'F01', hat: d.hat || 'BASE_HAT', cloth: d.cloth || 'BASE_CLOTH', rod: d.rod || 'BASE_ROD' };
  }

  function actorId(el) {
    if (el.dataset.preview !== undefined) return 'preview:' + (el.dataset.preview || '');
    return el.dataset.actor || (el.dataset.hit === 'character' ? 'self' : '');
  }

  function newActor(el) {
    const a = { el, id: actorId(el), created: false, body: null, rodKey: null, clip: null, lastPose: idle, fxKey: '', fx: null, liftStart: null, probe: null, attrs: {} };
    actors.set(el, a);
    return a;
  }

  /** 按现在的装备取身体（状态文件、这一张图都到了才有）；没到就沿用上一张（换装不闪空）。 */
  function syncBody(a, look) {
    const data = needStates(look.role);
    if (!data) return;
    const key = theme(look.hat) + '_' + theme(look.cloth);
    const st = data.states[key];
    if (!st) return;
    const id = look.role + '|' + key;
    if (a.body?.id === id) return;
    let body = bodies.get(id);
    if (!body) {
      const img = needImage(st.file);
      if (!img) return;
      body = makeBody(look.role, key, st, img);
      body.id = id;
      bodies.set(id, body);
      if (bodies.size > 40) bodies.delete(bodies.keys().next().value);
    }
    a.body = body;
    if (!a.created) { a.created = true; note('create:' + a.id); }
  }

  /** 竿图（基础竿没有图）。没到就先不画新竿，沿用上一根。 */
  function syncRod(a, look) {
    const t = theme(look.rod);
    if (t === 'base') { a.rod = { theme: 'base', id: look.rod }; return; }
    const item = manifest.rods[t];
    if (!item) { a.rod = { theme: 'base', id: look.rod }; return; }
    const img = needImage(item.file);
    if (img) a.rod = { theme: t, id: look.rod, item, img };
  }

  /** 特效按每个部位自己装的那件取（混搭不继承）；装备变了就整套换新（旧的当帧清掉，B14-26）。 */
  function syncFx(a, look) {
    const key = [look.hat, look.cloth, look.rod].join('|');
    if (a.fxKey === key) return;
    a.fxKey = key;
    a.liftStart = null;
    const pick = id => {
      const it = manifest.itemById.get(id);
      return it?.effect ? window.moyuFx?.forItem(it) ?? null : null;
    };
    const fx = { hat: pick(look.hat), clothes: pick(look.cloth), rod: pick(look.rod) };
    a.fx = fx.hat || fx.clothes || fx.rod ? fx : null;
    if (a.fx) window.moyuFx?.needSheets();
  }

  /** 播一个动作。提竿不打断正在播的钓中、落空；紫色特效在提竿时开始，上一段没放完不重来（开发假设，见开发记录 §3）。 */
  function play(a, name, now = performance.now()) {
    const def = CLIPS[name];
    if (!def || !a.body) return false;
    if (name === 'lift' && a.clip && a.clip.def.name !== 'lift' && now - a.clip.start < a.clip.def.duration) return false;
    a.clip = { def, start: now, from: a.lastPose, at: Date.now() };
    if (name === 'lift' && a.fx) {
      const len = window.moyuFx?.duration(a.fx) ?? 0;
      if (a.liftStart === null || now - a.liftStart >= len) {
        a.fx = window.moyuFx.nextLift(a.fx);
        a.liftStart = now;
        a.liftAt = Date.now();
        a.liftNo = (a.liftNo || 0) + 1;
      }
    }
    return true;
  }

  // ───── 每帧 ─────

  function friendBob(el) {
    const f = el.parentElement?.closest('g.friend');
    if (!f) return 0;
    const t = getComputedStyle(f).transform;
    return t && t !== 'none' ? new DOMMatrixReadOnly(t).f : 0;
  }

  const pt = s => { if (!s) return null; const [x, y] = s.split(',').map(Number); return Number.isFinite(x) && Number.isFinite(y) ? [x, y] : null; };

  function drawActor(c, a, now) {
    const body = a.body, st = body.st, dims = body.dims;
    const piv = { ground: st.ground, grip: st.grip, eyes: st.eyes, nearPaw: st.nearPaw, feet: st.feet || [] };
    let clip = null, elapsed = 0, P = idle;
    if (a.clip) {
      elapsed = now - a.clip.start;
      if (elapsed >= a.clip.def.duration) { a.clip = null; a.lastPose = idle; }
      else {
        clip = a.clip.def;
        P = { ...interpolate(clip.keys, elapsed, a.clip.from), feet: footMotion(clip, elapsed, a.clip.from.feet || [0, 0]) };
        a.lastPose = P;
      }
    }
    const mounted = !!st.mounted;
    const ground = [-(mounted ? 0 : 8 * P.sit), mounted ? 0 : 2.4 * P.sit];
    const stretch = bodyTransform(mounted ? idle : P);
    const accents = accentMotion(mounted ? [] : st.accents, clip, elapsed);
    const moving = localShape(piv, P, dims, accents);
    const shape = mounted ? seatedShape(moving, dims, st.seatLine ?? Math.min(0.91, piv.grip[1] + 0.097), P.body) : moving;
    const joint = uv => jointPoint(shape(...uv), dims, ground, stretch, piv.ground);
    const grip = joint(piv.grip);
    const water = a.float;
    // 钓中时鱼挂在落漂点上（场景里的 g.hook），线头不跟着动作走；提竿、落空时浮漂 / 空钩按动作被带起来
    const end = clip?.name === 'catch' ? [...water] : [water[0] + P.dx, water[1] + P.dy];
    const rodSkin = a.rod?.item ? a.rod : null;
    const rod = rodGeometry(grip, P, ROD_SCALE * (rodSkin?.item.reach ?? 1));
    const role = manifest.roleById.get(body.role);
    const brim = role.fit.brim;
    const headCenter = (brim[0][0] + brim[1][0]) / 2;
    const hatFit = manifest.itemById.get(a.look.hat)?.fit;
    const hatPoint = hatFit === 'halo' ? [headCenter, 0.067] : [hatFit === 'sidePin' ? headCenter - 0.14 : headCenter, st.painted ? 0.105 : 0.01];
    const clothFit = manifest.itemById.get(a.look.cloth)?.fit;
    const bodyPoint = { back: [0.24, piv.grip[1]], side: [0.64, 0.84], seat: [0.49, 0.87] }[clothFit] ?? [0.49, (piv.grip[1] + piv.ground[1]) / 2];
    const anchors = {
      grip, tip: rod.tip, water, head: joint([headCenter, -0.054]), hat: joint(st.hatAnchor ?? hatPoint),
      hip: joint([role.fit.waist[0][0] - 0.13, 0.70]), body: joint(st.clothesAnchor ?? bodyPoint),
    };
    // 世界树天使环：翼片轻颤改的是角色图本身
    let tex = body.tex;
    if (body.circlet && a.fx?.hat?.id === 'gold-sun') {
      const [l, r] = wingBend(body.circlet, a.fx.hat.idleSeed ?? 0, now);
      if (l || r) { flexCirclet(body.circlet, body.tex, l, r); tex = body.circlet.texture; }
    }
    if (body.circlet) for (const [k, p] of Object.entries(body.circlet.points)) anchors[k] = joint(p);
    a.anchors = anchors;

    const bodyX = -dims.width * piv.ground[0], bodyY = -dims.height * piv.ground[1];
    const needsWarp = Math.abs(P.pull) + Math.abs(P.nod) + Math.abs(P.recoil) + P.sit > 0.002 || (mounted && Math.abs(P.body) > 0.001)
      || accents.length || (P.feet || []).some(t => t > 0.015);
    const turns = (P.feet || [0, 0]).map(t => st.painted ? (mounted ? 0 : 0.43 * t) : t);
    const warped = needsWarp ? bodyPainter(rockToes(tex, piv.feet, turns), dims, shape, accents) : null;
    const paintBody = () => {
      if (warped) c.drawImage(warped, bodyX - WARP_MARGIN / WARP, bodyY - WARP_MARGIN / WARP, warped.width / WARP, warped.height / WARP);
      else c.drawImage(tex, bodyX, bodyY, dims.width, dims.height);
    };
    const bodySpace = () => { c.translate(...ground); c.rotate(stretch.angle); c.transform(stretch.width, 0, stretch.shear, stretch.height, 0, 0); };
    const toBody = ([x, y]) => jointPoint([x, y], dims, ground, stretch, [0, 0]); // 身体空间里的点 → 设计坐标（原点在脚点）
    const order = [];
    const fxNow = window.moyuFx;
    const liftTime = a.liftStart === null ? -1 : now - a.liftStart;

    c.lineCap = 'round';
    if (a.fx && fxNow?.ready()) { fxNow.paintIdle(c, a.fx, anchors, now, true); if (liftTime >= 0) fxNow.paint(c, a.fx, anchors, liftTime, true); order.push('fx-back'); }
    const sh = body.shadow;
    c.drawImage(sh.surface, sh.x, sh.y, sh.width, sh.height);
    order.push('shadow');
    if (!a.preview && a.rod?.theme !== 'gold-whale') { drawWater(c, clip, elapsed, water); order.push('water'); }

    c.save();
    bodySpace();
    const origin = [bodyX, bodyY];
    paintBody();
    order.push('body');
    let eyes;
    if (st.painted) {
      eyes = paintedExpression(c, body, shape, origin, clip, elapsed, P).map(([x, y, w, h]) => [x, y, w, h]);
    } else {
      const radius = clamp(Math.min(dims.width * 0.017, dims.height * 0.022), 2.3, 4.9);
      const delight = clip?.name === 'catch' ? ease(interval(elapsed, 372, 521)) * (1 - ease(interval(elapsed, 910, 1110))) : 0;
      eyes = piv.eyes.map(([x, y], i) => {
        const [ex, ey] = shape(x, y);
        eyeShape(c, ex + bodyX, ey + bodyY, P.eyes, radius, i ? -1 : 1, delight, st.eyeStyle ?? role.eyeStyle);
        return [ex + bodyX - radius, ey + bodyY - radius, 2 * radius, 2 * radius];
      });
    }
    c.restore();
    order.push('eyes');

    const rodAt = rodSkin ? drawRodSkin(c, rodSkin.item, rodSkin.img, grip, rod.tip) : drawBaseRod(c, rod);
    order.push('rod');
    let paw = null;
    if (piv.nearPaw?.length) {
      c.save();
      bodySpace();
      c.beginPath();
      paw = piv.nearPaw.map(([u, v], i) => {
        const [x, y] = shape(u, v);
        if (i === 0) c.moveTo(bodyX + x, bodyY + y); else c.lineTo(bodyX + x, bodyY + y);
        return [bodyX + x, bodyY + y];
      });
      c.closePath();
      c.clip();
      paintBody();
      c.restore();
      order.push('paw');
    }
    const lineEnd = [end[0], end[1] - (!clip || clip.name === 'lift' ? 12 : 0)];
    drawLine(c, rodAt.tip, lineEnd, P.slack);
    order.push('line');
    drawSpray(c, clip, elapsed, water);
    let bob;
    if (!clip || clip.name === 'lift' || elapsed < 150) { drawFloat(c, end, elapsed); bob = 'float'; }
    else {
      drawHook(c, end, elapsed, clip.name === 'miss' && elapsed > 300 && elapsed < 790);
      if (clip.name === 'miss') drawMissDrop(c, elapsed, water);
      bob = 'hook';
    }
    order.push(bob);
    if (a.fx && fxNow?.ready()) { fxNow.paintIdle(c, a.fx, anchors, now, false); if (liftTime >= 0) fxNow.paint(c, a.fx, anchors, liftTime, false); order.push('fx-front'); }

    // 量出来的点（设计坐标），换到场景坐标写回页面
    const seat = mounted ? jointPoint(shape(0.5, st.seatLine ?? 0.9), dims, ground, stretch, piv.ground) : null;
    a.drawn = {
      grip, butt: rodAt.butt, tip: rodAt.tip, line: [rodAt.tip, lineEnd], end, bob, water,
      paw: paw && paw.map(toBody), eyes: eyes.map(([x, y, w, h]) => { const p = toBody([x + w / 2, y + h / 2]); return [p[0], p[1], w, h]; }),
      shadowBase: sh.base, shadowY: sh.y + sh.height / 2, seat, order, clip: clip?.name ?? 'idle', elapsed,
      anchors,
    };
  }

  /** 设计坐标 → 场景坐标（svg 用户单位）。 */
  const toScene = (a, [x, y]) => [a.foot[0] + SCALE * a.sx * x, a.foot[1] + a.bob + SCALE * y];
  const fmt = p => p ? `${r2(p[0])},${r2(p[1])}` : '';

  function writeBack(a, now) {
    const d = a.drawn;
    if (!d) return;
    const S = p => toScene(a, p);
    const fxList = window.moyuFx?.active(a.fx, now, a.liftStart) ?? [];
    a.fxList = fxList;
    const set = (k, v) => { if (a.attrs[k] !== v) { a.attrs[k] = v; a.el.setAttribute(k, v); } };
    set('data-ready', 'true');
    set('data-art', ROOT + a.body.file);
    set('data-state', a.body.role + ':' + a.body.key);
    set('data-rod-art', a.rod?.item ? ROOT + a.rod.item.file : 'procedural');
    set('data-grip', fmt(S(d.grip)));
    set('data-rod-butt', fmt(S(d.butt)));
    set('data-rod-tip', fmt(S(d.tip)));
    set('data-line', fmt(S(d.line[0])) + ' ' + fmt(S(d.line[1])));
    set('data-bob', fmt(S(d.end)));
    set('data-clip', d.clip);
    set('data-fx', String(fxList.length));
    if (!a.el.hasAttribute('data-float')) set('data-ripple', fmt(S(d.water)));
  }

  /** 一个 canvas.rig：画它所在 svg 里的全部 g.bear。 */
  function paintCanvas(canvas, now, seen) {
    const svg = canvas.closest('svg');
    if (!svg) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) return;
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.round(rect.width * dpr)), h = Math.max(1, Math.round(rect.height * dpr));
    if (canvas.width !== w) canvas.width = w;
    if (canvas.height !== h) canvas.height = h;
    const vb = svg.viewBox.baseVal;
    const c = canvas.getContext('2d');
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, w, h);
    c.imageSmoothingQuality = 'high';
    if (!manifest) return;
    const k = w / vb.width;
    const list = [];
    for (const el of svg.querySelectorAll('g.bear[data-role]')) {
      seen.add(el);
      const a = actors.get(el) ?? newActor(el);
      a.id = actorId(el);
      a.look = readLook(el);
      a.preview = el.dataset.preview !== undefined;
      a.foot = pt(el.dataset.foot) ?? [0, 0];
      a.sx = el.dataset.face === 'left' ? -1 : 1;
      a.bob = friendBob(el);
      const fl = pt(el.dataset.float);
      a.float = fl ? [(fl[0] - a.foot[0]) * a.sx / SCALE, (fl[1] - a.foot[1]) / SCALE] : DEFAULT_FLOAT;
      syncBody(a, a.look);
      syncRod(a, a.look);
      syncFx(a, a.look);
      if (a.body) list.push(a);
    }
    list.sort((p, q) => p.foot[1] - q.foot[1] || p.foot[0] - q.foot[0]);
    for (const a of list) {
      c.setTransform(k, 0, 0, k, -vb.x * k, -vb.y * k);
      c.translate(a.foot[0], a.foot[1] + a.bob);
      c.scale(SCALE * a.sx, SCALE);
      try { drawActor(c, a, now); } catch (err) { a.error = String(err?.message || err); }
      c.globalAlpha = 1;
      c.globalCompositeOperation = 'source-over';
      writeBack(a, now);
    }
    syncFxNodes(canvas, list);
  }

  /** 特效层节点（验收钩子）：每个正在画的部位特效一个空元素，带角色、部位、套、品阶、种类、开始时间。 */
  function syncFxNodes(canvas, list) {
    const host = canvas.parentElement?.querySelector('.fx-nodes');
    if (!host) return;
    const want = new Map();
    for (const a of list) for (const f of a.fxList ?? []) want.set(`${a.id}|${f.kind}|${f.slot}|${f.set}|${f.start}`, { a, f });
    for (const el of [...host.children]) { if (!want.has(el.dataset.key)) el.remove(); else want.delete(el.dataset.key); }
    for (const [key, { a, f }] of want) {
      const el = document.createElement('i');
      el.dataset.key = key;
      el.dataset.actor = a.id;
      el.dataset.slot = f.slot;
      el.dataset.set = f.set;
      el.dataset.tier = f.tier;
      el.dataset.kind = f.kind;
      el.dataset.start = String(f.start);
      host.appendChild(el);
    }
  }

  let frames = 0;
  function tick() {
    const now = performance.now();
    needManifest();
    const seen = new Set();
    for (const canvas of document.querySelectorAll('canvas.rig')) {
      try { paintCanvas(canvas, now, seen); } catch { }
    }
    for (const [el, a] of actors) if (!seen.has(el)) { actors.delete(el); a.fx = null; }
    frames++;
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);

  // ───── 对外 ─────

  function find(id) {
    for (const a of actors.values()) if (a.id === id || (id === 'self' && a.el.dataset.hit === 'character')) return a;
    return null;
  }

  function probe(target) {
    const a = typeof target === 'string' ? find(target) : actors.get(target);
    if (!a || !a.drawn) return null;
    const d = a.drawn, S = p => p && toScene(a, p).map(r2);
    return {
      id: a.id, role: a.body.role, state: a.body.key, look: a.look, art: ROOT + a.body.file, rod: a.rod?.item ? ROOT + a.rod.item.file : 'procedural',
      foot: a.foot, face: a.sx < 0 ? 'left' : 'right', scale: SCALE,
      grip: S(d.grip), rodButt: S(d.butt), rodTip: S(d.tip), lineStart: S(d.line[0]), lineEnd: S(d.line[1]), bob: S(d.end), bobKind: d.bob, float: S(d.water),
      nearPaw: d.paw?.map(S) ?? null, eyes: d.eyes.map(([x, y, w, h]) => ({ center: S([x, y]), w: r2(w * SCALE), h: r2(h * SCALE) })),
      eyesWanted: (a.body.st.eyes || []).map(([u, v]) => S(jointPoint([u * a.body.dims.width, v * a.body.dims.height], a.body.dims, [0, 0], bodyTransform(idle), a.body.st.ground))),
      shadowBottom: r2(a.foot[1] + a.bob + SCALE * d.shadowBase), seat: S(d.seat), mounted: !!a.body.st.mounted,
      display: { width: r2(a.body.dims.width * SCALE), height: r2(a.body.dims.height * SCALE), designHeight: r2(a.body.dims.height), visibleDesignHeight: a.body.visible ? r2(a.body.visible.height) : null },
      footprint: { x: a.foot[0] - 90, y: a.foot[1] - 20, w: 180, h: 40 },
      order: d.order, clip: d.clip, clipElapsed: Math.round(d.elapsed), clipAt: a.clip?.at ?? null,
      anchors: Object.fromEntries(Object.entries(d.anchors).map(([k, p]) => [k, S(p)])),
      fx: (a.fxList ?? []).map(f => ({ ...f })), fxSeeds: a.fx ? Object.fromEntries(Object.entries(a.fx).map(([k, f]) => [k, f && { id: f.id, tier: f.tier, seed: f.seed, idleSeed: f.idleSeed }])) : null,
      liftNo: a.liftNo || 0, liftAt: a.liftAt ?? null, error: a.error ?? null,
    };
  }

  /** 解析一个帽衣状态（不画），给 B14-03 逐个查：返回状态记录和图地址；状态文件没到时先去取，返回 null。 */
  async function resolve(role, hat, cloth) {
    while (!manifest) { needManifest(); await new Promise(r => setTimeout(r, 50)); }
    let data;
    for (let i = 0; i < 400 && !(data = needStates(role)); i++) await new Promise(r => setTimeout(r, 50));
    if (!data) return null;
    const key = (hat.includes('_') ? theme(hat) : hat) + '_' + (cloth.includes('_') ? theme(cloth) : cloth);
    const st = data.states[key];
    return st ? { key, url: ROOT + st.file, ...st } : { key, missing: true };
  }

  return {
    init(ref) { dotnet = ref; needManifest(); if (manifest) ref.invokeMethodAsync('OnRigReady', true).catch(() => { }); },
    ready: () => !!manifest,
    /** 播动作：id 是 g.bear 的 data-actor，本人可以写 'self'。 */
    play(id, name) { const a = find(id); return a ? play(a, name) : false; },
    playEl(el, name) { const a = actors.get(el); return a ? play(a, name) : false; },
    probe,
    resolve,
    clips: Object.fromEntries(Object.entries(CLIPS).map(([k, v]) => [k, v.duration])),
    constants: { SCALE, ROD_SCALE, ROD_ANGLE, missHoldMs: missSeat.hold, missSeatAtMs: missSeat.at },
    /** 加载先后（B14-09）：manifest → states:F0x → image:… → create:角色。 */
    get log() { return loadLog.map(e => ({ ...e })); },
    /** 开发入口：卡住状态文件那一步（只加载基础数据），看角色会不会先被创建。 */
    hold(on) { hold = !!on; return hold; },
    stats() {
      const list = [...actors.values()];
      return {
        manifest: manifestState, actors: list.length, created: list.filter(a => a.created).length, frames,
        fxNodes: list.reduce((n, a) => n + (a.fxList?.length ?? 0), 0), fxSeq,
        bodies: bodies.size, images: [...images.entries()].filter(([, e]) => e.state === 'ok').map(([u]) => u),
        states: [...states.entries()].filter(([, s]) => s.state === 'ok').map(([r]) => r),
        // 整个渲染只有这一个 requestAnimationFrame 循环，特效不另开定时器
        loops: 1,
      };
    },
  };
})();
