// 12 套紫金特效（B14，ART-003-04；角色皮肤与特效接入 V7 §3）。由 js/rig.js 每帧在角色的设计坐标里调用，前后两层夹住角色。
//
// 规则（开发记录 §2.5，美术包 skin-effects.js）：
//   - 每个部位按自己装的那件取套（混搭不继承）；金色件常驻（帽、衣、竿三处，按 idleLag 错开相位），提竿时金帽、金衣、竿身不加新东西，
//     装了金竿才在竿尖、浮标加响应（竿尖先、浮标后）；紫色件没有常驻，提竿时帽、衣、竿、竿尖、浮标按 slotDelay 先后出现，每段 2100 毫秒。
//   - 一次提竿的总时长：装了特效竿 205+2100，只有衣 65+2100，只有帽 2100。每次提竿换新的运动种子，常驻的种子和时间不变。
//   - 没有逐个特效的状态、节点和定时器：每帧按（种子、时间）现算现画，换装就是换一组种子，旧的下一帧就不画了。
// 画法按美术包的 effects-gold.js、effects-purple.js 在这里重写（数据和公式一致，行号见开发记录 §2.5）。
// 包里特效在角色画布的设计坐标里调好；这里也画在设计坐标里，由 rig.js 统一乘角色的场景比例，粒子大小跟着换算。
window.moyuFx = (() => {
  'use strict';
  const { sin, cos, PI, abs, floor } = Math;
  const TAU = PI * 2;
  const clamp = n => Math.max(0, Math.min(1, n));
  const wave = n => sin(PI * clamp(n));
  const frac = n => n - floor(n);
  const smooth = n => { const t = clamp(n); return t * t * (3 - 2 * t); };
  const ease = smooth;

  // 计数器式随机数：同一个种子、同一个序号总是同一个值，前后两层分开画也一致
  function hash(n) {
    n = Math.imul(n ^ (n >>> 16), 0x21f0aaad);
    n = Math.imul(n ^ (n >>> 15), 0x735a2d97);
    return (n ^ (n >>> 15)) >>> 0;
  }
  const drawFor = (seed, cycle, index) => {
    const key = hash(seed ^ Math.imul(cycle + 1, 2654435761) ^ Math.imul(index + 1, 1597334677));
    return ch => hash(key + Math.imul(ch + 1, 2246822519)) / 4294967296;
  };

  let spec = null; // 清单 effects
  let root = '';
  let palettes = {};
  let slotDelay = { hat: 0, body: 65, rod: 30, tip: 110, water: 205 };
  let liftLength = 2100;
  let idleLag = { hat: 0, clothes: 517, rod: 1081 };
  let themeKeys = {};
  const tiles = new Map();
  let sheetsState = 'idle';

  function configure(effects, base) {
    spec = effects;
    root = base;
    palettes = effects.palettes;
    slotDelay = effects.slotDelayMs;
    liftLength = effects.liftLengthMs;
    idleLag = effects.idleLagMs;
    // 和包里一样按套的顺序给每套一个固定键（skin-effects.js themeKeys）
    themeKeys = Object.fromEntries(Object.keys(palettes).map((id, i) => [id, hash(i + 1)]));
  }

  // ───── 贴图：两张共用的图，按小图框切成三级缩小（skin-effects.js loadSheet L80-130） ─────

  async function loadSheet(name, s) {
    const img = new Image();
    img.src = root + s.file;
    await img.decode();
    const k = img.width / s.proofWidth;
    let source = img;
    if (s.alphaFloor) {
      source = document.createElement('canvas');
      source.width = img.width;
      source.height = img.height;
      const c = source.getContext('2d', { willReadFrequently: true });
      c.drawImage(img, 0, 0);
      const rgba = c.getImageData(0, 0, source.width, source.height);
      for (let i = 3; i < rgba.data.length; i += 4) rgba.data[i] = 255 * clamp((rgba.data[i] - s.alphaFloor) / (250 - s.alphaFloor));
      c.putImageData(rgba, 0, 0);
    }
    for (const [key, [x, y, right, bottom]] of Object.entries(s.tiles)) {
      const w = right - x, h = bottom - y, edge = Math.max(w, h);
      const levels = [192, 64, 24].map(size => {
        const tile = document.createElement('canvas');
        tile.width = Math.round(size * w / edge);
        tile.height = Math.round(size * h / edge);
        const c = tile.getContext('2d');
        c.imageSmoothingQuality = 'high';
        if (key === 'wing') {
          // 翅根那边的触角留给身体
          c.beginPath(); c.moveTo(tile.width * 0.28, 0); c.lineTo(tile.width, 0); c.lineTo(tile.width, tile.height);
          c.lineTo(0, tile.height); c.lineTo(0, 0.34 * tile.height); c.clip();
        }
        c.drawImage(source, x * k, y * k, w * k, h * k, 0, 0, tile.width, tile.height);
        return tile;
      });
      tiles.set(key, { levels, w: w / edge, h: h / edge });
    }
  }

  /** 装了紫金件才取两张特效贴图（B14-30 按需）；失败过 3 秒可再取。 */
  function needSheets() {
    if (!spec || sheetsState === 'loading' || sheetsState === 'ok') return;
    sheetsState = 'loading';
    Promise.all(Object.entries(spec.sheets).map(([name, s]) => loadSheet(name, s)))
      .then(() => { sheetsState = 'ok'; })
      .catch(() => { sheetsState = 'fail'; setTimeout(() => { if (sheetsState === 'fail') sheetsState = 'idle'; }, 3000); });
  }

  // ───── 笔刷（skin-effects.js L132-182） ─────

  const lights = new Map();
  function lightTexture(color, star) {
    const key = color + star;
    if (lights.has(key)) return lights.get(key);
    const tile = document.createElement('canvas');
    tile.width = tile.height = 96;
    const b = tile.getContext('2d');
    b.translate(48, 48);
    const bloom = (w, h) => {
      b.save(); b.scale(w, h);
      const g = b.createRadialGradient(0, 0, 0, 0, 0, 1);
      for (const [p, a] of [[0, 'ff'], [0.16, 'bc'], [0.40, '5b'], [0.72, '13'], [1, '00']]) g.addColorStop(p, color + a);
      b.fillStyle = g; b.fillRect(-1, -1, 2, 2); b.restore();
    };
    if (star) {
      bloom(26, 26); bloom(5, 48); bloom(36, 4);
      b.fillStyle = '#fffef2'; b.beginPath(); b.arc(0, 0, 5, 0, TAU); b.fill();
    } else bloom(48, 48);
    lights.set(key, tile);
    return tile;
  }

  function kit(ctx) {
    function sprite(name, x, y, size, rotation = 0, alpha = 1, scaleX = 1, scaleY = 1) {
      const art = tiles.get(name);
      if (!art || size <= 0 || alpha < 0.005) return;
      const w = size * art.w, h = size * art.h;
      const tile = art.levels[size < 9 ? 2 : size < 26 ? 1 : 0];
      ctx.save();
      ctx.translate(x, y); ctx.rotate(rotation); ctx.scale(scaleX, scaleY);
      ctx.globalAlpha = clamp(alpha);
      ctx.drawImage(tile, -w / 2, -h / 2, w, h);
      ctx.restore();
    }
    function shine(star, x, y, r, color, a, rotation) {
      if (a < 0.004 || r <= 0) return;
      const tile = lightTexture(color, star);
      ctx.save();
      ctx.globalAlpha = clamp(star ? a : a * 0.79);
      ctx.globalCompositeOperation = 'lighter';
      ctx.translate(x, y);
      if (rotation) ctx.rotate(rotation);
      ctx.drawImage(tile, -r, -r, 2 * r, 2 * r);
      ctx.restore();
    }
    return { ctx, sprite, glow: (...a) => shine(false, ...a), spark: (...a) => shine(true, ...a) };
  }

  function dot(c, x, y, r, color, alpha) {
    c.globalAlpha = clamp(alpha);
    c.beginPath(); c.arc(x, y, r, 0, TAU); c.fillStyle = color; c.fill();
  }
  function glint(c, x, y, r, color, a) {
    c.globalAlpha = clamp(a);
    c.beginPath();
    c.moveTo(x - r, y); c.quadraticCurveTo(x - 0.45, y - 0.3, x, y - r * 1.3);
    c.quadraticCurveTo(x + 0.45, y - 0.3, x + r, y); c.quadraticCurveTo(x + 0.45, y + 0.3, x, y + r * 1.3);
    c.quadraticCurveTo(x - 0.45, y + 0.3, x - r, y);
    c.fillStyle = color; c.fill();
  }

  // ───── 共用：世界树翼环粒子、反光细粒（skin-effects.js L48-76、L189-248） ─────

  function haloParticles(c, anchors, now, seed) {
    const center = anchors.hat;
    if (!center) return;
    const p = palettes['gold-sun'];
    const l = anchors.haloLeft, r = anchors.haloRight, crown = anchors.haloCrown, base = anchors.haloBase;
    c.save();
    if (l && r && crown && base) {
      c.translate((l[0] + r[0]) * 0.5, (l[1] + r[1]) * 0.5);
      c.transform((r[0] - l[0]) / 70, (r[1] - l[1]) / 70, (base[0] - crown[0]) / 14, (base[1] - crown[1]) / 14, 0, 0);
    } else c.translate(...center);
    for (let i = 0; i < 24; i++) {
      const clock = now / 4150 + 0.16;
      const d = drawFor(seed, floor(clock), i);
      const t = (frac(clock) - 0.21 * d(0)) / (0.60 + 0.16 * d(1));
      if (t <= 0 || t >= 1) continue;
      const a = wave(t) ** 0.65, angle = i * 2.39996 + d(2) * 0.33;
      const settle = smooth(t / 0.33), release = smooth((t - 0.72) / 0.28);
      const x = cos(angle) * (35 + (1 - settle) * 7 + release * 9);
      const y = sin(angle) * 7 + (1 - settle) * 7 - release * (4 + i % 7);
      const alpha = a * (0.48 + 0.52 * sin(t * 6 + i * 0.57) ** 2);
      dot(c, x, y, 0.85 + i % 3 * 0.32, p[1], alpha);
      dot(c, x - 0.2, y - 0.25, 0.62, p[2], alpha);
      if (i % 5 === 0) glint(c, x, y, 2.6, p[2], alpha);
    }
    c.restore();
  }

  function bounce({ ctx, glow, spark, id, anchors, slot, source, time, idle, back, rand }) {
    const [, color, bright] = palettes[id];
    const [x, y] = source;
    const t = time / liftLength;
    const power = idle ? 0.55 + 0.18 * sin(time / 660 + rand(-38) * TAU) : smooth(t / 0.13) * smooth((1 - t) / 0.48);
    if (!power) return;
    if (slot === 'water') {
      if (back) {
        ctx.save(); ctx.translate(x, y + 3); ctx.scale(1, 0.23);
        glow(0, 0, 81, color, power * 0.42); glow(0, 0, 28, bright, power * 0.25);
        ctx.restore();
      }
      return;
    }
    if (slot === 'tip') return;
    const rod = slot === 'rod', hat = slot === 'hat';
    const [dx, dy] = rod ? [anchors.tip[0] - x, anchors.tip[1] - y] : [0, 0];
    if (!back) {
      if (rod) {
        const pos = 0.19 + 0.79 * (idle ? 0.5 - 0.5 * cos(time / 730) : smooth(t / 0.59));
        glow(x + dx * pos, y + dy * pos, 42, color, power * 0.26);
      } else {
        const a = hat && anchors.haloLeft && id === 'gold-sun' ? anchors.haloLeft : source;
        const b = a === source ? a : anchors.haloRight;
        glow((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, hat ? 42 : 59, color, power * (hat ? 0.18 : 0.14));
      }
    }
    if (id === 'gold-whale' || id === 'purple-ink') return;
    const count = rod ? 10 : hat ? 6 : 8;
    for (let i = back ? 0 : 1; i < count; i += 2) {
      const k = -200 - i * 8;
      const clock = idle ? time / (1450 + 1320 * rand(k)) + i * 0.618 : (t - 0.42 * rand(k)) / 0.58;
      if (!idle && (clock <= 0 || clock >= 1)) continue;
      const f = frac(clock), cycle = floor(clock);
      const r = j => rand(k - j, cycle);
      const u = (i + r(1)) / count, side = i % 4 < 2 ? 1 : -1;
      const angle = TAU * (r(2) + f * 0.65);
      let px, py;
      if (rod) {
        const p = 0.21 + 0.79 * u;
        px = x + dx * p + 6 * sin(angle);
        py = y + dy * p + side * (5 + 16 * r(3)) + 6 * cos(angle) - f * (idle ? 9 : 27);
      } else if (hat) {
        px = x + side * (18 + r(3) * 53 + 13 * f) + 9 * sin(angle);
        py = y + (r(4) - 0.5) * 30 - 15 * f + 5 * cos(angle);
      } else {
        px = x + side * (29 + r(3) * 63 + 14 * f) + 10 * sin(angle);
        py = y + 28 * r(4) - 42 * f + 10 * cos(angle);
      }
      const flicker = (0.5 + 0.5 * cos(angle * 3)) ** 5;
      const a = power * wave(f) * (0.46 + 0.54 * r(5));
      glow(px, py, 1.3 + 1.6 * r(6) + 1.5 * flicker, bright, a);
      if (flicker > 0.1) spark(px, py, 4 + 6 * r(7), bright, flicker * a, 0.22 * sin(angle));
    }
  }

  // ───── 金色六套（effects-gold.js） ─────

  const honey = '#ffcc55', pearl = '#fff7ce', blush = '#ffbdb3', aqua = '#82edff';
  const goldPulse = t => ease(t / 0.17) * ease((1 - t) / 0.26);

  function gold(f) {
    const { id, slot, anchors, source, time, idle, rand, sprite, glow, spark, back } = f;
    if (!source || time < 0 || (!idle && time >= 2100)) return;
    const [x, y] = source;
    const hat = slot === 'hat', body = slot === 'body', rod = slot === 'rod', water = slot === 'water';
    // 提竿时帽、衣、竿身照旧常驻，只有竿尖一小段、浮标一长段
    if (!idle && !water && slot !== 'tip') return;
    const lift = water ? (time - 180) / 1920 : time / 1180;
    if (!idle && (lift <= 0 || lift >= 1)) return;
    const [dx, dy] = rod ? [anchors.tip[0] - x, anchors.tip[1] - y] : [0, 0];
    const shaft = Math.atan2(dy, dx);
    const atRod = (u, side = 0) => [x + dx * u - side * sin(shaft), y + dy * u + side * cos(shaft)];
    const behind = (fr, distant) => back === (distant || (rod && fr < 0.29));

    function cast(key, count, period, draw) {
      for (let i = 0; i < count; i++) {
        const index = key * 4096 + i * 32;
        const clock = idle && id === 'gold-hour' ? time / 5300 + (hat ? 0.43 : rod ? 0.56 : 0)
          : time / (period * (0.90 + 0.20 * rand(index))) + i * 0.618034 + rand(index + 1) * 0.33;
        const cycle = idle ? floor(clock) : 0;
        const r = k => rand(index + 2 + k, cycle);
        const spread = (i + 0.16 + 0.68 * r(0)) / count;
        const delay = (count === 1 ? 0.09 : 0.32) * r(1);
        const t = idle ? frac(clock) / (0.80 + 0.19 * r(2)) : (lift - delay) / ((1 - delay) * (0.72 + 0.27 * r(2)));
        if (t <= 0 || t >= 1) continue;
        draw(t, goldPulse(t), r, i, spread);
      }
    }
    function gleam(u, v, size, color, alpha, phase) {
      const flash = (0.5 + 0.5 * cos(phase)) ** 6;
      if (alpha < 0.015) return;
      glow(u, v, size * 1.65, color, alpha * (0.23 + 0.38 * flash));
      if (flash > 0.04) spark(u, v, size * 0.36, pearl, flash * alpha, 0.19 * sin(phase));
    }
    function falling(name, u, v, size, t, a, r, color) {
      const turn = TAU * r(3) + t * (4 + 5 * r(4));
      const angle = 0.32 + (r(5) - 0.5) * 2.4 + 0.8 * sin(turn);
      gleam(u, v, size * 0.68, color, a, turn * 2 + 0.45);
      sprite(name, u, v, size, angle, a, r(6) > 0.5 ? 1 : -1, 0.48 + 0.52 * abs(cos(turn)));
    }
    function shower(name, color, count, size) {
      cast(6, count, 1800, (t, a, r, i, fr) => {
        if (back !== (i % 3 === 0)) return;
        const side = i % 2 ? 1 : -1;
        const u = x + side * ((water ? 24 : 8) * fr + (9 + fr * (water ? 41 : 32)) * ease(t / 0.86));
        const v = y + 6 * r(5) - sin(PI * t) * (14 + r(6) * (water ? 47 : 28)) + (water ? 0 : 15 * t * t);
        falling(name, u + 5 * sin(7 * t + i), v, size * (0.5 + 0.74 * r(7)), t, a * (back ? 0.58 : 0.95), r, color);
      });
    }

    switch (id) {
      case 'gold-sun': {
        if (hat) {
          const left = anchors.haloLeft, right = anchors.haloRight;
          const span = left && right ? right[0] - left[0] : 46;
          const cy = left && right ? (left[1] + right[1]) * 0.5 : y;
          const cx = left && right ? (left[0] + right[0]) * 0.5 : x;
          if (back) glow(cx, cy, span * 1.4, honey, 0.31 + 0.1 * cos(time / 697));
          cast(1, 2, 5500, (t, a, r, i) => {
            if (back !== (i % 3 !== 1)) return;
            const s = i % 2 ? 1 : -1;
            falling('feather', cx + s * (span * 0.79 + 8 + 46 * t + 11 * sin(t * 8 + r(3) * TAU)), cy - 5 + sin(t * 6 + i) * 6 - 13 * sin(t * PI) + 64 * t * t, 12 + r(4) * 13, t, 0.94 * a, r, pearl);
          });
        } else if (body) {
          // 金叶绕根座远近错落：远的一半在角色后面，近的一半在前面
          cast(2, 10, 7700, (t, a, r, i, fr) => {
            const az = TAU * (fr + 0.08 * r(3) + t * 0.71) + 0.16 * sin(8 * t + i);
            const z = sin(az), depth = (1 + z) / 2;
            if (back !== (z < 0)) return;
            const breeze = sin(7 * t + r(6) * TAU);
            falling('leaf', x + (86 + 39 * r(4) + 7 * breeze) * cos(az), y - 5 + (21 + 14 * r(5)) * z + 16 * breeze, (8 + 11 * r(8)) * (0.67 + 0.58 * depth), t, a * (0.53 + 0.47 * depth), r, honey);
          });
        } else if (rod) {
          cast(3, 5, 3700, (t, a, r, i, fr) => {
            if (!behind(fr, i % 4 === 3)) return;
            const sway = sin(7 * t + TAU * r(3));
            const [u, v] = atRod(0.17 + 0.83 * fr, (i % 3 ? -1 : 1) * (4 + 7 * r(4) + 4 * sway));
            falling('leaf', u, v - 6 * t, 10 + 9 * r(5), t, a * (0.53 + 0.47 * cos(9 * t + i) ** 2), r, honey);
          });
        } else shower('leaf', honey, water ? 7 : 5, 16);
        return;
      }
      case 'gold-crane': {
        if (body || water) {
          // 一只纸鹤从圆台两侧的绣鹤里展开飞出；提竿后从浮标旁滑过
          cast(1, 1, 6000, (t, a, r) => {
            if (back) return;
            const side = water || r(5) < 0.5 ? -1 : 1;
            const u = x + side * ((water ? 0 : 29) + r(3) * 14 + t * (water ? 102 : 65) + 8 * sin(PI * t));
            const v = y + (water ? 0 : 9) - t * (water ? 90 : 44) - sin(t * PI) * (18 + 22 * r(4)) + 4 * sin(12 * t);
            const size = (water ? 45 : 30) * (0.68 + r(6) * 0.45);
            glow(u, v, size * 0.94, blush, a * 0.34);
            sprite('crane', u, v, size, side * (-0.22 - 0.37 * cos(PI * t) + 0.08 * sin(12 * t)), a, side);
            gleam(u - side * size * 0.27, v, size * 0.33, pearl, a, 15 * t);
          });
        }
        if (water || slot === 'tip') shower('petal', blush, water ? 7 : 5, 12);
        else cast(2, rod ? 5 : hat ? 3 : 4, hat ? 5400 : 4300, (t, a, r, i, fr) => {
          if (!behind(fr, i % 3 === 0)) return;
          const gust = sin(8 * t + r(3) * TAU), feather = i % 4 === 0;
          let u, v;
          if (hat) { u = x - 12 + r(5) * 42 - 71 * t + 16 * gust; v = y - 12 - 26 * sin(PI * t) + 47 * t * t + 21 * r(4); }
          else if (rod) { [u, v] = atRod(0.17 + 0.81 * fr, 0.5 - 12 * sin(6 * t + i)); v -= 15 * t; u += t * 12; }
          else { u = x + (i % 2 ? 1 : -1) * (39 + 60 * t + 12 * gust); v = y + 8 * sin(t * 7 + i) - t * (17 + r(6) * 31); }
          falling(feather ? 'feather' : 'petal', u, v, (feather ? 20 : 10) * (0.67 + 0.53 * r(7)), t, a, r, blush);
        });
        return;
      }
      case 'gold-whale': {
        if (body || water) cast(1, 1, 7100, (t, a, r) => {
          if (back !== body) return;
          const side = water ? 1 : -1;
          const u = water ? x + side * (122 * t - 71) : x - 51 - t * 51 - 13 * sin(t * PI);
          const v = water ? y - 3 - (53 + 18 * r(3)) * sin(t * PI) : y - 14 - 98 * t + 8 * sin(t * 8);
          const size = water ? 55 : 38 + 5 * r(5);
          const pitch = water ? -0.74 * cos(t * PI) : -0.54 + 0.17 * sin(t * 8);
          glow(u, v, size * 0.84, aqua, a * 0.48);
          sprite('whale', u, v, size, side * pitch, a, side);
          for (let j = 1; j <= 2; j++) sprite('bubble', u - side * size * (0.26 + 0.41 * j / 2), v - 6 * j + 6 * sin(12 * t + j), 8 - j, 0, a * 0.8);
        });
        // 小泡各在自己的高度破开，碎成细珠
        cast(2, water ? 11 : hat ? 6 : rod ? 8 : body ? 8 : 7, 3600, (t, a, r, i, fr) => {
          if (!behind(fr, i % 3 === 0)) return;
          const side = i % 2 ? 1 : -1;
          const pop = 0.74 + 0.13 * r(3);
          const rising = Math.min(1, t / pop);
          const sway = sin(7 * rising + TAU * r(5)) * (3 + 6 * r(6));
          let u = x, v = y;
          if (hat) { u += side * (12 + 48 * r(4) + 18 * rising); v += 3 + 33 * r(7) - rising * (18 + 32 * r(8)); }
          else if (body) { u -= 40 + 39 * fr + rising * (18 + 27 * r(6)); v += 18 - 29 * r(7) - rising * (26 + 52 * r(8)); }
          else if (rod) { [u, v] = atRod(0.18 + 0.82 * fr, -2 + 9 * r(4)); v -= rising * (14 + 34 * r(8)); }
          else { u += (fr - 0.5) * (water ? 116 : 35) + (fr - 0.5) * 26 * rising; v += 7 * r(7) - rising * (21 + (water ? 66 : 30) * r(8)); }
          u += sway;
          const size = (6 + 16 * r(9) ** 2) * (water ? 1.23 : 1) * (0.25 + 0.75 * ease(t / 0.36));
          if (t < pop) {
            glow(u, v, size * 1.1, aqua, 0.26 * a);
            sprite('bubble', u, v, size * (1 + 0.16 * ease((t - pop + 0.05) / 0.05)), sway * 0.02, ease(t / 0.12) * 0.94);
          } else {
            const q = (t - pop) / (1 - pop);
            glow(u, v, size, aqua, 0.47 * (1 - q) ** 4);
            for (let j = 0; j < 2; j++) {
              const angle = TAU * r(11 + j), d = size * (0.32 + 0.67 * ease(q / 0.85) * r(15 + j));
              sprite('bubble', u + d * cos(angle), v + d * sin(angle) + 7 * q * q, size * (0.29 - q * 0.18), 0, (1 - q) ** 2);
            }
          }
        });
        return;
      }
      case 'gold-hour': {
        if (water || body) {
          // 沙漏停住、翻面，再漏第二轮
          cast(1, 1, 6300, (t, a, r) => {
            if (back) return;
            const u = x + (water ? 14 * sin(5 * t) : -59 - 29 * sin(t * PI));
            const v = y + (water ? -64 * sin(t * PI) : 23 - 12 * t + 5 * sin(8 * t));
            const size = water ? 40 : 22, flip = ease((t - 0.32) / 0.23);
            glow(u, v, size, honey, 0.51 * a);
            sprite('hourglass', u, v, size, PI * flip + 0.13 * sin(6 * t), a);
            gleam(u, v - 2, size * 0.45, pearl, a, 12 * (t - 0.54));
            for (let j = 0; j < 5; j++) {
              const grain = frac(j * 0.618 + 2.8 * t);
              spark(u + (r(j + 4) - 0.5) * (3 + grain * 18), v + size * 0.39 + grain * 22, 1.7, honey, a * sin(grain * PI) * (1 - sin(flip * PI)), grain);
            }
          });
          return;
        }
        if (slot === 'tip') {
          if (!back) cast(3, 6, 1200, (t, a, r, i, fr) => gleam(x + 6 + (26 * fr + 8) * t, y - (8 + 18 * r(3)) * sin(t * PI) + 14 * t * t, 6 + 5 * r(4), honey, a, t * TAU + i));
          return;
        }
        cast(2, 1, 4900, (t, a, r) => {
          if (back) return;
          const side = r(0) < 0.5 ? 1 : -1;
          let u, v;
          if (rod) [u, v] = atRod(0.43 + 0.5 * ease(t), side * (7 + 12 * sin(t * PI)));
          else { u = x + side * (37 + 8 * r(3) + 22 * t + 6 * sin(6 * t)); v = y + 17 * r(4) - 31 * t + 9 * sin(t * PI * 2); }
          const size = (hat ? 17 : 12) + r(5) * 6, tick = t * 8;
          const angle = side * (floor(tick) + ease(frac(tick) / 0.43)) * PI / 6;
          glow(u, v, size, honey, 0.29 * a);
          sprite('gear', u, v, size, angle, a * 0.93);
          if (hat) {
            const ux = u + side * 0.61 * size, vy = v - 0.31 * size;
            sprite('gear', ux, vy, size * 0.55, -angle * 2 + 0.32, a * 0.9);
            gleam(ux, vy, size * 0.4, pearl, a, tick * TAU);
          }
          for (let j = 0; j < 3; j++) {
            const phase = frac(2 * t + r(6 + j));
            spark(u + side * size * (r(11 + j) - 0.5), v + phase * size, 1 + 1.5 * r(16 + j), honey, a * sin(phase * PI), angle);
          }
        });
        return;
      }
      case 'gold-wish': {
        if (body || water) cast(1, 1, 6500, (t, a, r) => {
          if (back) return;
          const side = r(0) < 0.5 ? 1 : -1, breeze = sin(t * 6 + r(4) * TAU);
          const u = x + side * ((body ? 64 : 18 * r(3)) + t * 35) + breeze * 11;
          const v = y + (body ? 18 : 0) - r(5) * 15 - t * (body ? 82 : 106) - 5 * sin(t * 7);
          const size = (water ? 32 : 22) * (0.94 + 0.16 * r(6)) * (1 - 0.32 * t);
          glow(u, v, size * 1.30, '#ff9446', a * (0.42 + 0.18 * sin(t * 10)));
          sprite('lantern', u, v, size, 0.21 * breeze, a);
          glow(u, v, size * 0.38, pearl, a * (0.28 + 0.24 * sin(18 * t)));
        });
        if (!idle) { shower('petal', honey, water ? 7 : 5, 11); return; }
        cast(2, hat ? 4 : rod ? 6 : 4, 4400, (t, a, r, i, fr) => {
          if (!behind(fr, i % 3 === 0)) return;
          const blossom = !body && i === 1, side = i % 2 ? 1 : -1;
          let [u, v] = rod ? atRod(0.21 + 0.79 * fr) : [x, y];
          u += (hat ? 47 : body ? 51 : 4) * side + side * (7 + r(3) * 15) * t + 7 * sin(t * 7 + i);
          v += (body ? 12 : 0) + 9 * r(5) - sin(t * PI) * (13 + r(4) * 24) + 17 * t;
          if (blossom) { glow(u, v, 16, honey, 0.45 * a); sprite('blossom', u, v, (11 + 7 * r(6)) * ease(t / 0.23), 0.77 * t + i, a); }
          else falling('petal', u, v, 6 + 7 * r(7), t, a, r, honey);
        });
        return;
      }
      case 'gold-koi': {
        if (water || body) cast(1, 1, 5900, (t, a, r) => {
          const side = !water || r(0) < 0.5 ? -1 : 1;
          if (back) return;
          const u = water ? x + side * (2 * t - 1) * 71 : x - 42 - 66 * t;
          const rise = water ? 46 + 44 * r(3) : 17 + 12 * r(3);
          const v = y + 5 - rise * sin(t * PI);
          const angle = -side * Math.atan(rise * PI * cos(t * PI) / (water ? 142 : 66));
          const size = water ? 49 : 27;
          glow(u, v, size * 0.84, '#ffa368', a * 0.46);
          sprite('koi', u, v, size, angle, a, side);
          for (let j = 1; j <= 2; j++) {
            const lag = 0.10 + j * 0.045;
            if (t > lag) sprite('scale', u - side * (water ? 142 : 66) * lag, y + 7 - rise * sin((t - lag) * PI), 10 - j, 5 * t + j, a * (1 - j / 6) * ease((t - lag) / 0.10));
          }
        });
        if (water || slot === 'tip') shower('scale', '#ffad61', water ? 7 : 5, 12);
        else cast(2, rod ? 6 : body ? 5 : 3, 3800, (t, a, r, i, fr) => {
          if (!behind(fr, i % 4 === 0)) return;
          const side = i % 2 ? 1 : -1, swirl = sin(8 * t + i);
          let u, v;
          if (rod) [u, v] = atRod(0.23 + 0.74 * fr, side * (8 + 13 * r(4) + swirl * 6));
          else if (hat) { u = x + 12 + 67 * t + 13 * r(4); v = y - 11 + 21 * t + 9 * swirl - 20 * sin(t * PI) - 11 * r(5); }
          else { u = x + side * (39 + 31 * t + 9 * swirl); v = y + 18 * r(4) - sin(t * PI) * (19 + 22 * r(5)); }
          falling('scale', u, v, 7 + 6 * r(6), t, a, r, '#ffaf60');
        });
      }
    }
  }

  // ───── 紫色六套（effects-purple.js） ─────

  const ppulse = (t, attack = 0.16, release = 0.61) => ease(t / attack) * ease((1 - t) / (1 - release));
  const shaftAt = ({ grip, tip }, u) => [grip[0] + (tip[0] - grip[0]) * u, grip[1] + (tip[1] - grip[1]) * u];

  function site({ slot, source, anchors, back }, u) {
    const [x, y] = source, d = u - 0.5;
    switch (slot) {
      case 'rod': return shaftAt(anchors, back ? 0.12 + 0.84 * u : 0.38 + 0.58 * u);
      case 'water': return [x + d * 64, y + 6 * d];
      case 'tip': return [x + d * 35, y - 6];
      case 'hat': return [x + d * 54 - 12, y - 9 + 8 * d * d];
      default: return u < 0.64 ? [anchors.hip[0] - 5 + 22 * u, anchors.hip[1] + 60 * u] : [x + d * 28, y + 6];
    }
  }

  function scatter(f, count, minLife, maxLife, draw) {
    for (let i = 0; i < count; i++) {
      if (f.back !== (i % 3 === 0)) continue;
      const r = j => f.rand(60 + i * 16 + j);
      const life = minLife + (maxLife - minLife) * r(0);
      const u = (i + r(1)) / count;
      const delay = i < 2 ? r(2) * 60 : (2100 - life) * (0.68 * r(2) + 0.32 * u);
      const t = (f.time - delay) / life;
      if (t <= 0 || t >= 1) continue;
      const [x, y] = site(f, u);
      draw(x, y, t, r, ppulse(t) * (f.back ? 0.72 : 1), u);
    }
  }

  function streamers(ctx, x, y, size, angle, phase, alpha) {
    ctx.save(); ctx.translate(x, y); ctx.rotate(angle); ctx.scale(size, size);
    for (const side of [-1, 1]) {
      const left = [], right = [];
      for (let i = 0; i <= 18; i++) {
        const u = i / 18, w = phase - u * 6 + side * 0.48;
        const a = side * 0.19 * u - 0.34 * u * u + 0.18 * u * sin(w);
        const b = 0.45 + (0.88 + 0.17 * side) * u + 0.07 * u * cos(w);
        const half = (0.014 + 0.03 * abs(cos(w * 0.68))) * (1 - 0.45 * u);
        left.push([a - half, b]); right.push([a + half, b]);
      }
      const silk = ctx.createLinearGradient(0, 0.46, 0, 1.57);
      silk.addColorStop(0, side === 1 ? '#fff1c3' : '#ef9dbb');
      silk.addColorStop(0.6, side === 1 ? '#ffd48a' : '#be8bdb');
      silk.addColorStop(1, '#ffc6ed47');
      ctx.beginPath();
      for (const p of [...left, ...right.reverse()]) ctx.lineTo(...p);
      ctx.closePath(); ctx.globalAlpha = alpha; ctx.fillStyle = silk; ctx.fill();
    }
    ctx.restore();
  }

  function kites(f) {
    const { slot, source: [x, y], anchors, time, back, rand, sprite, glow, spark } = f;
    const [hx, hy] = anchors.hip, [rx, ry] = shaftAt(anchors, 0.32);
    const fly = (a, b, dx, dy, size, delay, key) => {
      const t = (time - delay) / (2000 - delay);
      if (t <= 0 || t >= 1) return;
      const phase = rand(key) * PI, u = 1 - (1 - t) ** 2;
      const sway = sin(t * 8 + phase), bank = cos(t * 8 + phase);
      const px = a + dx * ease(t) + sway * size * 0.29, py = b - (dy + rand(key + 1) * 10) * u + size * 0.25 * sin(t * 7);
      const light = ppulse(t, 0.105, 0.68);
      glow(px, py, size * 0.90, '#ffd6f2', light * 0.40);
      const edge = size * (0.65 + 0.35 * sin(t * PI)), tilt = 0.25 * bank + dx * 0.004, yaw = 1 - 0.23 * sway * sway;
      streamers(f.ctx, px, py, edge, tilt, phase + 10 * t, light);
      sprite('kite', px, py, edge, tilt, light, yaw);
      spark(px + size * 0.06, py - size * 0.26, 4, '#fff9c9', light * ease(bank), 0.24);
    };
    if (slot === 'hat' && !back) glow(x, y, 20, '#ffd199', ppulse(time / 1070) * 0.55);
    if (slot === 'body' && back) fly(hx, hy + 16, -39, 54, 19, 105, 2);
    if (slot === 'rod' && !back) fly(rx + 31, ry, 64 + rand(3) * 35, 97, 33, 0, 4);
    if (slot === 'water' && !back) glow(x, y, 17, '#ffc59f', ppulse((time - 510) / 1250) * 0.45);
    scatter(f, slot === 'rod' ? 7 : 3, 660, 1350, (a, b, t, r, light) => {
      const gust = slot === 'rod' ? 1 : slot === 'hat' || slot === 'body' ? -1 : r(3) > 0.5 ? 1 : -1;
      const phase = r(4) * PI * 2 + t * 6;
      const px = a + gust * (15 + 42 * r(5)) * t + 12 * cos(phase), py = b - (18 + 46 * r(6)) * t - 12 * sin(t * PI) + 6 * sin(phase);
      sprite('windleaf', px, py, 6 + r(7) * 8, 0.5 + phase * 0.85, light, 0.30 + 0.70 * abs(cos(phase)), 1);
      spark(px + 3, py - 3, 5, '#fffac4', light * ease(cos(phase)));
    });
  }

  function moths(f) {
    const { slot, source: [x, y], anchors, time, rand, back, sprite, glow, spark } = f;
    if (!back) {
      const light = ppulse(time / 1540, 0.15, 0.44);
      if (slot === 'hat') for (const d of [-30, 30]) { glow(x + d, y - 23, 22, '#ffb76b', 0.47 * light); spark(x + d, y - 24, 6, '#ffedd6', light, 0.2); }
      if (slot === 'rod') for (let i = 0; i < 4; i++) {
        const [a, b] = shaftAt(anchors, 0.28 + 0.19 * i), on = ppulse((time - i * 142) / 650, 0.28, 0.44);
        glow(a, b, 19, '#ffb255', on * 0.47); spark(a, b, 5, '#ffe2ad', on, 0.16);
      }
      if (slot === 'tip' || slot === 'body') {
        const main = slot === 'tip';
        const t = (time - (main ? 140 : 0)) / (main ? 1840 : 1350);
        if (t > 0 && t < 1) {
          // 两翼错时开合：拍一下、再长长地滑翔
          const [a, b] = main ? [x - 38, y] : [anchors.hip[0] - 10, anchors.hip[1]];
          const phase = rand(2) * PI * 2, rise = ease(t * 1.6);
          const px = a + (main ? 76 : -45) * ease(t) + sin(phase + t * 8) * 14;
          const py = b - (main ? 69 + rand(3) * 18 : 40) * rise - 9 + cos(phase + t * 13) * 6;
          const beat = phase + PI * (12 * t - 4.3 * t * t);
          const alpha = ppulse(t, 0.16, 0.65), size = (main ? 35 : 20) * (0.86 + 0.14 * sin(PI * t));
          const roll = 0.23 * sin(t * 9 + phase) + (main ? 0.22 : -0.4);
          glow(px, py, size, '#ffafcb', 0.40 * alpha);
          const c = f.ctx;
          c.save(); c.translate(px, py); c.rotate(roll);
          for (const side of [-1, 1]) {
            const flex = cos(beat + side * 0.31);
            const spread = 0.98 - 0.50 * ((1 - flex) * 0.5) ** 2.7 + 0.045 * side * sin(t * 6);
            c.save(); c.transform(side * spread, 0.13 * sin(beat + side * 0.2), 0, 1, 0, 0);
            sprite('wing', size * 0.253, 0, size * 0.72, 0, alpha);
            c.restore();
            c.globalAlpha = alpha;
            c.beginPath(); c.moveTo(0, -size * 0.075); c.quadraticCurveTo(side * size * 0.04, -size * 0.29, side * size * 0.115, -size * 0.3);
            c.lineCap = 'round'; c.lineWidth = size * 0.024; c.strokeStyle = '#835346'; c.stroke();
          }
          sprite('thorax', 0, size * 0.049, size * 0.34, 0, alpha);
          c.restore();
          spark(px - size * 0.27, py - size * 0.25, 4.3, '#fff5c2', alpha * ease(cos(beat)), 0.2);
        }
      }
    }
    scatter(f, slot === 'rod' ? 5 : 2, 870, 1350, (a, b, t, r, light) => {
      const wind = t * 5 + r(3) * 6;
      sprite('feather', a + 13 * cos(wind) + (slot === 'body' ? -22 : 17) * t, b - 9 - (18 + 23 * r(4)) * (slot === 'hat' ? 0.55 : 1) * sin(t * 2.65), 7 + 7 * r(5), wind * 0.7, light * 0.91, 0.68 + 0.32 * cos(wind));
    });
  }

  /** 紫电：每一跳从接触点长出去、近端分叉、从尾巴擦掉；程序逐帧画线，不盖竿身。 */
  function steel(f) {
    const { slot, ctx, source: [x, y], time, rand, anchors, back, glow, spark } = f;
    if (back) return;
    function leap(a, b, c2, d, delay, life, key, width, branch) {
      const t = (time - delay) / life;
      if (t <= 0 || t >= 1) return;
      const len = Math.hypot(c2 - a, d - b);
      const start = ease((t - 0.45) / 0.54), end = ease(t / 0.31);
      const side = rand(key) > 0.5 ? 1 : -1;
      const energy = ppulse(t, 0.08, 0.52) * (0.84 + 0.16 * cos(13 * t));
      const amp = Math.min(7, len * 0.12);
      const nodes = [[0, 0], [0.19, 0.34], [0.36, -0.52], [0.49, -0.26], [0.58, 0.7], [0.74, -0.24], [0.87, 0.23], [1, 0]];
      const points = nodes.map(([u, h], i) => [u * len, amp * side * h * (0.73 + rand(key + 1 + i) * 0.54 + 0.26 * sin(11 * t + i * 5))]);
      ctx.save();
      ctx.translate(a, b); ctx.rotate(Math.atan2(d - b, c2 - a));
      ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      const stroke = (path, w, alpha) => {
        ctx.beginPath();
        for (let i = 0; i < path.length; i++) {
          const [u, v] = path[i];
          if (!i) ctx.moveTo(u, v);
          else if (i === path.length - 1) ctx.lineTo(u, v);
          else {
            const [nx, ny] = path[i + 1];
            ctx.lineTo(u * 0.89 + path[i - 1][0] * 0.11, v * 0.89 + path[i - 1][1] * 0.11);
            ctx.quadraticCurveTo(u, v, 0.89 * u + 0.11 * nx, 0.89 * v + 0.11 * ny);
          }
        }
        for (const [s, color, op] of [[6, '#867dff', 0.16], [2.65, '#999fff', 0.68], [1, '#e5fcff', 1]]) {
          ctx.globalAlpha = alpha * op; ctx.strokeStyle = color; ctx.lineWidth = w * s; ctx.stroke();
        }
      };
      const visible = [];
      for (let j = 1; j < points.length; j++) {
        const [u, v] = points[j - 1], [p, q] = points[j];
        const lo = Math.max(start * len, u), hi = Math.min(end * len, p);
        if (hi <= lo) continue;
        if (!visible.length) visible.push([lo, v + (lo - u) * (q - v) / (p - u)]);
        visible.push([hi, v + (hi - u) * (q - v) / (p - u)]);
      }
      if (visible.length > 1) stroke(visible, width, energy);
      if (branch && t > 0.2 && t < 0.76) {
        const [u, v] = points[4], g = ease((t - 0.2) / 0.27);
        stroke([[u, v], [u + 5 * g, v + side * 6 * g], [u + 9 * g, v + side * 5 * g], [u + 14 * g, v + side * 13 * g]], width * 0.67, ppulse((t - 0.2) / 0.56, 0.19, 0.48) * 0.92);
      }
      const head = visible.at(-1);
      if (head) { glow(...head, 13, '#70bbff', energy * 0.54); spark(...head, 5, '#dffaff', energy, 0.3); }
      ctx.restore();
    }
    if (slot === 'rod') {
      for (let i = 0; i < 3; i++) {
        const from = shaftAt(anchors, 0.11 + i * 0.29), to = shaftAt(anchors, 0.11 + (i + 1) * 0.29);
        leap(from[0], from[1] - 4, to[0], to[1] - (4 + 5 * rand(76 + i)), 94 + 147 * i, 350, i * 15, 1.05, i === 1);
      }
      const [a, b] = shaftAt(anchors, 0.69);
      leap(a, b - 4, x + 0.38 * (anchors.tip[0] - x), y + 0.38 * (anchors.tip[1] - y) - 7, 1002, 310, 53, 0.78, false);
    } else if (slot === 'tip') {
      const after = ppulse((time - 408) / 908, 0.16, 0.46);
      glow(x, y, 21, '#86afff', after * 0.48); spark(x, y, 6, '#c5f6ff', after * 0.92, 0.15);
      leap(x, y, x + 26 + rand(9) * 21, y - 23 - 16 * rand(10), 425, 440, 12, 1.12, true);
      leap(x, y, x + 19 + rand(27) * 23, y + 8, 853, 247, 29, 0.77, false);
    } else if (slot === 'water') {
      const side = rand(2) < 0.5 ? 1 : -1;
      leap(x, y - 2, x + side * 31, y - 17 - rand(26) * 14, 817, 355, 14, 0.9, true);
      glow(x, y, 19, '#a9daff', 0.45 * ppulse((time - 780) / 810, 0.18, 0.35));
    } else {
      const hat = slot === 'hat';
      const [a, b] = hat ? [x - 24, y - 6] : [anchors.hip[0] + 26, anchors.hip[1] + 21];
      leap(a, b, a + (hat ? 31 : -23), b - (hat ? 7 : 12), hat ? 0 : 66, hat ? 322 : 248, 31, 0.84, false);
      glow(a, b, 19, '#b7aaff', 0.42 * ppulse(time / 533, 0.16, 0.33));
    }
    scatter(f, slot === 'tip' ? 4 : 2, 490, 860, (a, b, t, r, light) => {
      const angle = PI * (1 + r(4)), dist = (11 + 27 * r(5)) * (1 - (1 - t) ** 3);
      spark(a + cos(angle) * dist, b + sin(angle) * dist + 8 * t * t, 3 + 3 * r(6), '#bdeaff', light, 0.4 * t);
    });
  }

  /** 无叶托的双尖紫晶：两圈六边形随旋转投影，切面明暗跟着光的角度。 */
  function prism(ctx, x, y, h, angle, spin, alpha, wide) {
    const width = wide ? 0.29 : 0.19;
    const ring = Array.from({ length: 6 }, (_, i) => { const a = i * PI / 3 + spin; return { x: width * sin(a), z: cos(a) }; });
    const faces = ring.map((p, i) => { const q = ring[(i + 1) % 6]; return { p, q, z: (p.z + q.z) / 2, normal: i * PI / 3 + spin + PI / 6 }; }).filter(fc => fc.z > 0);
    ctx.save(); ctx.translate(x, y); ctx.rotate(angle); ctx.scale(h, h);
    ctx.lineWidth = 0.023; ctx.lineJoin = 'round';
    const facet = (pts, base, shine) => {
      ctx.beginPath();
      for (const [u, v] of pts) ctx.lineTo(u, v);
      ctx.closePath();
      ctx.globalAlpha = alpha * 0.92; ctx.fillStyle = base; ctx.fill();
      ctx.globalAlpha = alpha * shine; ctx.fillStyle = '#fffbfd'; ctx.fill();
      ctx.globalAlpha = alpha * 0.70; ctx.strokeStyle = '#e9dfff'; ctx.stroke();
    };
    for (const { p, q, normal } of faces) {
      const a = [p.x, -0.20 + 0.067 * p.z], b = [q.x, -0.20 + 0.067 * q.z];
      const c = [q.x, 0.25 + 0.055 * q.z], d = [p.x, 0.25 + 0.055 * p.z];
      const flash = Math.max(0, cos(normal + 0.4)) ** 10;
      facet([a, b, c, d], sin(normal) < 0 ? '#b992eb' : '#9974d5', 0.64 * flash);
      facet([[0.02, -0.53], a, b], '#edbfff', 0.22 + 0.75 * flash);
      facet([c, d, [-0.02, 0.52]], sin(normal) > 0.1 ? '#c3bbfb' : '#99ddf1', 0.42 * flash);
    }
    ctx.restore();
  }

  function quartz(f) {
    const { slot, source: [x, y], rand, time, back, glow, spark, anchors, ctx } = f;
    const bud = (a, b, size, delay, life, lean, key, gem = false) => {
      const t = (time - delay) / life;
      if (t <= 0 || t >= 1) return;
      const growth = ease(t / 0.24), release = ease((t - 0.3) / 0.7);
      const light = ppulse(t, 0.14, 0.65), phase = rand(key) * PI * 2, wobble = sin(t * 6 + phase);
      const tilt = lean + 0.18 * wobble + release * (lean * 1.7 + 0.65 * wobble);
      const h = size * (0.28 + 0.72 * growth) * (1 - 0.4 * release);
      const px = a + sin(lean) * h * 0.43 + release * (lean * 34 + 11 * wobble);
      const py = b - growth * h * 0.52 - (27 + rand(key + 1) * 24) * release + 4 * release * cos(phase + t * 9);
      glow(px, py, h * 1.23, '#e5afff', light * 0.53);
      prism(ctx, px, py, h, tilt, phase + t * 3.8, light, gem);
      spark(px + h * 0.17, py - h * 0.19, h * 0.4, '#fff6fe', ppulse((t - 0.15) / 0.54, 0.27, 0.32), 0.24);
    };
    if (!back) {
      if (slot === 'hat') bud(x - 22, y - 2, 13, 0, 980, -0.56, 1, true);
      if (slot === 'body') bud(x - 9, y + 1, 16, 105, 1090, -0.84, 3);
      if (slot === 'rod') for (let i = 0; i < 3; i++) {
        const [a, b] = shaftAt(anchors, 0.34 + 0.22 * i), shine = ppulse((time - i * 186) / 595, 0.24, 0.34);
        glow(a, b - 5, 21, '#e3bcff', shine * 0.52); spark(a + 3, b - 8, 7, '#fff4fe', shine, 0.26);
        bud(a, b - 7, [12, 16, 13][i], 50 + i * 186, 950, 0.1 + 0.22 * i, 5 + 2 * i, i === 1);
      }
      if (slot === 'tip') { bud(x + 6, y - 3, 21, 420, 1370, 0.31, 15, true); bud(x + 15, y - 6, 12, 660, 1120, 0.88, 19); }
      if (slot === 'water') bud(x - 7, y - 3, 15, 855, 1050, -0.43, 23, true);
    }
    scatter(f, slot === 'rod' ? 5 : 2, 620, 1030, (a, b, t, r, light) => {
      const theta = r(3) * PI, reach = (14 + 29 * r(4)) * ease(t);
      const px = a + cos(theta) * reach, py = b - sin(theta) * reach - 9 * sin(t * PI), roll = t * 5 + r(5) * 6;
      prism(ctx, px, py, 5 + 4 * r(6), roll, roll * 0.6, light, false);
      spark(px, py, 4, '#d5faff', ease(sin(roll)) * light);
    });
  }

  function market(f) {
    const { slot, source: [x, y], anchors, rand, time, back, sprite, glow, spark } = f;
    const rod = slot === 'rod', tip = slot === 'tip', body = slot === 'body';
    if (!back) {
      const light = ppulse(time / 1470, 0.11, 0.44);
      const [a, b] = rod ? shaftAt(anchors, 0.39 + 0.48 * ease(time / 880)) : [x, y];
      glow(a, b, 25, '#ffb235', light * 0.5); spark(a, b, 6, '#fffea8', light * 0.74, 0.2);
      if (body || tip || slot === 'water') {
        const water = slot === 'water';
        const t = (time - (tip ? 193 : water ? 661 : 0)) / (tip ? 1780 : water ? 1310 : 1570);
        if (t > 0 && t < 1) {
          const [cx, cy] = body ? anchors.hip : [x, y];
          const phase = t * 6 + 2 * PI * rand(4), alpha = ppulse(t, 0.16, 0.67);
          const px = cx + (body ? -19 : 0) + cos(phase) * 10 + (body ? -30 : water ? -23 : 32) * ease(t);
          const py = cy - 6 - (tip ? 86 : water ? 42 : 53) * ease(t * 0.99) + 5 * sin(phase * 1.6);
          const size = (tip ? 33 : water ? 18 : 22) * (0.78 + 0.22 * sin(t * PI));
          glow(px, py, size * 1.42, '#ffd962', alpha * (0.33 + 0.12 * sin(phase * 2)));
          if (tip) sprite('lamp', px, py, size * 1.1, 0.2 * sin(phase), alpha);
          else { glow(px, py, 4.4, '#ffee92', alpha); spark(px, py, 6, '#fff4bf', alpha * 0.85, 0.25); }
          glow(px, py + size * 0.14, size * 0.6, '#ffea6c', alpha * (0.24 + 0.16 * sin(phase * 2)));
        }
      }
    }
    scatter(f, rod ? 8 : 4, 1030, 1590, (a, b, t, r, light) => {
      const phase = r(3) * 6 + t * (5 + 3 * r(4));
      const sweep = slot === 'hat' || body ? -26 : slot === 'water' ? -17 : 22;
      const height = slot === 'hat' ? 21 : rod || tip ? 76 : 49;
      const px = a + sweep * t + sin(phase) * (6 + 13 * r(5)), py = b - 6 - (0.48 + r(6) * 0.59) * height * t + sin(phase * 2) * 7;
      const on = 0.5 + 0.5 * cos(phase * 1.64);
      glow(px, py, 7 + 8 * on, r(8) < 0.55 ? '#dfff69' : '#ffcc4c', light * (0.21 + 0.44 * on));
      glow(px, py, 2 + 2 * on, '#fff99f', light * 0.94);
      if (on > 0.6) spark(px, py, 5, '#fffbd1', on * light, 0.17);
    });
  }

  // 极光：细丝在半分辨率的场里累积，一次贴回；亮处断开，光粒随风散
  let thread = null, veil = null, field = null;
  function auroraTextures() {
    if (thread) return;
    thread = document.createElement('canvas');
    thread.width = 32; thread.height = 128;
    const pen = thread.getContext('2d');
    const tint = pen.createLinearGradient(0, 0, 0, 128);
    for (const [o, c] of [[0, '#d28fff00'], [0.31, '#d38dff79'], [0.60, '#87afff7c'], [0.77, '#58ffd0bc'], [0.85, '#95ffcaed'], [0.89, '#84ffe8a0'], [1, '#75ffdb00']]) tint.addColorStop(o, c);
    pen.fillStyle = tint; pen.fillRect(0, 0, 32, 128);
    const blur = pen.createLinearGradient(0, 0, 32, 0);
    for (const [o, a] of [[0, 0], [0.26, 0.27], [0.5, 1], [0.74, 0.27], [1, 0]]) blur.addColorStop(o, `rgba(255,255,255,${a})`);
    pen.globalCompositeOperation = 'destination-in';
    pen.fillStyle = blur; pen.fillRect(0, 0, 32, 128);
    veil = document.createElement('canvas');
    veil.width = 224; veil.height = 156;
    field = veil.getContext('2d', { alpha: false });
  }

  function northernLights({ ctx, rand, source: [x, y], time, glow, spark }) {
    const t = (time - 118) / 1940;
    if (t <= 0 || t >= 1) return;
    auroraTextures();
    const phase = rand(83) * PI * 2, wind = rand(84) > 0.5 ? 1 : -1, light = ppulse(t, 0.20, 0.62);
    const noise = (u, ch) => { const i = floor(u), fr = ease(u - i); return rand(i + ch) * (1 - fr) + rand(i + ch + 1) * fr; };
    const crest = u => 8 * sin(6 * u + phase - 3 * t) + 4 * sin(12 * u + phase + 4 * t) - 22 * u + 5 * noise(u * 9 - 3 * t, 300);
    ctx.save();
    ctx.translate(x - 10 + wind * 11 * (t - 0.5), y - 17 - 25 * ease(t / 0.68) - 11 * t);
    ctx.globalCompositeOperation = 'lighter';
    field.clearRect(0, 0, veil.width, veil.height);
    field.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 128; i++) {
      const u = (i + 0.5) / 128, fu = u * 13 - 5 * t * wind;
      const ray = noise(fu, 400), curl = noise(fu * 2.2 + 3 * t, 480);
      const born = 0.015 + 0.145 * (wind > 0 ? u : 1 - u) + 0.09 * noise(u * 7, 530);
      const end = 0.63 + 0.26 * noise(8 * u + 2 * t, 570) + 0.11 * rand(i + 1100);
      const age = (t - born) / (end - born);
      if (age <= 0 || age >= 1) continue;
      const fading = ease((age - 0.55) / 0.45);
      const intensity = ppulse(age, 0.31, 0.58) * sin(PI * u) ** 0.66 * (0.52 + 0.48 * curl);
      const h = 21 + ray * 24 + 10 * curl + 12 * rand(710 + i);
      const a = (u - 0.5) * 146 + 4 * sin(phase + 7 * u + 3 * t) + fading * (rand(900 + i) - 0.5) * 13;
      const b = crest(u) - fading * (5 + 14 * rand(i + 1400));
      field.setTransform(1, 0, 0.13 * wind + 0.11 * sin(phase + u * 7 + 2 * t), 1, 112 + a, 117 + b);
      field.globalAlpha = intensity * 0.124;
      field.drawImage(thread, -7, -h * 1.03, 14, h * 1.22);
      field.globalAlpha = intensity * (0.15 + 0.4 * noise(fu * 6 + 2 * t, 1600)) * (1 - fading);
      field.drawImage(thread, -1.8, -h * 0.85, 3.6, h);
    }
    field.resetTransform();
    ctx.drawImage(veil, -112, -117);
    for (let i = 0; i < 46; i++) {
      const r = j => rand(2000 + 8 * i + j);
      const u = (i + r(0)) / 46, age = (t - 0.09 - 0.57 * r(1)) / (0.21 + 0.20 * r(2));
      if (age <= 0 || age >= 1) continue;
      const px = (u - 0.5) * 135 + wind * age * (10 + 16 * r(3)) + 4 * sin(7 * age + i);
      const py = crest(u) - 5 * r(4) - age * (9 + 34 * r(5)) + 3 * cos(7 * age + i);
      const alpha = light ** 0.36 * sin(PI * age) ** 2;
      if (i % 4 === 0) glow(px, py, 12 + 12 * r(6), '#82bbff', alpha * 0.15);
      glow(px, py, 1.15 + 1.65 * r(7), i % 2 ? '#a3fff0' : '#e1ccff', alpha * 0.76);
      if (i % 9 === 0) spark(px, py, 4, '#d0ffee', alpha * 0.68, 0.32);
    }
    ctx.restore();
  }

  // 六枝冰晶，枝间留空
  const ice = new Path2D();
  for (let i = 0; i < 6; i++) {
    const a = i * PI / 3, p = (px, py) => [cos(a) * px - sin(a) * py, sin(a) * px + cos(a) * py];
    ice.moveTo(0, 0); ice.lineTo(...p(1, 0));
    for (const s of [-1, 1]) { ice.moveTo(...p(0.57, 0)); ice.lineTo(...p(0.79, 0.235 * s)); ice.moveTo(...p(0.32, 0)); ice.lineTo(...p(0.46, 0.16 * s)); }
  }
  function flake({ ctx, glow }, x, y, r, angle, light) {
    glow(x, y, r * 1.4, '#99deff', 0.26 * light);
    ctx.save(); ctx.translate(x, y); ctx.rotate(angle); ctx.scale(r, r);
    ctx.lineCap = 'round'; ctx.lineWidth = Math.min(0.155, 0.8 / r);
    ctx.strokeStyle = '#ebfcff'; ctx.globalAlpha = light; ctx.stroke(ice);
    ctx.restore();
  }
  function polar(f) {
    const { slot, source: [x, y], anchors, time, back, glow } = f;
    if (back && slot === 'tip') northernLights(f);
    if (!back) {
      const center = slot === 'body' ? [anchors.hip[0] + 4, anchors.hip[1] + 15] : slot === 'rod' ? shaftAt(anchors, 0.53) : [x, y];
      const light = ppulse(time / 1840, 0.11, 0.52);
      glow(...center, slot === 'rod' ? 38 : 24, '#9cfff7', light * 0.34);
      if (slot === 'water' || slot === 'hat' || slot === 'body') {
        const t = time / 1900;
        flake(f, center[0] + (slot === 'water' ? 14 : -30) * ease(t), center[1] - 24 * sin(t * PI), slot === 'water' ? 7.6 : 6.8, t * 1.54, light);
      }
    }
    scatter(f, slot === 'rod' ? 6 : 3, 1060, 1820, (a, b, t, r, light, u) => {
      const phase = t * 4 + r(3) * 6;
      const height = slot === 'hat' ? 35 : slot === 'body' ? 77 : slot === 'water' ? 43 : 86;
      const px = a + sin(phase) * 10 + (r(4) - 0.5) * (slot === 'tip' ? 82 : 49) + 21 * t + (slot === 'rod' ? 12 : -13);
      const py = b - height * (0.28 + 0.68 * r(5)) + (t * t - 0.18 * sin(t * PI)) * height * 0.70;
      if ((slot === 'rod' && u < 0.31) || (slot === 'tip' && u > 0.68)) flake(f, px, py, 4.5 + 2.4 * r(6), phase * 0.42, light * 0.9);
      else glow(px, py, 1.7 + r(6) * 1.8, '#ddffff', light * 0.84);
    });
  }

  const purpleThemes = { 'purple-kite': kites, 'purple-moth': moths, 'purple-ink': steel, 'purple-quartz': quartz, 'purple-firefly': market, 'purple-aurora': polar };

  // ───── 组合 ─────

  const SLOT_ITEM = { hat: 'hat', body: 'clothes', rod: 'rod', tip: 'rod', water: 'rod' };

  function renderSlot(k, effect, slot, anchors, elapsed, idle, back) {
    const source = slot === 'rod' ? anchors.grip : anchors[slot];
    if (!source || !effect || !palettes[effect.id]) return;
    const time = idle ? elapsed : elapsed - slotDelay[slot];
    if (time < 0 || (!idle && time >= liftLength)) return;
    const id = effect.id;
    const seed = ((idle ? effect.idleSeed : effect.seed) ^ themeKeys[id] ^ hash(slotDelay[slot])) >>> 0;
    const rand = (i, cycle = 0) => hash(seed ^ Math.imul(cycle + 1, 2654435761) ^ Math.imul(i + 1, 1597334677)) / 4294967296;
    if (id === 'gold-sun' && slot === 'hat' && idle && !back) haloParticles(k.ctx, anchors, time, seed);
    const frame = { ...k, id, slot, anchors, source, time, idle, seed, rand, back };
    if (idle || effect.tier !== 'gold' || slot === 'water') bounce(frame);
    if (effect.tier === 'gold') gold(frame);
    else if (!idle) purpleThemes[id]?.(frame);
  }

  function paintIdle(c, fx, anchors, now, back) {
    if (!fx || !anchors) return;
    const k = kit(c);
    for (const [key, slot] of [['hat', 'hat'], ['clothes', 'body'], ['rod', 'rod']]) {
      if (fx[key]?.tier === 'gold') renderSlot(k, fx[key], slot, anchors, now + idleLag[key], true, back);
    }
  }

  function duration(fx) {
    if (!fx) return 0;
    return fx.rod ? slotDelay.water + liftLength : fx.clothes ? slotDelay.body + liftLength : fx.hat ? liftLength : 0;
  }

  function paint(c, fx, anchors, time, back) {
    if (!fx || !anchors || time < 0 || time >= duration(fx)) return;
    const k = kit(c);
    for (const slot of ['hat', 'body', 'rod', 'tip', 'water']) renderSlot(k, fx[SLOT_ITEM[slot]], slot, anchors, time, false, back);
  }

  /** 此刻在画的部位特效（验收钩子：特效层节点）。liftStart 是这次提竿开始的 performance.now()，没提过为 null。 */
  function active(fx, now, liftStart) {
    if (!fx) return [];
    const out = [];
    const epoch = t => Math.round(performance.timeOrigin + t);
    for (const [key, slot] of [['hat', 'hat'], ['clothes', 'body'], ['rod', 'rod']]) {
      const e = fx[key];
      if (e?.tier === 'gold') out.push({ kind: 'idle', slot, set: e.id, tier: 'gold', start: epoch(e.since) });
    }
    if (liftStart !== null && liftStart !== undefined) {
      const t = now - liftStart;
      if (t >= 0 && t < duration(fx)) {
        for (const slot of ['hat', 'body', 'rod', 'tip', 'water']) {
          const e = fx[SLOT_ITEM[slot]];
          if (!e) continue;
          const local = t - slotDelay[slot];
          if (local < 0 || local >= liftLength) continue;
          if (e.tier === 'gold') {
            // 金色提竿只有竿尖（time/1180）、浮标（(time-180)/1920）这两段
            if (slot === 'tip' ? local >= 1180 : slot === 'water' ? local <= 180 : true) continue;
          }
          out.push({ kind: 'lift', slot, set: e.id, tier: e.tier, start: epoch(liftStart + slotDelay[slot]) });
        }
      }
    }
    return out;
  }

  const newSeed = () => Math.floor(Math.random() * 2147483648);

  return {
    configure,
    needSheets,
    ready: () => !!spec,
    sheets: () => sheetsState,
    /** 一件物品的特效：常驻种子和开始时间定下来就不变（换装才换新）。 */
    forItem: item => item?.effect ? { id: item.theme, tier: item.tier, name: item.effect, idleSeed: newSeed(), seed: newSeed(), since: performance.now() } : null,
    /** 每次提竿：每件换一个新的运动种子（常驻的不动）。 */
    nextLift: fx => fx && Object.fromEntries(Object.entries(fx).map(([k, e]) => [k, e ? { ...e, seed: newSeed() } : e])),
    duration,
    paint,
    paintIdle,
    active,
  };
})();
