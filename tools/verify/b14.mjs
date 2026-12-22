#!/usr/bin/env node
// B14 角色皮肤与特效浏览器验收：执行 doc/测试用例/B14 角色皮肤与特效.md 里方式为 B、S 的用例，每个 check 名以用例号开头。
//
// 用法：
//   node tools/verify/b14.mjs [网址|--release] [输出目录]
//   --release：先照 CI 的方式发布本地 Release 包，挂在 http://127.0.0.1:5199/zhuomianmoyu/ 上测（推送前的主关卡）
//   node tools/verify/b14.mjs --pc [--release] [输出目录]：只跑 PC 外壳能测的那几条（B14-96：B14-10、20—22、26、81、90）。
//     以测试模式启动 Electron（b4 的 launch），不发系统键鼠：点击都是 CDP 送进页面的；MOYU_PC_APP=<包里的 桌面摸鱼.exe> 改测打好的包。
//   B14_ONLY=10,20,…：只跑这几段（写脚本时用；正式一轮不设，全部跑）。
//   B14_ONLY=AI：截 B14-AI1—3 看图用的图（约 430 张 + 总览），只在明写 AI 时跑，正式一轮不截。
//
// 量位置不只信页面写的 data-* 和 moyuRig.probe：
//   - 待机时的握点、竿尖、线头、眼位按清单和状态文件自己算（role-rig.js 的公式，常量取 map-layouts.json 的 partyReference），和 probe 对照；
//   - 角色、竿、特效画在 canvas.rig 上，读画布像素：竿尖、线头那里真有不透明的像素；特效"在不在动"看相邻两帧的像素差；
//     坐具落地看画布里角色最下面一行不透明像素；好友离开后看它原来那块画布是不是空了；
//   - 糯耳体量、坐具底边按成衣图本身的透明通道自己量（解码原图，不用 rig.js 量的）。
// 特效节点（.fx-nodes > i）是 rig.js 给验收数的钩子，节点数和像素差两样都对上才算。
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runBatch, sleep, near } from './cdp.mjs';
import { startRelay } from './relay.mjs';
import { ROOM_HELPERS } from './room-helpers.mjs';
import { MAPS, MAP_IDS, inShore, inShallow, inPoly, dist } from './scene-helpers.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PC_MODE = process.argv.includes('--pc');
if (PC_MODE) process.argv.splice(process.argv.indexOf('--pc'), 1);

// ───── 策划交付的数据（不经页面） ─────
const PARAMS = JSON.parse(fs.readFileSync(path.join(REPO, 'doc/策划案/网页核心循环 v0.1/assets/网页核心循环参数 v0.1.json'), 'utf8'));
const LAYOUT = JSON.parse(fs.readFileSync(path.join(REPO, 'doc/策划案/场景与鱼类美术接入 v0.1/assets/map-layouts.json'), 'utf8'));
const PARTY = LAYOUT.maps[0].partyReference; // 三图相同：scale 0.99、rodScale 0.78、rodAngleOffset 0.4
const COPY06 = fs.readFileSync(path.join(REPO, 'doc/策划案/文案交接 v0.1/06 Q31与Q34界面及外观文案定稿.md'), 'utf8');
const COPY03 = fs.readFileSync(path.join(REPO, 'doc/策划案/文案交接 v0.1/03 B0-B1界面文案定稿.md'), 'utf8');
const TEXTS = fs.readFileSync(path.join(REPO, 'web/Moyu.Web/Services/Texts.cs'), 'utf8');

/** 90 件奖池（参数 JSON 的顺序，内核 PickOrdinary 按这个顺序累加权重）。 */
const POOL = PARAMS.skins.unlockables.map(u => ({ id: u.id, w: u.ordinary_weight, tier: u.tier, cat: u.category, theme: u.theme_id, name: u.display_name, desc: u.description }));
const ROLES = PARAMS.skins.free_roles.map(r => r.id);
const TIERS = ['white', 'green', 'blue', 'purple', 'gold'];
const THEMES = [...new Set(POOL.map(p => p.theme))];
const byTier = t => THEMES.filter(th => th.startsWith(t + '-'));
const full = th => ({ hat: `HAT_${th}`, cloth: `CLOTH_${th}`, rod: `ROD_${th}` });
const BASE = { hat: 'BASE_HAT', cloth: 'BASE_CLOTH', rod: 'BASE_ROD' };
const SEATS = ['CLOTH_gold-sun', 'CLOTH_gold-crane', 'CLOTH_gold-whale', 'CLOTH_purple-firefly'];

// ───── 和内核一致的随机数（src/Core/Play/Dice.cs、PlayEngine.Draw），用来预知下一抽 ─────
const M64 = (1n << 64n) - 1n;
function hash(seed, key) {
  let h = 14695981039346656037n ^ seed;
  for (let i = 0; i < key.length; i++) { h ^= BigInt(key.charCodeAt(i)); h = (h * 1099511628211n) & M64; }
  h = (h + 0x9E3779B97F4A7C15n) & M64;
  h = ((h ^ (h >> 30n)) * 0xBF58476D1CE4E5B9n) & M64;
  h = ((h ^ (h >> 27n)) * 0x94D049BB133111EBn) & M64;
  return h ^ (h >> 31n);
}
const below = (seed, key, n) => Math.floor(Number(hash(seed, key) >> 11n) / 2 ** 53 * n);
function nextDraw(seed, drawSeq, owned, streak) {
  const key = `draw|${drawSeq + 1}`;
  if (streak >= 4) { const left = POOL.filter(s => !owned.includes(s.id)); return left[below(seed, key, left.length)].id; }
  let r = below(seed, key, 1800);
  for (const s of POOL) { if (r < s.w) return s.id; r -= s.w; }
  return null;
}

// ───── 文案定稿（06 Q34、03 的 TXT-SKIN-002—019） ─────
function copyRows(md) {
  const out = {};
  for (const l of md.split('\n')) {
    const m = /^\| (TXT-[A-Z0-9]+-\d+|F0\d|BASE_[A-Z]+|(?:HAT|CLOTH|ROD)_[a-z-]+) \|(.*)\|\s*$/.exec(l);
    if (m) out[m[1]] = m[2].split('|').map(c => c.trim());
  }
  return out;
}
const C06 = copyRows(COPY06.slice(COPY06.indexOf('## Q34')));
const C03 = copyRows(COPY03);
const TXT = id => (C06[id] ?? C03[id])?.at(-1);
const ROLE_COPY = Object.fromEntries(ROLES.map(r => [r, { name: C06[r][0], intro: C06[r][1] }]));
const ITEM_COPY = Object.fromEntries([...['BASE_HAT', 'BASE_CLOTH', 'BASE_ROD'], ...POOL.map(p => p.id)].map(id => [id, { name: C06[id]?.[0], desc: C06[id]?.[1] }]));
const TIER_NAME = Object.fromEntries(TIERS.map((t, i) => [t, TXT('TXT-SKIN-021').split(' / ')[i]]));

// ───── 页面里的取数小工具（每次加载自动注入） ─────
const HELPERS = ROOM_HELPERS + `
window.__b = {
  SC: ${PARTY.scale}, RS: ${PARTY.rodScale}, RA: ${PARTY.rodAngleOffset},
  svg() { return document.querySelector('#pet svg.scene'); },
  scene(x, y) { const r = this.svg().getBoundingClientRect(); return { x: r.left + x / 1600 * r.width, y: r.top + y / 900 * r.height }; },
  toScene(sx, sy) { const r = this.svg().getBoundingClientRect(); return { x: (sx - r.left) / r.width * 1600, y: (sy - r.top) / r.height * 900 }; },
  center(e) { if (typeof e === 'string') e = document.querySelector(e); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; },
  btn(text) { return [...document.querySelectorAll('#pet button'), ...document.querySelectorAll('button')].find(b => b.offsetParent !== null && (b.title === text || (b.innerText || '').trim() === text)); },
  save() { return document.querySelector('[data-stat=save]')?.innerText.trim() ?? null; },
  pt(s) { if (!s) return null; const [x, y] = s.split(',').map(Number); return [x, y]; },
  me() { return document.querySelector('#pet svg.scene g.bear[data-hit=character]'); },
  bear(id) { return id === 'self' ? this.me() : document.querySelector('#pet svg.scene g.bear[data-actor="' + id + '"]'); },
  tick() { return new Promise(ok => { let done = false; const f = () => { if (!done) { done = true; ok(); } }; requestAnimationFrame(f); setTimeout(f, 60); }); },
  async frames(n = 2) { for (let i = 0; i < n; i++) await this.tick(); },
  async until(fn, ms = 8000) { const end = performance.now() + ms; while (performance.now() < end) { let v = null; try { v = fn(); } catch { } if (v) return v; await this.tick(); } try { return fn() || null; } catch { return null; } },
  still(on) {
    let st = document.getElementById('__still');
    if (on && !st) { st = document.createElement('style'); st.id = '__still'; st.textContent = '#pet svg.scene * { animation: none !important; }'; document.head.appendChild(st); }
    if (!on && st) st.remove();
  },
  idb(op, rec) {
    return new Promise((ok, bad) => {
      const r = indexedDB.open('zhuomianmoyu-play', 1);
      r.onupgradeneeded = () => r.result.createObjectStore('profile');
      r.onerror = () => bad(r.error);
      r.onsuccess = () => {
        const db = r.result, tx = db.transaction('profile', op === 'get' ? 'readonly' : 'readwrite'), st = tx.objectStore('profile');
        const q = op === 'get' ? st.get('main') : op === 'put' ? st.put(rec, 'main') : st.delete('main');
        let val = null;
        q.onsuccess = () => { if (op === 'get') val = q.result ?? null; };
        tx.oncomplete = () => { db.close(); ok(val); };
        tx.onerror = () => { db.close(); bad(tx.error); };
      };
    });
  },
  // ── 清单和状态文件：自己去取（不经 rig.js），自己按 role-rig.js 的公式算 ──
  build() { return encodeURIComponent(document.querySelector('meta[name="app-build"]')?.content || 'dev'); },
  _m: null, _s: {},
  // 自己取的请求都带 b14=1，网络检查（按需加载）时排除掉
  async man() { if (!this._m) this._m = await (await fetch('img/art/role/manifest.json?v=' + this.build() + '&b14=1')).json(); return this._m; },
  async st(role) { if (!this._s[role]) { const m = await this.man(); const r = m.roles.find(x => x.id === role); this._s[role] = (await (await fetch('img/art/role/' + r.states + '?b14=1')).json()).states; } return this._s[role]; },
  async expect(el) {
    const m = await this.man(), d = el.dataset, th = id => m.items.find(i => i.id === id)?.theme ?? 'base';
    const rt = th(d.rod);
    return { role: d.role, key: th(d.hat) + '_' + th(d.cloth), state: d.role + ':' + th(d.hat) + '_' + th(d.cloth), rodTheme: rt, rod: rt === 'base' ? 'procedural' : 'img/art/role/' + m.rods[rt].file };
  },
  /** 等某个角色按它现在的装备画出来（状态、竿图都对上）。get 每次重新找元素（Blazor 可能换掉元素）。 */
  async ready(get = () => this.me(), ms = 12000) {
    const end = performance.now() + ms;
    while (performance.now() < end) {
      const el = get();
      if (el && el.dataset.role) { const e = await this.expect(el); if (el.dataset.ready === 'true' && el.dataset.state === e.state && el.dataset.rodArt === e.rod && window.moyuRig.probe(el)?.state === e.key) { await this.frames(2); return true; } }
      await this.tick();
    }
    return false;
  },
  /** 让本人回到待机：放一个钓中（打断落空等），等它真的开始、再放完（probe 下一帧才更新，所以先等它变成 catch）。 */
  async toIdle() { const P = () => window.moyuRig.probe('self'); window.moyuDev.play('catch'); await this.until(() => P()?.clip === 'catch', 1000); await this.until(() => P()?.clip === 'idle', 3000); await this.frames(2); },
  /** 场景里本人试穿一身（开发入口，不存档），等画出来。 */
  async wear(look) { await window.moyuDev.tryOn(look ?? undefined); await this.frames(1); return this.ready(); },
  /** 待机时该画在哪（场景坐标），只用清单、状态文件、g.bear 的实际变换和内核给的落漂点。 */
  async geo(el) {
    el = el || this.me();
    const m = await this.man(), e = await this.expect(el), st = (await this.st(e.role))[e.key];
    const ctm = el.getScreenCTM(), sr = this.svg().getBoundingClientRect(), o = new DOMPoint(0, 0).matrixTransform(ctm);
    const foot = [(o.x - sr.left) / sr.width * 1600, (o.y - sr.top) / sr.height * 900], sx = ctm.a < 0 ? -1 : 1;
    const cw = st.crop[2], ch = st.crop[3], s = Math.min(st.widthCap / cw, st.displayHeight / ch), W = cw * s, H = ch * s;
    const toS = ([x, y]) => [foot[0] + this.SC * sx * x, foot[1] + this.SC * y];
    const g = [(st.grip[0] - st.ground[0]) * W, (st.grip[1] - st.ground[1]) * H];
    // 待机姿势（role-rig.js clips idle）：竿角 -0.31、弯 0.32；竿尖 point(197, 42×弯)，竿长按 reach
    const reach = e.rodTheme === 'base' ? 1 : (m.rods[e.rodTheme].reach ?? 1), a = -0.31 + this.RA, f = [Math.cos(a), Math.sin(a)], n = [-f[1], f[0]], rs = this.RS * reach;
    const tip = [g[0] + rs * (197 * f[0] + 42 * 0.32 * n[0]), g[1] + rs * (197 * f[1] + 42 * 0.32 * n[1])];
    const fl = this.pt(el.dataset.float);
    const eyes = (st.eyePatches || []).length
      ? st.eyePatches.map(([x, y, w, h]) => toS([((x + w / 2) / cw - st.ground[0]) * W, ((y + h / 2) / ch - st.ground[1]) * H]))
      : st.eyes.map(([u, v]) => toS([(u - st.ground[0]) * W, (v - st.ground[1]) * H]));
    return { foot, sx, W, H, grip: toS(g), tip: toS(tip), float: fl, lineEnd: fl && [fl[0], fl[1] - 12 * this.SC], eyes, st, e, file: 'img/art/role/' + st.file };
  },
  /** 解码成衣图，量它本身的透明通道：可见行（alpha>20）的上下沿、最下面一行"实心"像素（alpha>160），都按裁切框归一化。 */
  async art(url, crop) {
    const img = new Image(); img.src = url; await img.decode();
    const [cx, cy, cw, ch] = crop, c = document.createElement('canvas'); c.width = cw; c.height = ch;
    const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(img, cx, cy, cw, ch, 0, 0, cw, ch);
    const a = g.getImageData(0, 0, cw, ch).data;
    let top = -1, bot = -1, solid = -1;
    for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) { const v = a[(y * cw + x) * 4 + 3]; if (v > 20) { if (top < 0) top = y; bot = y; } if (v > 160) solid = Math.max(solid, y); }
    return { top: top / ch, bottom: (bot + 1) / ch, solid: (solid + 1) / ch };
  },
  // ── 画布像素 ──
  cv(el) { return (el || this.me()).closest('svg').querySelector('canvas.rig'); },
  grab(cv) { cv = cv || this.cv(); const vb = cv.closest('svg').viewBox.baseVal; return { d: cv.getContext('2d').getImageData(0, 0, cv.width, cv.height).data, w: cv.width, h: cv.height, k: cv.width / vb.width, vx: vb.x, vy: vb.y }; },
  /** Chrome 发现画布被频繁读回会把它换成软件绘制，前后两种画法边缘差几个像素：先连读几十帧让它换好，再拿来比。 */
  async warm(n = 200) { for (let i = 0; i < n; i++) { const c = this.cv(); if (c) c.getContext('2d').getImageData(0, 0, c.width, c.height); if (i % 20 === 19) await this.tick(); } await this.frames(3); return true; },
  alphaNear(g, x, y, r) {
    const cx = (x - g.vx) * g.k, cy = (y - g.vy) * g.k, R = Math.max(1, r * g.k); let m = 0;
    for (let j = Math.floor(cy - R); j <= Math.ceil(cy + R); j++) for (let i = Math.floor(cx - R); i <= Math.ceil(cx + R); i++) {
      if (i < 0 || j < 0 || i >= g.w || j >= g.h || (i - cx) ** 2 + (j - cy) ** 2 > R * R) continue; m = Math.max(m, g.d[(j * g.w + i) * 4 + 3]);
    }
    return m;
  },
  /** 两次抓图在场景框 box（[x0,y0,x1,y1]，null 是整张）里有几个像素明显不同。 */
  diff(a, b, box, thr = 16) {
    const [x0, y0, x1, y1] = box ? [Math.max(0, Math.floor((box[0] - a.vx) * a.k)), Math.max(0, Math.floor((box[1] - a.vy) * a.k)), Math.min(a.w, Math.ceil((box[2] - a.vx) * a.k)), Math.min(a.h, Math.ceil((box[3] - a.vy) * a.k))] : [0, 0, a.w, a.h];
    let n = 0;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const i = (y * a.w + x) * 4; if (Math.max(Math.abs(a.d[i] - b.d[i]), Math.abs(a.d[i + 1] - b.d[i + 1]), Math.abs(a.d[i + 2] - b.d[i + 2]), Math.abs(a.d[i + 3] - b.d[i + 3])) > thr) n++; }
    return n;
  },
  /** 两次抓图在场景框里对齐：在 ±r 像素里找让 a 的不透明像素和 b 对得最齐的平移，返回平移和平均误差（四个通道差之和）。
      角色变形过一次以后 Chrome 画同一张图时边缘的抗锯齿会差一点，所以"画面一样"按"不用挪就对得最齐、误差小"判，不要求逐像素相同。 */
  align(a, b, box, r = 3) {
    const [x0, y0, x1, y1] = [Math.max(r, Math.floor((box[0] - a.vx) * a.k)), Math.max(r, Math.floor((box[1] - a.vy) * a.k)), Math.min(a.w - r, Math.ceil((box[2] - a.vx) * a.k)), Math.min(a.h - r, Math.ceil((box[3] - a.vy) * a.k))];
    const px = []; for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const i = (y * a.w + x) * 4; if (a.d[i + 3] > 200) px.push(i); }
    let best = null;
    for (let dy = -r; dy <= r; dy++) for (let dx = -r; dx <= r; dx++) { let e = 0; for (const i of px) { const j = i + (dy * a.w + dx) * 4; e += Math.abs(a.d[i] - b.d[j]) + Math.abs(a.d[i + 1] - b.d[j + 1]) + Math.abs(a.d[i + 2] - b.d[j + 2]) + Math.abs(a.d[i + 3] - b.d[j + 3]); }
      e /= Math.max(1, px.length); if (!best || e < best.e) best = { dx, dy, e: Math.round(e * 10) / 10 }; }
    return { ...best, n: px.length };
  },
  /** 场景框里不透明像素（alpha>thr）的个数和最下面一行（场景 y）。 */
  solid(g, box, thr = 200) {
    const [x0, y0, x1, y1] = [Math.max(0, Math.floor((box[0] - g.vx) * g.k)), Math.max(0, Math.floor((box[1] - g.vy) * g.k)), Math.min(g.w, Math.ceil((box[2] - g.vx) * g.k)), Math.min(g.h, Math.ceil((box[3] - g.vy) * g.k))];
    let n = 0, low = -1;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) if (g.d[(y * g.w + x) * 4 + 3] > thr) { n++; low = y; }
    return { n, low: low < 0 ? null : (low + 1) / g.k + g.vy };
  },
  // ── 特效节点 ──
  fx(actor) { return [...document.querySelectorAll('#pet svg.scene .fx-nodes i')].filter(i => !actor || i.dataset.actor === actor).map(i => ({ actor: i.dataset.actor, slot: i.dataset.slot, set: i.dataset.set, tier: i.dataset.tier, kind: i.dataset.kind, start: +i.dataset.start })); },
  /** 逐帧记 ms 毫秒：每帧的特效节点和整张画布相对上一帧的像素差（box 给了就只看那一块）。start 是开始前要做的事（如提竿）。 */
  async trace(ms, { actor = 'me', box = null, start = null } = {}) {
    const cv = this.cv(), rows = []; let prev = this.grab(cv);
    const t0 = performance.now(); if (start) start();
    while (performance.now() - t0 < ms) {
      await this.tick();
      const g = this.grab(cv), n = this.fx(actor);
      rows.push({ t: Math.round(performance.now() - t0), n: n.length, slots: n.map(x => x.kind[0] + ':' + x.slot + ':' + x.set).sort().join(' '), d: this.diff(prev, g, box) });
      prev = g;
    }
    return rows;
  },
};
`;

if (PC_MODE) {
  await runPc();
} else {
  const relay = await startRelay({ port: Number(process.env.RELAY_PORT || 5195) });
  await runBatch({ batch: 'b14', helpers: HELPERS, run: ctx => runWeb(ctx, relay) });
}

// B14_ONLY=10,20,…：只跑这几段
function want(...tags) {
  const only = (process.env.B14_ONLY || '').split(',').map(s => s.trim()).filter(Boolean);
  return !only.length || tags.some(t => only.includes(t));
}

// ════════════════════════════════ 两边共用的用例（网页、PC 外壳各跑一遍） ════════════════════════════════
// side：{ ev, waitFor, click(pt, settle), load(), clearSave(), label }；check 名前面加 side.label（PC 为"PC "）

/** 打开某个面板（"更多"里的三个先点"更多"）。 */
async function openPanel(side, name) {
  await closePanels(side);
  const btn = async t => { const p = await side.ev(`window.__b.center(window.__b.btn(${JSON.stringify(t)}))`); if (!p) throw new Error('找不到按钮：' + t); await side.click(p, 300); };
  if (['地图', '皮肤', '设置'].includes(name)) { await btn('更多'); await btn(name); } else await btn(name);
}
async function closePanels(side) {
  for (let i = 0; i < 4; i++) {
    const x = await side.ev(`window.__b.center(document.querySelector('#pet .skin-over .over-head .x') || document.querySelector('#pet .panel-head .x, #pet .popup-head .x'))`);
    if (!x) return;
    await side.click(x, 250);
  }
}
async function clickSel(side, sel, settle = 300) {
  const p = await side.ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; e.scrollIntoView({ block: 'nearest' }); return window.__b.center(e); })()`);
  if (!p) throw new Error('找不到：' + sel);
  await side.click(p, settle);
}

/** B14-10、11：握点、竿柄、竿尖、钓线、浮漂在四个时刻。groups：[{ role, theme }]，modes：['路亚', '手竿']。 */
async function gripCase(side, check, groups, modes) {
  const L = side.label;
  const rows = [];
  for (const mode of modes) {
    await setMode(side, mode);
    for (const g of groups) {
      const ok = await side.ev(`window.__b.wear(${JSON.stringify({ role: g.role, ...full(g.theme) })})`);
      // 一组四个时刻在页面里一口气量完：先放一个钓中把上一组的落空打断，等它放完回到待机
      const r = await side.ev(`(async () => {
        const B = window.__b, P = () => window.moyuRig.probe('self');
        const at = async (clip, ms) => B.until(() => { const p = P(); return p && p.clip === clip && p.clipElapsed >= ms ? p : null; }, 4000);
        await B.toIdle();
        await B.frames(2);
        const geo = await B.geo(), out = {};
        const take = (name, p) => { if (!p) { out[name] = null; return; } const g = B.grab(); out[name] = { clip: p.clip, t: p.clipElapsed, grip: p.grip, butt: p.rodButt, tip: p.rodTip, ls: p.lineStart, le: p.lineEnd, bob: p.bob, bobKind: p.bobKind, float: p.float,
          aTip: B.alphaNear(g, p.rodTip[0], p.rodTip[1], 3), aButt: B.alphaNear(g, p.rodButt[0], p.rodButt[1], 2), aLe: B.alphaNear(g, p.lineEnd[0], p.lineEnd[1], 3) }; };
        take('idle', P());
        window.moyuDev.play('lift'); take('lift', await at('lift', 102));
        await B.until(() => P()?.clip === 'idle', 2000);
        window.moyuDev.play('catch'); take('catch', await at('catch', 615));
        window.moyuDev.play('miss'); take('miss', await at('miss', 1200));
        return { geo: { grip: geo.grip, tip: geo.tip, float: geo.float, lineEnd: geo.lineEnd }, state: document.querySelector('#pet svg.scene g.bear[data-hit=character]').dataset.state, ...out };
      })()`);
      const d = (a, b) => a && b ? Math.hypot(a[0] - b[0], a[1] - b[1]) : 99;
      const bad = [];
      for (const k of ['idle', 'lift', 'catch', 'miss']) {
        const s = r[k];
        if (!s) { bad.push(k + ' 没量到'); continue; }
        if (d(s.grip, s.butt) > 2) bad.push(`${k} 握点-竿柄 ${d(s.grip, s.butt).toFixed(2)}`);
        if (d(s.ls, s.tip) > 2) bad.push(`${k} 线起点-竿尖 ${d(s.ls, s.tip).toFixed(2)}`);
        // 线的终点：待机、提竿挂在浮漂顶上（浮漂中心往上 12 设计像素），钓中、落空就是钩的位置；都跟着这一刻浮漂实际在的地方
        const wantEnd = k === 'idle' || k === 'lift' ? [s.bob[0], s.bob[1] - 12 * PARTY.scale] : s.bob;
        if (d(s.le, wantEnd) > 0.6) bad.push(`${k} 线终点不在浮漂上 ${d(s.le, wantEnd).toFixed(2)}`);
        if (k === 'catch' && d(s.bob, s.float) > 0.6) bad.push('钓中时钩不在落漂点');
        if (s.aTip < 100) bad.push(`${k} 竿尖处画布没有不透明像素（alpha ${s.aTip}）`);
        if (s.aButt < 100) bad.push(`${k} 竿柄处画布没有不透明像素`);
        if (s.aLe < 60) bad.push(`${k} 线终点处画布没有线（alpha ${s.aLe}）`);
      }
      // 待机：和按清单自己算的一致；浮漂就在内核给的落漂点
      const i = r.idle;
      if (i) {
        if (d(i.grip, r.geo.grip) > 0.6) bad.push(`待机握点和清单算的差 ${d(i.grip, r.geo.grip).toFixed(2)}`);
        if (d(i.tip, r.geo.tip) > 0.6) bad.push(`待机竿尖和清单算的差 ${d(i.tip, r.geo.tip).toFixed(2)}`);
        if (d(i.bob, r.geo.float) > 0.6) bad.push('待机浮漂不在内核落漂点');
        if (d(i.le, r.geo.lineEnd) > 0.6) bad.push('待机线终点和自己算的不一致');
      }
      // 提竿时浮漂被带起（不是固定点）
      if (r.lift && d(r.lift.bob, r.lift.float) < 1) bad.push('提竿时浮漂没动（线终点是固定点）');
      rows.push({ mode, role: g.role, theme: g.theme, ok: ok && bad.length === 0, wore: ok, state: r.state, bad });
    }
  }
  const failed = rows.filter(r => !r.ok);
  check(`${L}B14-10 ${groups.length} 组（六角色 × 五品阶各 1 套）× ${modes.join('、')}：待机、提竿最高点（102 毫秒）、钓中（615）、落空终姿（1200）四个时刻握点到竿柄端点 ≤ 2；待机时握点、竿尖和按清单自己算的差 0.6 以内；竿柄处画布有不透明像素`,
    rows.length === groups.length * modes.length && failed.every(r => r.bad.every(b => !/握点|竿柄|没量到/.test(b))) && failed.every(r => r.wore), { n: rows.length, failed: failed.slice(0, 6) });
  check(`${L}B14-11 同样 ${rows.length} 组四个时刻：钓线起点是竿尖（差 2 以内、画布上竿尖处有不透明像素），终点跟着这一刻浮漂实际的位置（待机在内核落漂点、提竿时被带起、钓中在落漂点），终点处画布上有线`,
    rows.length === groups.length * modes.length && failed.every(r => r.bad.every(b => /握点|竿柄/.test(b) && !/没量到/.test(b))) && failed.every(r => r.wore), { n: rows.length, failed: failed.slice(0, 6) });
  return rows;
}

async function setMode(side, label) {
  const cur = await side.ev(`document.querySelector('#pet .mode span')?.innerText ?? null`);
  if (cur === label) return;
  await closePanels(side);
  const btn = async t => { const p = await side.ev(`window.__b.center(window.__b.btn(${JSON.stringify(t)}))`); if (!p) throw new Error('找不到按钮：' + t); await side.click(p, 300); };
  await btn(cur); await btn(label);
  await side.waitFor(`document.querySelector('#pet .mode span')?.innerText === ${JSON.stringify(label)}`, 5000);
}

/** B14-20、21：六套紫整套，待机 3 秒没有特效；提竿一次按清单时长放完。 */
async function purpleCase(side, check, { idleMs = 3000 } = {}) {
  const L = side.label, rows = [];
  const want = (await side.ev(`window.__b.man().then(m => m.effects.sets.filter(s => s.tier === 'purple').map(s => [s.id, s.liftDurationMs.full]))`));
  for (const [th, len] of want) {
    await side.ev(`window.__b.wear(${JSON.stringify(full(th))})`);
    const idle = await side.ev(`window.__b.trace(${idleMs})`);
    const lift = await side.ev(`window.__b.trace(${len + 700}, { start: () => window.moyuDev.play('lift') })`);
    const on = lift.filter(r => r.n > 0);
    const firstOn = on[0]?.t ?? null, lastOn = on.at(-1)?.t ?? null, offAfter = lift.find(r => r.t > (lastOn ?? 0) && r.n === 0)?.t ?? null;
    const moving = lift.filter(r => r.t > 400 && r.t < len - 100 && r.d > 0).length, mid = lift.filter(r => r.t > 400 && r.t < len - 100).length;
    const tail = lift.filter(r => r.t > len + 250);
    // "画布不变"按逐帧像素差数：Chrome 偶尔会把画布换一种绘制方式，那一帧边缘差一点、之后又不变，所以允许至多 1 帧有差；在动的特效几乎每帧都变
    rows.push({ set: th, len, idleNodes: Math.max(...idle.map(r => r.n)), idleDiff: idle.filter(r => r.d > 0).length, firstOn, lastOn, offAfter, slots: [...new Set(on.flatMap(r => r.slots.split(' ')))].sort(),
      moving: `${moving}/${mid}`, tailNodes: Math.max(0, ...tail.map(r => r.n)), tailDiff: tail.filter(r => r.d > 0).length, frames: lift.length });
  }
  check(`${L}B14-20 六套紫整套各待机 ${idleMs / 1000} 秒：特效节点一直是 0，画布逐帧不变（没有在动的东西；至多 1 帧因浏览器换绘制方式有边缘差）`,
    rows.length === 6 && rows.every(r => r.idleNodes === 0 && r.idleDiff <= 1), rows.map(r => ({ set: r.set, nodes: r.idleNodes, changedFrames: r.idleDiff })));
  check(`${L}B14-21 六套紫整套各提竿一次：提竿后出现（帽、衣、竿、竿尖、浮标五处），时长按清单 2305 毫秒（最后有节点的一帧在 2305 前 100 毫秒以内，2505 毫秒内回到 0）；动作放完后特效还在动，之后画布不再变`,
    rows.length === 6 && rows.every(r => r.firstOn !== null && r.firstOn <= 100 && r.lastOn >= r.len - 100 && r.lastOn < r.len + 34 && r.offAfter !== null && r.offAfter <= r.len + 200
      && r.slots.length === 5 && r.slots.every(s => s.startsWith('l:') && s.endsWith(':' + r.set)) && r.tailNodes === 0 && r.tailDiff <= 1 && parseInt(r.moving) >= parseInt(r.moving.split('/')[1]) * 0.6),
    rows);
  return rows;
}

/** B14-22：六套金整套常驻，提竿时竿尖先、浮标后。 */
async function goldCase(side, check, { idleMs = 3000 } = {}) {
  const L = side.label, rows = [];
  for (const th of byTier('gold')) {
    await side.ev(`window.__b.wear(${JSON.stringify(full(th))})`);
    const idle = await side.ev(`window.__b.trace(${idleMs})`);
    const lift = await side.ev(`(async () => { const rows = await window.__b.trace(2700, { start: () => window.moyuDev.play('lift') }); return { rows, nodes: window.__b.fx('me') }; })()`);
    const liftNodes = lift.rows.flatMap(r => r.slots.split(' ').filter(s => s.startsWith('l:')));
    rows.push({ set: th, idleSlots: [...new Set(idle.map(r => r.slots))], idleMoving: idle.filter(r => r.d > 0).length + '/' + idle.length,
      liftSlots: [...new Set(liftNodes)].sort(), firstTip: lift.rows.find(r => r.slots.includes('l:tip'))?.t ?? null, firstWater: lift.rows.find(r => r.slots.includes('l:water'))?.t ?? null,
      after: lift.rows.at(-1)?.slots, afterN: lift.rows.at(-1)?.n });
  }
  const idleWant = th => [`i:body:${th}`, `i:hat:${th}`, `i:rod:${th}`].join(' ');
  check(`${L}B14-22 六套金整套：待机 ${idleMs / 1000} 秒帽、衣、竿三处常驻节点、画布几乎每帧都在变；提竿多出竿尖、浮标两处，竿尖先出现、浮标后出现；放完后常驻的三处还在`,
    rows.length === 6 && rows.every(r => r.idleSlots.length === 1 && r.idleSlots[0] === idleWant(r.set) && parseInt(r.idleMoving) >= parseInt(r.idleMoving.split('/')[1]) * 0.8
      && JSON.stringify(r.liftSlots) === JSON.stringify([`l:tip:${r.set}`, `l:water:${r.set}`]) && r.firstTip !== null && r.firstWater !== null && r.firstTip < r.firstWater && r.after === idleWant(r.set) && r.afterN === 3),
    rows);
  return rows;
}

/** B14-26：金整套提竿中途切白整套，一帧之内特效清干净。 */
async function switchCase(side, check) {
  const L = side.label;
  await side.ev(`window.__b.wear(${JSON.stringify(full('gold-koi'))})`);
  const r = await side.ev(`(async () => {
    const B = window.__b, log = [];
    window.moyuDev.play('lift');
    await new Promise(r => setTimeout(r, 400));
    const before = B.fx('me').length;
    const t0 = performance.now();
    window.moyuDev.tryOn(${JSON.stringify(full('white-dawn'))});
    // 每帧记"页面上的装备"和这一帧的特效节点：装备已经是白的那一帧起，节点必须是 0
    while (performance.now() - t0 < 1500) {
      await B.tick();
      const el = B.me(); log.push({ t: Math.round(performance.now() - t0), cloth: el.dataset.cloth, nodes: B.fx('me').length, drawn: window.moyuRig.probe('self')?.look.cloth });
    }
    await B.ready();
    const still = await B.trace(800);
    return { before, log, staticDiff: still.filter(r => r.d > 0).length, stats: window.moyuRig.stats(), probeFx: window.moyuRig.probe('self').fx.length };
  })()`);
  const switched = r.log.filter(x => x.cloth === 'CLOTH_white-dawn');
  const lag = r.log.find(x => x.cloth === 'CLOTH_white-dawn');
  check(`${L}B14-26 金整套提竿到 400 毫秒时切成白整套：切之前有节点；页面装备变白的那一帧起节点就是 0（之后也一直是 0），之后画布静止（没有残留粒子），渲染仍只有一个循环`,
    r.before > 0 && switched.length > 0 && switched.every(x => x.nodes === 0) && r.staticDiff <= 1 && r.stats.loops === 1 && r.stats.fxNodes === 0 && r.probeFx === 0,
    { before: r.before, firstWhiteAt: lag?.t, nodesAfter: [...new Set(switched.map(x => x.nodes))], staticDiff: r.staticDiff, fxNodes: r.stats.fxNodes });
}

/** B14-81：六角色依次在选角色页里选、存；刷新后是最后选的那只。 */
async function roleCase(side, check) {
  const L = side.label, rows = [];
  const eq0 = (await side.ev('window.moyuDev.profile()')).Equipped;
  for (const role of ROLES) {
    await openPanel(side, '皮肤');
    await clickSel(side, '#pet [data-act=role]');
    await clickSel(side, `#pet .role-cell[data-role=${role}]`, 300);
    await side.ev(`window.__b.ready(() => document.querySelector('#pet .role-picker g.bear[data-preview]'))`);
    const pv = await side.ev(`(() => { const g = document.querySelector('#pet .role-picker g.bear[data-preview]'); return g && { role: g.dataset.role, state: g.dataset.state, ready: g.dataset.ready }; })()`);
    await clickSel(side, '#pet [data-act=role-confirm]', 500);
    await side.waitFor(`window.__b.save() === '已保存' && !document.querySelector('#pet .role-picker')`, 8000);
    const stage = await side.ev(`(() => { const g = document.querySelector('#pet .skin .skin-stage g.bear[data-preview]'); return g && g.dataset.role; })()`);
    await closePanels(side);
    await side.ev('window.__b.ready()');
    const me = await side.ev(`(() => { const g = window.__b.me(), p = window.moyuRig.probe('self'); return { role: g.dataset.role, state: g.dataset.state, probe: p?.role }; })()`);
    const prof = await side.ev('window.moyuDev.profile()');
    rows.push({ role, preview: pv, stage, scene: me, saved: prof.Role, chosen: prof.RoleChosen, equipSame: JSON.stringify(prof.Equipped) === JSON.stringify(eq0) });
  }
  await side.load();
  const after = await side.ev(`(() => { const g = window.__b.me(); return { role: g.dataset.role, state: g.dataset.state, save: window.__b.save() }; })()`);
  check(`${L}B14-81 选角色页依次选 F01—F06、"就选这位"：预览、皮肤页、场景里都换成这只（状态 F0x:…）、档里角色跟着变、装备不变；刷新后还是 F06、"已保存"`,
    rows.length === 6 && rows.every(r => r.preview?.role === r.role && r.preview.ready === 'true' && r.stage === r.role && r.scene.role === r.role && r.scene.probe === r.role && r.scene.state.startsWith(r.role + ':') && r.saved === r.role && r.chosen === true && r.equipSame)
      && after.role === 'F06' && after.state.startsWith('F06:') && after.save === '已保存', { rows, after });
}

/** B14-90（含 B14-80 旧档那一半）：写入 B12 版本存档夹具再打开；再刷新一次。fixture 由调用方造好写进去。 */
async function legacyCase(side, check, fixture) {
  const L = side.label;
  const read = async () => side.ev(`(async () => {
    const p = await window.moyuDev.profile();
    const legacy = document.querySelector('#pet [data-note=legacy-cleared]'), offer = document.querySelector('#pet [data-note=role-offer]');
    return { p, legacy: legacy && legacy.innerText.replace(/知道了\\s*$/, '').trim(), offer: !!offer, role: window.__b.me()?.dataset.role };
  })()`);
  const first = await read();
  await openPanel(side, '皮肤');
  const cells = await side.ev(`(async () => { const ids = []; for (const t of ['Hat', 'Cloth', 'Rod']) { document.querySelector('#pet [data-tab=' + t + ']').click(); await window.__b.frames(2); ids.push(...[...document.querySelectorAll('#pet .skin-cell')].map(c => c.dataset.skin + ':' + c.dataset.owned)); } return ids; })()`);
  const skinText = await side.ev(`document.querySelector('#pet .skin').innerText`);
  const coinsShown = await side.ev(`document.querySelector('#pet [data-stat=skin-coins]')?.innerText.trim()`);
  await closePanels(side);
  // "知道了"
  const ok = await side.ev(`window.__b.center(document.querySelector('#pet [data-act=legacy-ok]'))`);
  if (ok) await side.click(ok, 400);
  const gone = await side.ev(`!document.querySelector('#pet [data-note=legacy-cleared]')`);
  await side.load();
  const second = await read();
  const keep = ['Coins', 'Fish', 'Records', 'Ledger', 'Tanks', 'BackgroundTankId', 'Groups', 'ModeInputs', 'LifetimeInputs', 'NewFishIds', 'DuplicateStreak', 'DrawSeq'];
  const diff1 = keep.filter(k => JSON.stringify(first.p[k]) !== JSON.stringify(fixture[k]));
  const diff2 = keep.filter(k => JSON.stringify(second.p[k]) !== JSON.stringify(fixture[k]));
  const cleared = p => p.Schema === 3 && p.OwnedSkins.length === 0 && p.Equipped.Hat === 'BASE_HAT' && p.Equipped.Cloth === 'BASE_CLOTH' && p.Equipped.Rod === 'BASE_ROD' && Object.keys(p.Equipped).length === 3 && p.Role === 'F01' && p.RoleChosen === false;
  check(`${L}B14-90 写入 B12 版本存档夹具（16 件旧外观全有、装着 WEB_CHAR_02/ROD_01/GLOVE_03/SCENE_02，金币 345，连续重复 2，有鱼、账本）后打开：外观清退成基础三件、角色 F01；皮肤页没有旧的 16 件（93 格全是新 ID、都未拥有）；金币 345、鱼篓、收藏、图鉴、账本、各玩法进度逐项和夹具相等；清退提示出一次，"知道了"后消失；再刷新结果相同、不再提示`,
    cleared(first.p) && cleared(second.p) && diff1.length === 0 && diff2.length === 0 && first.legacy === TXT('TXT-SKIN-022') && gone && !second.legacy
      && cells.length === 93 && cells.every(c => !/WEB_/.test(c)) && cells.filter(c => c.endsWith(':true')).length === 3 && !/WEB_|手套/.test(skinText) && coinsShown === '345',
    { first: { legacy: first.legacy, equipped: first.p.Equipped, owned: first.p.OwnedSkins.length, role: first.p.Role, chosen: first.p.RoleChosen, schema: first.p.Schema }, diff1, diff2, cells: cells.length, coinsShown, gone, secondLegacy: second.legacy });
  check(`${L}B14-80 旧档迁移后先显示 F01，出现一次选角色的入口`, first.role === 'F01' && first.offer, { role: first.role, offer: first.offer });
}

// ════════════════════════════════ 网页 ════════════════════════════════
async function runWeb({ main, base, check, skip, openTab, consoleErrors, setBuild, out, rel }, relay) {
  const { ev, waitFor, clickAt, send } = main;
  const B = expr => ev(`window.__b.${expr}`);
  const P = () => ev('window.moyuDev.profile()');
  // 画布按 4 倍像素画（小窗 400×225 → 画布 1600×900，一个像素就是一个场景单位），像素检查才分得出 1 的差（点击坐标仍是 CSS 像素）
  const dpr2 = () => send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 900, deviceScaleFactor: 4, mobile: false });
  await dpr2();

  async function load(url = base.href) {
    await send('Page.navigate', { url });
    if (!(await waitFor(`!!window.__b && !!window.moyuDev && !!document.querySelector('#pet svg.scene[data-scene-ready="true"]') && window.__b.save() === '已保存' && window.__b.me()?.dataset.ready === 'true'`, 40000)))
      throw new Error('页面没就绪：' + JSON.stringify(await ev(`({ save: window.__b?.save(), me: window.__b?.me()?.outerHTML.slice(0, 300) })`).catch(e => String(e))));
    await ev('window.__b.warm()');
    await sleep(200);
  }
  const settle = async () => { await sleep(900); return waitFor(`window.__b.save() === '已保存'`, 10000); };
  async function clearSave() {
    await send('Page.navigate', { url: 'about:blank' });
    await sleep(300);
    await send('Storage.clearDataForOrigin', { origin: base.origin, storageTypes: 'local_storage,indexeddb,cache_storage' });
    await load();
  }
  const side = { label: '', ev, waitFor, click: (p, s = 300) => clickAt(p, s), load: () => load(), clearSave };
  const sel = (s, settleMs) => clickSel(side, s, settleMs);
  const panel = name => openPanel(side, name);
  const close = () => closePanels(side);
  async function raw() {
    const rec = await B(`idb('get')`);
    return rec && { ...rec, seed: BigInt(/"Seed":(\d+)/.exec(rec.json)[1]), p: JSON.parse(rec.json.replace(/"Seed":(\d+)/, '"Seed":"$1"')) };
  }
  /** 改 IndexedDB 里的原始档再刷新（同 b13 的 patch）。 */
  async function patch(fn) {
    await settle();
    const rec = await raw();
    const p = rec.p;
    fn?.(p);
    const json = JSON.stringify(p).replace(/"Seed":"(\d+)"/, '"Seed":$1');
    await ev(`window.moyuDev.writeSave({ reload: false })`);
    await B(`idb('put', ${JSON.stringify({ revision: rec.revision + 1000, json })})`);
    await load();
    return p;
  }
  /** 开发入口造外观档（一笔普通保存）。 */
  const wardrobe = async spec => { const ok = await ev(`window.moyuDev.wardrobe(${JSON.stringify(spec)})`); await settle(); return ok; };
  /** 点一次抽取，跳过揭晓，读结果，然后装备或关闭。 */
  async function drawOnce({ equip = false } = {}) {
    await sel('#pet .draw-btn', 200);
    if (!(await waitFor(`!!document.querySelector('#pet .draw-result')`, 6000))) return null;
    const pre = await ev(`(() => { const d = document.querySelector('#pet .draw-result'); return { revealed: d.dataset.revealed, skip: !!d.querySelector('[data-act=skip]') }; })()`);
    if (pre.skip) await sel('#pet [data-act=skip]', 150);
    await waitFor(`document.querySelector('#pet .draw-result')?.dataset.revealed === 'true'`, 4000);
    const r = await ev(`(() => { const d = document.querySelector('#pet .draw-result'); return { skin: d.dataset.skin, dup: d.dataset.duplicate === 'true', guaranteed: d.dataset.guaranteed === 'true', seq: +d.dataset.seq, text: d.querySelector('[data-stat=result]')?.innerText.trim(), name: d.querySelector('.item-name')?.innerText.trim() }; })()`);
    r.pre = pre;
    await sel(equip ? '#pet [data-act=equip-drawn]' : '#pet [data-act=close-drawn]', 300);
    await waitFor(`!document.querySelector('#pet .draw-result')`, 6000);
    await settle();
    return r;
  }

  // ══════════ B14-30 / B14-09 / B14-02：新档首屏的请求（清缓存、先开网络记录再导航） ══════════
  await send('Network.setCacheDisabled', { cacheDisabled: true }).catch(() => { });
  let net = await main.recordNet();
  await load();
  setBuild(await ev(`document.querySelector('meta[name=app-build]')?.content`));
  if (want('30', '09', '02')) {
    await sleep(600);
    const role = net.list.filter(r => r.url.includes('/img/art/role/') && !r.url.includes('b14=1')).map(r => r.url.replace(/^.*\/img\/art\/role\//, ''));
    const log = await ev('window.moyuRig.log');
    const order = log.map(e => e.what.split(':')[0]);
    check('B14-09 新档首屏加载先后：manifest → states:F01 → image:F01/… → create（状态文件和这张图都到了才创建角色）',
      JSON.stringify(order.slice(0, 4)) === JSON.stringify(['manifest', 'states', 'image', 'create']) && log[1].what === 'states:F01' && log[2].what.startsWith('image:F01/'), log);
    check('B14-30 新档首屏（清缓存）只请求清单（带 ?v=构建号）、F01 的状态文件、这一张裸装图；不请求别的角色、别的帽衣组合、竿图（基础竿程序画）、特效贴图',
      role.length === 3 && /^manifest\.json\?v=/.test(role[0]) && role.some(u => /^states\/F01\.[0-9a-f]{10}\.json$/.test(u)) && role.some(u => /^F01\/base_base\.[0-9a-f]{10}\.webp$/.test(u)), role);
  }
  await net.stop();

  // ══════════ B14-80 新档：第一次提供选角色 ══════════
  if (want('80')) {
    await clearSave();
    const a = await ev(`(() => { const o = document.querySelector('#pet [data-note=role-offer]'); return { offer: o && o.innerText.trim(), role: window.__b.me().dataset.role, chosen: null }; })()`);
    // 关掉：这次不再出；没选过，刷新后还会出（开发假设，见开发记录 §3.6）
    await sel('#pet [data-act=role-offer-close]');
    const closed = await ev(`!document.querySelector('#pet [data-note=role-offer]')`);
    await load();
    const again = await ev(`!!document.querySelector('#pet [data-note=role-offer]')`);
    // 从入口进选角色页，选 F03
    await sel('#pet [data-act=role-offer]');
    const picker = await ev(`(() => { const p = document.querySelector('#pet .role-picker'); return p && { pick: p.dataset.pick, first: p.querySelector('.role-first')?.innerText.trim() }; })()`);
    await sel('#pet .role-cell[data-role=F03]');
    await sel('#pet [data-act=role-confirm]', 600);
    await settle();
    await close();
    const after = await ev(`!document.querySelector('#pet [data-note=role-offer]')`);
    await load();
    const reload = await ev(`({ offer: !!document.querySelector('#pet [data-note=role-offer]'), role: window.__b.me().dataset.role })`);
    const p = await P();
    check('B14-80 新档：先显示 F01，出现一次选角色的入口（"选一位伙伴……"）；关掉后这次不再出、没选过刷新后还会出；从入口选了 F03 以后入口消失，刷新也不再弹',
      a.role === 'F01' && a.offer?.startsWith(TXT('TXT-ROLE-002')) && closed && again && picker?.pick === 'F01' && after && !reload.offer && reload.role === 'F03' && p.Role === 'F03' && p.RoleChosen === true,
      { a, closed, again, picker, after, reload, saved: [p.Role, p.RoleChosen] });
  }

  // ══════════ B14-03 六角色 × 961 个状态逐个解析 ══════════
  if (want('03')) {
    const r = await ev(`(async () => {
      const m = await window.__b.man(), keys = m.slots.keys, bad = [], files = new Set(); let n = 0;
      for (const role of m.roles.map(r => r.id)) for (const h of keys) for (const c of keys) {
        const st = await window.moyuRig.resolve(role, h, c); n++;
        const okEyes = st && Array.isArray(st.eyes) && st.eyes.length === 2 && st.eyes.every(e => e.length === 2 && e.every(Number.isFinite));
        const okPt = k => st && Array.isArray(st[k]) && st[k].length === 2 && st[k].every(Number.isFinite);
        if (!st || st.missing || !st.file || !okEyes || !okPt('grip') || !okPt('ground') || !(st.nearPaw?.length >= 3)) bad.push(role + ':' + h + '_' + c);
        else files.add(st.url);
      }
      // 每个文件都在包里（HEAD 请求，不下载）
      const list = [...files], miss = [];
      for (let i = 0; i < list.length; i += 64) {
        const rs = await Promise.all(list.slice(i, i + 64).map(u => fetch(u, { method: 'HEAD' }).then(r => r.ok ? null : u + ' ' + r.status, e => u + ' ' + e)));
        miss.push(...rs.filter(Boolean));
      }
      return { n, bad: bad.slice(0, 20), badN: bad.length, files: list.length, miss: miss.slice(0, 20), missN: miss.length };
    })()`);
    check('B14-03 试穿入口逐个解析六角色 × 31 帽 × 31 衣：5,766 个状态都对上一个存在的文件（HEAD 200，5,766 个文件互不相同），每个带齐眼位（两点）、握点、脚位（ground）、近爪轮廓',
      r.n === 5766 && r.badN === 0 && r.files === 5766 && r.missN === 0, r);
  }

  // ══════════ B14-04 空位；B14-05 不叠部件；B14-06 30 根竿；B14-07 竿和帽衣互不牵连 ══════════
  if (want('04')) {
    const rows = [];
    for (const role of ROLES) for (const [kind, look, key] of [['裸装', BASE, 'base_base'], ['只戴帽', { ...BASE, hat: 'HAT_blue-chart' }, 'blue-chart_base'], ['只穿衣', { ...BASE, cloth: 'CLOTH_green-tea' }, 'base_green-tea']]) {
      const ok = await B(`wear(${JSON.stringify({ role, ...look })})`);
      const s = await ev(`(async () => { const g = window.__b.me(), st = (await window.__b.st(${JSON.stringify(role)}))[${JSON.stringify(key)}]; const cv = window.__b.grab(), p = window.moyuRig.probe('self');
        return { state: g.dataset.state, art: g.dataset.art, want: 'img/art/role/' + st.file, kind: st.kind, solid: window.__b.solid(cv, [p.foot[0] - 120, p.foot[1] - 260, p.foot[0] + 120, p.foot[1] + 5]).n }; })()`);
      rows.push({ role, kind, ok, ...s, good: ok && s.state === `${role}:${key}` && s.art === s.want && s.kind === { 裸装: 'bare', 只戴帽: 'hat-only', 只穿衣: 'body-only' }[kind] && s.solid > 500 });
    }
    check('B14-04 六角色各试裸装、只戴帽（蓝海图帽）、只穿衣（绿茶衣）：都画出来（画布上脚点附近有成片不透明像素），用的是空位为 base 的那个状态（base_base / 帽_base / base_衣），图就是清单里那一张',
      rows.length === 18 && rows.every(r => r.good), rows.filter(r => !r.good).concat(rows.slice(0, 3)));
  }
  if (want('05')) {
    const before = await ev(`window.moyuRig.stats().images`);
    const rec = await main.recordNet();
    const ok = await B(`wear(${JSON.stringify({ role: 'F02', ...full('gold-hour') })})`);
    await sleep(500);
    const reqs = rec.list.filter(r => r.url.includes('/img/art/role/') && !r.url.includes('b14=1')).map(r => r.url.replace(/^.*\/img\/art\/role\//, ''));
    await rec.stop();
    const after = await ev(`window.moyuRig.stats().images`);
    const added = after.filter(u => !before.includes(u)).map(u => u.replace('img/art/role/', ''));
    const p = await ev(`window.moyuRig.probe('self')`);
    const body = added.filter(u => u.startsWith('F02/'));
    check('B14-05 F02 整套缝时：只取了一张 F02 成衣图（gold-hour_gold-hour）加一根竿图（和特效贴图），没有单独的帽子、衣服部件图；绘制顺序里角色只画一次',
      ok && body.length === 1 && /^F02\/gold-hour_gold-hour\.[0-9a-f]{10}\.webp$/.test(body[0]) && added.filter(u => u.startsWith('rod/')).length === 1 && added.every(u => /^(F02|rod|fx)\//.test(u))
      && reqs.every(u => /^(states\/F02|F02\/gold-hour_gold-hour|rod\/gold-hour|fx\/)/.test(u)) && p.order.filter(o => o === 'body').length === 1,
      { added, reqs, order: p.order });
  }
  if (want('06', '07')) {
    // 开发入口 tryOn 没给的项按"档里的装备"补（不是按上一次试穿），所以每次都给全一身
    const look0 = { role: 'F04', hat: 'HAT_green-orange', cloth: 'CLOTH_blue-swallow', rod: 'BASE_ROD' };
    await B(`wear(${JSON.stringify(look0)})`);
    const art0 = await ev(`(() => { window.__rod0 = window.__b.grab(); return window.__b.me().dataset.art; })()`);
    const rows = [];
    const m = await B('man()');
    for (const th of THEMES) {
      const ok = await B(`wear(${JSON.stringify({ ...look0, rod: `ROD_${th}` })})`);
      // 竿画出来了：竿尖处有不透明像素，且竿那一块（竿柄到竿尖的外接框）和基础木竿时比变了一大片
      const s = await ev(`(() => { const g = window.__b.me(), p = window.moyuRig.probe('self'), cv = window.__b.grab(), a = p.rodButt, b = p.rodTip;
        const box = [Math.min(a[0], b[0]) - 10, Math.min(a[1], b[1]) - 30, Math.max(a[0], b[0]) + 10, Math.max(a[1], b[1]) + 30];
        return { art: g.dataset.art, rod: g.dataset.rodArt, aTip: window.__b.alphaNear(cv, b[0], b[1], 3), changed: window.__b.diff(window.__rod0, cv, box) }; })()`);
      rows.push({ th, ok, ...s, good: ok && s.art === art0 && s.rod === 'img/art/role/' + m.rods[th].file && s.aTip > 100 && s.changed > 200 });
    }
    check('B14-06 F04（绿橘帽 + 蓝燕衣）依次换 30 根竿：每次竿图换成清单里那一根、角色图地址不变（一直是 F04 绿橘_蓝燕）；30 根都画出来（竿尖处画布上有不透明像素，竿那一块和基础木竿时比变了一大片）',
      art0.includes('/F04/green-orange_blue-swallow.') && rows.length === 30 && new Set(rows.map(r => r.rod)).size === 30 && rows.every(r => r.good), { art0, bad: rows.filter(r => !r.good), sample: rows.slice(0, 2) });
    // B14-07
    const rodFixed = [];
    for (const th of ['white-ferry', 'green-heron', 'blue-glaze', 'purple-moth', 'gold-crane']) {
      await B(`wear(${JSON.stringify({ role: 'F03', hat: `HAT_${th}`, cloth: `CLOTH_${THEMES[(THEMES.indexOf(th) + 7) % 30]}`, rod: 'ROD_gold-wish' })})`);
      rodFixed.push(await ev(`({ art: window.__b.me().dataset.art, rod: window.__b.me().dataset.rodArt })`));
    }
    const lookFixed = [];
    for (const th of ['white-market', 'green-courier', 'blue-porcelain', 'purple-quartz', 'gold-sun']) {
      await B(`wear(${JSON.stringify({ role: 'F03', hat: 'HAT_blue-festival', cloth: 'CLOTH_green-frog', rod: `ROD_${th}` })})`);
      lookFixed.push(await ev(`({ art: window.__b.me().dataset.art, rod: window.__b.me().dataset.rodArt })`));
    }
    check('B14-07 竿固定（金柿灯竿）换 5 种帽衣：竿图一直是柿灯竿、角色图换了 5 次；帽衣固定（蓝潮鼓帽 + 绿蛙衣）换 5 根竿：角色图一直不变、竿图换了 5 次',
      new Set(rodFixed.map(r => r.rod)).size === 1 && rodFixed[0].rod.includes('rod/gold-wish.') && new Set(rodFixed.map(r => r.art)).size === 5
      && new Set(lookFixed.map(r => r.art)).size === 1 && lookFixed[0].art.includes('/F03/blue-festival_green-frog.') && new Set(lookFixed.map(r => r.rod)).size === 5,
      { rodFixed, lookFixed });
  }

  // ══════════ B14-09 只加载基础数据时不创建角色（好友的角色） ══════════
  if (want('09')) {
    await load();
    await ev('window.moyuDev.rigHold(true)');
    const n = await ev('window.moyuDev.roomFill(2)');
    await sleep(1500);
    const held = await ev(`(() => { const g = document.querySelector('#pet svg.scene g.friend g.bear'); return g && { role: g.dataset.role, ready: g.dataset.ready ?? null, actor: g.dataset.actor, created: window.moyuRig.log.some(e => e.what === 'create:' + g.dataset.actor), probe: window.moyuRig.probe(g) }; })()`);
    // 卡住时抓一张画布；放开、画出来以后再抓一张，比好友身体那一块：差得多说明卡住时那里确实没画它
    await ev(`(async () => { await window.__b.frames(2); window.__held = window.__b.grab(); return true; })()`);
    await ev('window.moyuDev.rigHold(false)');
    const ok = await B(`ready(() => document.querySelector('#pet svg.scene g.friend g.bear'))`);
    const log = (await ev('window.moyuRig.log')).map(e => e.what);
    const actor = held?.actor;
    const iS = log.indexOf('states:' + held?.role), iI = log.findIndex(w => w.startsWith('image:' + held?.role + '/')), iC = log.indexOf('create:' + actor);
    const cv = await ev(`(() => { const g = document.querySelector('#pet svg.scene g.friend g.bear'), f = window.__b.pt(g.dataset.foot), c = window.__b.grab(), box = [f[0] - 50, f[1] - 160, f[0] + 50, f[1] - 10];
      return { diff: window.__b.diff(window.__held, c, box), solidAfter: window.__b.solid(c, box).n }; })()`);
    check(`B14-09 卡住状态文件（只加载了基础数据）时加入一位 ${held?.role} 好友：1.5 秒里它没有被创建（没有 data-ready、没有 create 记录、probe 为空；放开画出来以后它身体那块画布和卡住时比变了一大片）；放开后按 states → image → create 的顺序画出来`,
      n === 2 && held && held.role !== 'F01' && held.ready === null && !held.created && held.probe === null && ok && iS >= 0 && iS < iI && iI < iC && cv.diff > 500 && cv.solidAfter > 500,
      { held: held && { role: held.role, ready: held.ready, created: held.created }, canvas: cv, order: [iS, iI, iC], log: log.slice(-6) });
    await ev(`window.moyuDev.room('end')`);
  }

  // ══════════ B14-02 页面部分：F02 只有一张成衣图，没有旧兔子 ══════════
  if (want('02')) {
    const rec = await main.recordNet();
    await load();
    await B(`wear({ role: 'F02', hat: 'BASE_HAT', cloth: 'BASE_CLOTH', rod: 'BASE_ROD' })`);
    await B(`wear(${JSON.stringify({ role: 'F02', ...full('gold-crane') })})`);
    const reqs = rec.list.map(r => r.url);
    await rec.stop();
    const st = await ev(`window.__b.st('F02')`);
    const srcs = Object.values(st).map(s => s.src);
    const imgs = (await ev(`window.moyuRig.stats().images`)).filter(u => u.includes('/F02/'));
    check('B14-02 页面：F02 裸装、鹤庭整套各画一次，F02 的状态都来自 round-v8 / crane-v9（961 个，没有 painted-round、actors/F02-rabbit）；整轮请求里没有 rabbit、painted-round；同一时刻 F02 只画一张成衣图',
      srcs.length === 961 && srcs.every(s => /^(round-v8|crane-v9)\//.test(s)) && !reqs.some(u => /rabbit|painted-round/i.test(u)) && imgs.length === 2
      && (await ev(`window.moyuRig.probe('self').order.filter(o => o === 'body').length`)) === 1, { layers: [...new Set(srcs.map(s => s.split('/')[0]))], imgs });
  }

  // ══════════ B14-10、11 握点和钓线 ══════════
  if (want('10', '11')) {
    await load();
    const groups = [];
    ROLES.forEach((role, i) => TIERS.forEach(t => groups.push({ role, theme: byTier(t)[i % 6] })));
    await gripCase(side, check, groups, ['路亚', '手竿']);
  }

  // ══════════ B14-12 换场景后握点还对 ══════════
  if (want('12')) {
    await load();
    await B(`wear(${JSON.stringify({ role: 'F02', ...full('gold-whale') })})`);
    const rows = [];
    for (let i = 0; i < 3; i++) {
      const id = MAP_IDS[i];
      await panel('地图');
      await sel(`#pet .map-row:nth-child(${i + 1})`, 0);
      await waitFor(`document.querySelector('#pet svg.scene').dataset.map === '${id}' && document.querySelector('#pet svg.scene').dataset.sceneReady === 'true'`, 15000);
      await close();
      for (const f of [MAPS[id].feet[1], MAPS[id].feet[3]]) {
        await clickAt(await B(`scene(${f.x}, ${f.y})`), 500);
        await B('ready()');
        const r = await ev(`(async () => { const B = window.__b, p = window.moyuRig.probe('self'), g = await B.geo(), cv = B.grab();
          window.moyuDev.play('lift'); const l = await B.until(() => { const q = window.moyuRig.probe('self'); return q.clip === 'lift' && q.clipElapsed >= 102 ? q : null; }, 3000);
          return { foot: p.foot, grip: p.grip, butt: p.rodButt, tip: p.rodTip, ls: p.lineStart, le: p.lineEnd, bob: p.bob, float: p.float, geo: { grip: g.grip, tip: g.tip, float: g.float }, aTip: B.alphaNear(cv, p.rodTip[0], p.rodTip[1], 3),
            lift: l && { grip: l.grip, butt: l.rodButt, tip: l.rodTip, ls: l.lineStart } }; })()`);
        const d = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
        rows.push({ map: id, foot: r.foot, gripButt: +d(r.grip, r.butt).toFixed(2), tipLine: +d(r.tip, r.ls).toFixed(2), geoGrip: +d(r.grip, r.geo.grip).toFixed(2), geoTip: +d(r.tip, r.geo.tip).toFixed(2), bobFloat: +d(r.bob, r.geo.float).toFixed(2),
          floatIn: inShallow(id, { x: r.bob[0], y: r.bob[1] }), aTip: r.aTip, lift: r.lift && [+d(r.lift.grip, r.lift.butt).toFixed(2), +d(r.lift.tip, r.lift.ls).toFixed(2)], footIn: inShore(id, { x: r.foot[0], y: r.foot[1] }) });
      }
    }
    check('B14-12 F02 鲸背整套，三张地图各站 2 个样例脚点：握点到竿柄 ≤ 2、线起点在竿尖（待机和提竿最高点）；待机握点、竿尖和按清单算的差 0.6 以内；浮漂在内核落漂点上、在浅水多边形里',
      rows.length === 6 && rows.every(r => r.footIn && r.gripButt <= 2 && r.tipLine <= 2 && r.geoGrip <= 0.6 && r.geoTip <= 0.6 && r.bobFloat <= 0.6 && r.floatIn && r.aTip > 100 && r.lift && r.lift[0] <= 2 && r.lift[1] <= 2), rows);
    await panel('地图'); await sel('#pet .map-row:nth-child(1)', 0); await waitFor(`document.querySelector('#pet svg.scene').dataset.sceneReady === 'true'`, 10000); await close();
  }

  // ══════════ B14-13 坐具落地、不滑动 ══════════
  if (want('13')) {
    await load();
    const rows = [];
    for (const cloth of SEATS) for (const [i, role] of ROLES.entries()) {
      const hat = i % 2 ? `HAT_${THEMES[(i * 5 + SEATS.indexOf(cloth) * 3) % 30]}` : 'BASE_HAT';
      await B(`wear(${JSON.stringify({ role, hat, cloth, rod: 'BASE_ROD' })})`);
      const r = await ev(`(async () => {
        const B = window.__b, P = () => window.moyuRig.probe('self');
        await B.toIdle(); await B.frames(2);
        const g = await B.geo(), art = await B.art(g.file, g.st.crop);
        const p0 = P();
        // 座线以下、脚点左边到右边 1/4 宽（避开钓线）这一块：待机时隔 150 毫秒抓两张，两张都不透明且相同的像素就是"不动的坐具"（金色特效的粒子在动，自动排除）
        const box = [p0.foot[0] - p0.display.width / 2, p0.seat[1], p0.foot[0] + p0.display.width / 4, p0.foot[1] + 3];
        const A1 = B.grab(); await new Promise(r => setTimeout(r, 150)); const A2 = B.grab();
        const [x0, y0, x1, y1] = [Math.floor((box[0] - A1.vx) * A1.k), Math.floor((box[1] - A1.vy) * A1.k), Math.ceil((box[2] - A1.vx) * A1.k), Math.ceil((box[3] - A1.vy) * A1.k)];
        const same = (a, b, i) => Math.max(Math.abs(a.d[i] - b.d[i]), Math.abs(a.d[i + 1] - b.d[i + 1]), Math.abs(a.d[i + 2] - b.d[i + 2]), Math.abs(a.d[i + 3] - b.d[i + 3])) <= 16;
        const mask = []; let low = -1;
        for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const i = (y * A1.w + x) * 4; if (A1.d[i + 3] > 200 && same(A1, A2, i)) { mask.push(i); low = Math.max(low, y); } }
        const at = async (clip, ms) => B.until(() => { const p = P(); return p.clip === clip && p.clipElapsed >= ms ? p : null; }, 4000);
        // 坐具有没有挪：在 ±3 像素（= 场景单位）里找让不动的坐具像素对得最齐的平移，应该是 (0,0) 附近（变形画法会让边缘差一点颜色，所以不要求逐像素相同）
        const one = p => { if (!p) return null; const c = B.grab(); let best = null;
          for (let dy = -3; dy <= 3; dy++) for (let dx = -3; dx <= 3; dx++) { let e = 0; for (const i of mask) { const j = i + (dy * c.w + dx) * 4; e += Math.abs(A1.d[i] - c.d[j]) + Math.abs(A1.d[i + 1] - c.d[j + 1]) + Math.abs(A1.d[i + 2] - c.d[j + 2]) + Math.abs(A1.d[i + 3] - c.d[j + 3]); } e /= Math.max(1, mask.length); if (!best || e < best.e) best = { dx, dy, e }; }
          let lowNow = -1; for (let y = y0; y < y1 + 6; y++) for (let x = x0; x < x1; x++) { const i = (y * c.w + x) * 4; if (c.d[i + 3] > 200 && same(A1, A2, i)) lowNow = Math.max(lowNow, y); }
          return { seat: p.seat, shadow: p.shadowBottom, order: p.order, shift: [best.dx, best.dy], err: +best.e.toFixed(1), low: lowNow < 0 ? null : (lowNow + 1) / c.k + c.vy }; };
        const idle = { seat: p0.seat, shadow: p0.shadowBottom, order: p0.order, shift: [0, 0], low: low < 0 ? null : (low + 1) / A1.k + A1.vy };
        window.moyuDev.play('lift'); const lift = one(await at('lift', 102));
        await B.until(() => P()?.clip === 'idle', 2000);
        window.moyuDev.play('miss'); const miss = one(await at('miss', 1200));
        // 坐具底边：成衣图里最下面一行实心像素（自己解码量的），换到场景
        const bottom = g.foot[1] + B.SC * (art.solid - g.st.ground[1]) * g.H;
        return { mounted: p0.mounted, foot: p0.foot, bottom, mask: mask.length, idle, lift, miss };
      })()`);
      const dd = (a, b) => a && b ? Math.hypot(a[0] - b[0], a[1] - b[1]) : 99;
      const ok = r.mounted && Math.abs(r.bottom - r.foot[1]) <= 1 && r.mask > 100 && ['lift', 'miss'].every(k => r[k] && dd(r[k].seat, r.idle.seat) <= 1 && Math.abs(r[k].shadow - r.idle.shadow) <= 1 && r[k].order.includes('shadow') && Math.abs(r[k].shift[0]) <= 1 && Math.abs(r[k].shift[1]) <= 1);
      rows.push({ role, hat, cloth, ok, mounted: r.mounted, bottomVsFoot: +(r.bottom - r.foot[1]).toFixed(2), mask: r.mask, seatMove: ['lift', 'miss'].map(k => r[k] && +dd(r[k].seat, r.idle.seat).toFixed(2)), shadowMove: ['lift', 'miss'].map(k => r[k] && +(r[k].shadow - r.idle.shadow).toFixed(2)),
        shift: ['lift', 'miss'].map(k => r[k] && r[k].shift.join(',') + ' e' + r[k].err) });
    }
    check('B14-13 四件坐具（世界树、鹤庭、鲸背、萤市提灯）× 六角色：清单标坐具；成衣图里坐具底边（自己解码量的最下面一行实心像素）在脚位线上（差 1 以内）；提竿最高点、落空终姿时座线、接触阴影底边没动（差 1 以内），画布上座线以下不动的坐具像素（自己逐像素对齐找平移）没有挪（差 1 以内），阴影一直画着',
      rows.length === 24 && rows.every(r => r.ok), { bad: rows.filter(r => !r.ok), sample: rows.slice(0, 4) });
  }

  // ══════════ B14-14 近爪；B14-16 眼位；B14-17 占位和体量 ══════════
  if (want('14', '16', '17')) {
    await load();
    const rows14 = [], rows16 = [];
    const sets = ['gold-hour', 'purple-moth', 'white-linen'];
    for (const [i, role] of ROLES.entries()) for (const [j, th] of sets.entries()) {
      await B(`wear(${JSON.stringify({ role, ...full(th) })})`);
      const r = await ev(`(async () => {
        const B = window.__b, P = () => window.moyuRig.probe('self');
        await B.toIdle(); await B.frames(2);
        const p = P(), g = await B.geo(), cv = B.grab();
        window.moyuDev.play('lift');
        const blink = [];
        for (let k = 0; k < 12; k++) { const q = P(); if (q.clip === 'lift' && q.clipElapsed > 40 && q.clipElapsed < 150) { const c = B.grab(); blink.push(q.eyes.map(e => B.alphaNear(c, e.center[0], e.center[1], 0.5))); } await B.tick(); }
        return { order: p.order, grip: p.grip, butt: p.rodButt, tip: p.rodTip, paw: p.nearPaw, eyes: p.eyes.map(e => e.center), wanted: p.eyesWanted, geoEyes: g.eyes, eyeAlpha: p.eyes.map(e => B.alphaNear(cv, e.center[0], e.center[1], 0.5)), blink, painted: g.st.painted };
      })()`);
      const ord = r.order;
      // 握柄那一段：沿竿的方向，握点前后各 12（场景单位）取 25 个点，看有几个落在近爪轮廓里；再量握点到轮廓的距离（在里面为 0）
      const poly = r.paw.map(([x, y]) => ({ x, y }));
      const u = [r.tip[0] - r.butt[0], r.tip[1] - r.butt[1]], ul = Math.hypot(...u);
      const handle = Array.from({ length: 25 }, (_, k) => ({ x: r.grip[0] + u[0] / ul * (k - 12), y: r.grip[1] + u[1] / ul * (k - 12) }));
      const covered = handle.filter(q => inPoly(q, poly)).length;
      const segD = (q, a, b) => { const vx = b.x - a.x, vy = b.y - a.y, t = Math.max(0, Math.min(1, ((q.x - a.x) * vx + (q.y - a.y) * vy) / (vx * vx + vy * vy || 1))); return Math.hypot(q.x - a.x - t * vx, q.y - a.y - t * vy); };
      const g0 = { x: r.grip[0], y: r.grip[1] }, inPaw = inPoly(g0, poly), gripD = inPaw ? 0 : Math.min(...poly.map((a, k) => segD(g0, a, poly[(k + 1) % poly.length])));
      if (j === 0) rows14.push({ role, set: th, order: ord.join('>'), inPaw, gripD: +gripD.toFixed(2), covered: covered + '/25', ok: ord.indexOf('body') < ord.indexOf('rod') && ord.indexOf('rod') < ord.indexOf('paw') && covered >= 6 });
      const d = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
      const e1 = r.eyes.map((e, k) => +d(e, r.geoEyes[k]).toFixed(2)), e2 = r.eyes.map((e, k) => +d(e, r.wanted[k]).toFixed(2));
      rows16.push({ role, set: th, painted: r.painted, vsManifest: e1, vsWanted: e2, alpha: r.eyeAlpha, blink: r.blink.length, blinkMin: Math.min(255, ...r.blink.flat()), ok: e1.every(v => v <= 1) && e2.every(v => v <= 1) && r.eyeAlpha.every(a => a >= 250) && r.blink.flat().every(a => a >= 250) });
    }
    if (want('14')) check('B14-14 六角色各 1 套（缝时整套）：绘制顺序是角色、竿、近爪（body < rod < paw）；近爪盖住握柄那一段（握点前后 ±12 的握柄上至少 6/25 个点落在近爪轮廓里；握点到轮廓的距离记下）', rows14.length === 6 && rows14.every(r => r.ok), rows14);
    if (want('16')) check('B14-16 六角色各 3 套（缝时、夜蛾、亚麻整套）：画出来的眼睛中心和按清单眼部修补块自己算的差 1 以内（和 rig 换算的清单眼位也差 1 以内）；待机和提竿眨眼那几帧眼睛中心处画布都不透明（不露底）',
      rows16.length === 18 && rows16.every(r => r.ok), rows16.filter(r => !r.ok).concat(rows16.slice(0, 2)));
    if (want('17')) {
      const rows = [];
      const looks = [BASE, ...['white-knit', 'green-ginkgo', 'blue-frostwood', 'purple-kite', 'gold-wish'].map(full), { hat: 'HAT_gold-sun', cloth: 'CLOTH_white-ferry', rod: 'ROD_blue-chart' }, { ...BASE, hat: 'HAT_purple-aurora' }, { ...BASE, cloth: 'CLOTH_gold-crane' }, { hat: 'HAT_green-frog', cloth: 'CLOTH_purple-firefly', rod: 'BASE_ROD' }];
      const foot0 = await ev(`window.__b.pt(window.__b.me().dataset.foot)`);
      for (const role of ROLES) for (const lk of looks) {
        await B(`wear(${JSON.stringify({ role, ...lk })})`);
        const r = await ev(`(() => { const p = window.moyuRig.probe('self'), h = window.__b.me().querySelector('.hitbox'); return { foot: p.foot, fp: p.footprint, hit: [h.getAttribute('cx'), h.getAttribute('cy'), h.getAttribute('rx'), h.getAttribute('ry')].join(), dataFoot: window.__b.me().dataset.foot }; })()`);
        rows.push({ role, look: lk.hat + '/' + lk.cloth, ...r });
      }
      const same = rows.every(r => near(r.foot[0], foot0[0], 0.01) && near(r.foot[1], foot0[1], 0.01) && r.fp.w === 180 && r.fp.h === 40 && near(r.fp.x, foot0[0] - 90, 0.01) && near(r.fp.y, foot0[1] - 20, 0.01) && r.hit === rows[0].hit);
      // 体量：六只裸装的可见高度（自己解码量），糯耳 ÷ 其余五只中位数
      const vis = {};
      for (const role of ROLES) {
        await B(`wear(${JSON.stringify({ role, ...BASE })})`);
        vis[role] = await ev(`(async () => { const g = await window.__b.geo(), a = await window.__b.art(g.file, g.st.crop); return { mine: (a.bottom - a.top) * g.H, rig: window.moyuRig.probe('self').display.visibleDesignHeight }; })()`);
      }
      const others = ROLES.filter(r => r !== 'F02').map(r => vis[r].mine).sort((a, b) => a - b);
      const ratio = vis.F02.mine / others[2];
      check('B14-17 六角色各换 10 种帽衣（含裸装、单件、跨套、坐具）：脚点、占地框 180×40、命中区都不变；糯耳裸装可见高度（自己解码量）÷ 其余五只裸装中位数在 0.938—1.069 之间（和 rig 量的差 1 以内）',
        rows.length === 60 && same && ratio >= 0.938 && ratio <= 1.069 && ROLES.every(r => Math.abs(vis[r].mine - vis[r].rig) <= 1),
        { ratio: +ratio.toFixed(4), vis: Object.fromEntries(Object.entries(vis).map(([k, v]) => [k, [+v.mine.toFixed(2), v.rig]])), feet: [...new Set(rows.map(r => r.foot.join()))], fp: rows[0].fp, hit: [...new Set(rows.map(r => r.hit))] });
    }
  }

  // ══════════ B14-15 落空终姿停约 2 秒 ══════════
  if (want('15')) {
    await load();
    await B(`wear(${JSON.stringify({ role: 'F05', ...full('green-orange') })})`);
    const r = await ev(`(async () => {
      const B = window.__b, P = () => window.moyuRig.probe('self'); await B.frames(3);
      const p = P(), box = [p.foot[0] - p.display.width * 0.5, p.foot[1] - p.display.height, p.foot[0] + p.display.width * 0.15, p.foot[1] + 2];
      const idle = B.grab();
      const rows = await B.trace(3500, { box, start: () => window.moyuDev.play('miss') });
      const end = B.grab();
      return { rows, back: B.align(idle, end, box), clip: P().clip, constants: window.moyuRig.constants };
    })()`);
    // 角色身体那一块逐帧不变的最长一段就是终姿
    let best = { from: 0, to: 0 }, cur = null;
    for (const row of r.rows) { if (row.d === 0) { cur = cur || { from: row.t }; cur.to = row.t; if (cur.to - cur.from > best.to - best.from) best = { ...cur }; } else cur = null; }
    const hold = best.to - best.from;
    check('B14-15 F05 落空一次：角色身体那一块画布（自己逐帧比像素）静止不动的最长一段 1.8—2.2 秒，从第 0.5 秒前后开始；3.5 秒后回到待机（clip=idle，身体那一块和落空前不用挪就对得最齐、平均误差小于 12）',
      hold >= 1800 && hold <= 2200 && best.from >= 400 && best.from <= 700 && r.clip === 'idle' && r.back.dx === 0 && r.back.dy === 0 && r.back.e < 12, { hold, from: best.from, to: best.to, back: r.back, clip: r.clip, frames: r.rows.length });
  }

  // ══════════ B14-20—22 特效 ══════════
  if (want('20', '21')) { await load(); await purpleCase(side, check); }
  if (want('22')) { await load(); await goldCase(side, check); }

  // ══════════ B14-23 白绿蓝没有特效；B14-24 单件各自触发；B14-25 混搭不继承 ══════════
  if (want('23')) {
    await load();
    const rows = [];
    for (const t of ['white', 'green', 'blue']) for (const th of byTier(t)) {
      await B(`wear(${JSON.stringify(full(th))})`);
      const idle = await B(`trace(1000)`);
      const lift = await B(`trace(1600, { start: () => window.moyuDev.play('lift') })`);
      rows.push({ th, nodes: Math.max(...idle.map(r => r.n), ...lift.map(r => r.n)), idleDiff: idle.filter(r => r.d > 0).length, tailDiff: lift.filter(r => r.t > 450 && r.d > 0).length });
    }
    check('B14-23 白、绿、蓝 18 套整套：待机 1 秒、提竿后 1.6 秒特效节点一直是 0；待机画布逐帧不变，提竿动作（290 毫秒）放完后画布也不再变（各至多 1 帧边缘差）',
      rows.length === 18 && rows.every(r => r.nodes === 0 && r.idleDiff <= 1 && r.tailDiff <= 1), rows.filter(r => r.nodes || r.idleDiff || r.tailDiff));
  }
  if (want('24', '25')) {
    await load();
    const cases = [
      ['只戴金帽（晨辉）', { ...BASE, hat: 'HAT_gold-sun' }, ['i:hat:gold-sun'], []],
      ['只穿金衣（鲤）', { ...BASE, cloth: 'CLOTH_gold-koi' }, ['i:body:gold-koi'], []],
      ['只拿金竿（鲸）', { ...BASE, rod: 'ROD_gold-whale' }, ['i:rod:gold-whale'], ['l:tip:gold-whale', 'l:water:gold-whale']],
      ['只拿紫竿（晶洞）', { ...BASE, rod: 'ROD_purple-quartz' }, [], ['l:rod:purple-quartz', 'l:tip:purple-quartz', 'l:water:purple-quartz']],
      ['B14-25 金帽（鹤庭）+ 白衣 + 紫竿（紫电）', { hat: 'HAT_gold-crane', cloth: 'CLOTH_white-dawn', rod: 'ROD_purple-ink' }, ['i:hat:gold-crane'], ['l:rod:purple-ink', 'l:tip:purple-ink', 'l:water:purple-ink']],
    ];
    const rows = [];
    for (const [name, look, idleWant, liftWant] of cases) {
      await B(`wear(${JSON.stringify(look)})`);
      const idle = await B(`trace(1200)`);
      const lift = await B(`trace(2600, { start: () => window.moyuDev.play('lift') })`);
      const idleSlots = [...new Set(idle.flatMap(r => r.slots.split(' ').filter(Boolean)))].sort();
      const liftOnly = [...new Set(lift.flatMap(r => r.slots.split(' ').filter(s => s.startsWith('l:'))))].sort();
      const allLift = [...new Set(lift.flatMap(r => r.slots.split(' ').filter(Boolean)))].sort();
      rows.push({ name, idleSlots, liftOnly, allLift, ok: JSON.stringify(idleSlots) === JSON.stringify([...idleWant].sort()) && JSON.stringify(liftOnly) === JSON.stringify([...liftWant].sort())
        && allLift.every(s => idleWant.includes(s) || liftWant.includes(s)) && (idleWant.length ? idle.filter(r => r.d > 0).length > idle.length / 2 : idle.filter(r => r.d > 0).length <= 1) });
    }
    if (want('24')) check('B14-24 单件：只戴金帽 → 只有帽位常驻；只穿金衣 → 只有衣位常驻；只拿金竿 → 竿位常驻、提竿加竿尖和浮标；只拿紫竿 → 待机没有、提竿时竿、竿尖、浮标；别的位置一直没有（有常驻时画布在动，没有时静止）',
      rows.slice(0, 4).every(r => r.ok), rows.slice(0, 4));
    if (want('25')) check('B14-25 金帽（鹤庭）+ 白衣 + 紫竿（紫电）：待机只有帽位鹤庭常驻；提竿时竿、竿尖、浮标是紫电；衣位一直没有，没有鹤庭的衣、竿特效', rows[4].ok, rows[4]);
  }

  // ══════════ B14-26 切装清干净 ══════════
  if (want('26')) { await load(); await switchCase(side, check); }

  // ══════════ B14-27 换角色、好友离开、切图 ══════════
  if (want('27')) {
    await load();
    await B(`wear(${JSON.stringify({ role: 'F01', ...full('gold-hour') })})`);
    const a0 = await ev(`(() => { const p = window.moyuRig.probe('self'); return { hat: p.anchors.hat, role: p.role, n: window.__b.fx('me').length }; })()`);
    await B(`wear(${JSON.stringify({ role: 'F06', ...full('gold-hour') })})`);
    const a1 = await ev(`(async () => { const p = window.moyuRig.probe('self'), g = await window.__b.geo(); return { hat: p.anchors.hat, head: p.anchors.head, role: p.role, n: window.__b.fx('me').length, actors: [...new Set(window.__b.fx().map(f => f.actor))] }; })()`);
    // 好友：金整套，离开后它那块画布回到它来之前的样子（本人先换成没有特效的白整套，免得本人的粒子飘进那一块）
    await B(`wear(${JSON.stringify({ role: 'F06', ...full('white-ferry') })})`);
    await ev(`(async () => { await window.__b.toIdle(); window.__g0 = window.__b.grab(); window.__me0 = window.moyuRig.probe('self').foot; return true; })()`);
    await ev('window.moyuDev.roomFill(2)');
    await ev(`window.moyuDev.roomLook('sim1', ${JSON.stringify({ role: 'F03', ...full('gold-sun') })})`);
    await B(`ready(() => document.querySelector('#pet svg.scene g.bear[data-actor=sim1]'))`);
    await sleep(600);
    const f0 = await ev(`(() => { const g = document.querySelector('#pet svg.scene g.bear[data-actor=sim1]'), f = window.__b.pt(g.dataset.foot); window.__fbox = [f[0] - 60, f[1] - 200, f[0] + 60, f[1] + 5];
      return { foot: f, n: window.__b.fx('sim1').length, drawn: window.__b.diff(window.__g0, window.__b.grab(), window.__fbox) }; })()`);
    await ev(`window.moyuDev.room('drop', 'sim1')`);
    await sleep(500);
    const f1 = await ev(`(() => { const me = window.moyuRig.probe('self').foot; return { n: window.__b.fx('sim1').length, bear: !!document.querySelector('#pet svg.scene g.bear[data-actor=sim1]'), meSame: me[0] === window.__me0[0] && me[1] === window.__me0[1], left: window.__b.diff(window.__g0, window.__b.grab(), window.__fbox) }; })()`);
    await ev(`window.moyuDev.room('end')`);
    await sleep(300);
    await B(`wear(${JSON.stringify({ role: 'F06', ...full('gold-hour') })})`);
    // 切图：换到 map2，本人站到新位置，原来那块不留特效
    const s0 = await ev(`(() => { const p = window.moyuRig.probe('self'); return { foot: p.foot, n: window.__b.fx('me').length }; })()`);
    await panel('地图'); await sel('#pet .map-row:nth-child(2)', 0);
    await waitFor(`document.querySelector('#pet svg.scene').dataset.map === 'map2' && document.querySelector('#pet svg.scene').dataset.sceneReady === 'true'`, 15000);
    await close();
    await B('ready()');
    await sleep(400);
    const s1 = await ev(`(() => { const p = window.moyuRig.probe('self'), f = ${JSON.stringify(s0.foot)}; return { foot: p.foot, n: window.__b.fx('me').length, hat: p.anchors.hat, moved: Math.hypot(p.foot[0] - f[0], p.foot[1] - f[1]) }; })()`);
    const hatNear = (h, f) => Math.abs(h[0] - f[0]) < 120 && f[1] - h[1] > 80 && f[1] - h[1] < 300;
    check('B14-27 金整套换角色 F01 → F06：特效节点仍是帽衣竿 3 处、都属于本人，帽位锚点跟到新角色头上；好友（金晨辉整套）断线离开后它的节点没了、它站过的那块画布回到它来之前的样子（差的像素不超过 50）；切到地图二后本人的特效跟着到新脚点（帽位锚点在新脚点上方）',
      a0.n === 3 && a1.n === 3 && a1.role === 'F06' && JSON.stringify(a1.actors) === '["me"]' && Math.hypot(a1.hat[0] - a0.hat[0], a1.hat[1] - a0.hat[1]) > 1 && hatNear(a1.hat, s0.foot)
      && f0.n === 3 && f0.drawn > 2000 && f1.n === 0 && !f1.bear && f1.meSame && f1.left <= 50 && s0.n === 3 && s1.n === 3 && hatNear(s1.hat, s1.foot),
      { a0, a1, friend: [f0, f1], map: [s0, s1] });
    await panel('地图'); await sel('#pet .map-row:nth-child(1)', 0); await waitFor(`document.querySelector('#pet svg.scene').dataset.sceneReady === 'true'`, 10000); await close();
  }

  // ══════════ B14-28 连续切装不堆积 ══════════
  if (want('28')) {
    await load();
    const count = () => ev(`(() => ({ dom: document.getElementsByTagName('*').length, anims: document.getAnimations().length, fx: document.querySelectorAll('#pet .fx-nodes i').length, bodies: window.moyuRig.stats().bodies, actors: window.moyuRig.stats().actors, loops: window.moyuRig.stats().loops }))()`);
    await B(`wear(${JSON.stringify(full('gold-sun'))})`);
    await sleep(500);
    const c0 = await count();
    for (let i = 0; i < 30; i++) await B(`wear(${JSON.stringify(full(i % 2 ? 'gold-sun' : 'purple-aurora'))})`);
    await ev(`window.moyuDev.play('lift')`);
    await sleep(2600);
    const c1 = await count();
    check('B14-28 金（晨辉）、紫（极光）整套来回切 30 次（停在同一套）：页面元素数、动画数、特效节点数、角色数和切之前相同，身体纹理缓存不超过 40，渲染循环 1 个',
      c1.dom === c0.dom && c1.anims === c0.anims && c1.fx === c0.fx && c1.actors === c0.actors && c1.bodies <= 40 && c1.loops === 1, { before: c0, after: c1 });
  }

  // ══════════ B14-29 每次提竿重新取参数，常驻不中断 ══════════
  if (want('29')) {
    await load();
    await B(`wear(${JSON.stringify(full('gold-wish'))})`);
    const lifts = [];
    for (let i = 0; i < 3; i++) {
      await ev(`window.moyuDev.play('lift')`);
      await sleep(150);
      lifts.push(await ev(`(() => { const p = window.moyuRig.probe('self'); return { liftNo: p.liftNo, seeds: p.fxSeeds, idleStarts: window.__b.fx('me').filter(f => f.kind === 'idle').map(f => f.slot + ':' + f.start).sort().join() }; })()`));
      await sleep(2500); // 一段 2305 毫秒放完再提（待确认 Q41 建议 A）
    }
    const seedOf = l => ['hat', 'clothes', 'rod'].map(k => l.seeds[k].seed).join();
    const idleOf = l => ['hat', 'clothes', 'rod'].map(k => l.seeds[k].idleSeed).join();
    check('B14-29 金柿灯整套连提 3 次（每次间隔 2.6 秒）：3 次的运动种子不全相同；常驻的种子和开始时间一直不变（时间一直往前走，提竿时不归零）',
      lifts.length === 3 && new Set(lifts.map(seedOf)).size === 3 && new Set(lifts.map(idleOf)).size === 1 && new Set(lifts.map(l => l.idleStarts)).size === 1 && lifts[2].liftNo - lifts[0].liftNo === 2,
      lifts.map(l => ({ liftNo: l.liftNo, seed: seedOf(l), idle: idleOf(l), idleStarts: l.idleStarts })));
  }

  // ══════════ B14-30 后半：换装时才请求新的 ══════════
  if (want('30')) {
    await clearSave();
    await wardrobe({ role: 'F02', roleChosen: true, own: [...Object.values(full('gold-hour')), ...Object.values(full('purple-ink'))], ...full('gold-hour') });
    const rec = await main.recordNet();
    await load();
    await sleep(800);
    const first = rec.list.filter(r => r.url.includes('/img/art/role/') && !r.url.includes('b14=1')).map(r => r.url.replace(/^.*\/img\/art\/role\//, ''));
    const n0 = rec.list.length;
    await B(`wear(${JSON.stringify(full('purple-ink'))})`);
    await sleep(500);
    const second = rec.list.slice(n0).filter(r => r.url.includes('/img/art/role/') && !r.url.includes('b14=1')).map(r => r.url.replace(/^.*\/img\/art\/role\//, ''));
    await rec.stop();
    const firstOk = first.length === 6 && first.some(u => u.startsWith('manifest.json?v=')) && first.some(u => u.startsWith('states/F02.')) && first.some(u => u.startsWith('F02/gold-hour_gold-hour.'))
      && first.some(u => u.startsWith('rod/gold-hour.')) && first.filter(u => u.startsWith('fx/')).length === 2;
    check('B14-30 清缓存、F02 金整套（缝时）打开到可操作：只请求清单、F02 状态文件、这一张成衣图、这一根竿和两张特效贴图（6 个）；切成紫电整套时才请求新的那张成衣图和那根竿（2 个，贴图不重取）',
      firstOk && second.length === 2 && second.some(u => u.startsWith('F02/purple-ink_purple-ink.')) && second.some(u => u.startsWith('rod/purple-ink.')), { first, second });
  }

  // ══════════ B14-31 五人同屏都有特效 ══════════
  if (want('31')) {
    await load();
    await B(`wear(${JSON.stringify({ role: 'F01', ...full('gold-sun') })})`);
    await ev('window.moyuDev.roomFill(5)');
    const golds = ['gold-crane', 'gold-whale', 'gold-hour', 'gold-koi'];
    for (let k = 1; k <= 4; k++) await ev(`window.moyuDev.roomLook('sim${k}', ${JSON.stringify({ role: ROLES[k], ...full(golds[k - 1]) })})`);
    for (let k = 1; k <= 4; k++) await B(`ready(() => document.querySelector('#pet svg.scene g.bear[data-actor=sim${k}]'))`);
    await sleep(500);
    const ids = ['me', 'sim1', 'sim2', 'sim3', 'sim4'];
    const r = await ev(`(async () => {
      const B = window.__b, ids = ${JSON.stringify(ids)};
      const f0 = window.moyuRig.stats().frames, t0 = performance.now();
      await new Promise(r => setTimeout(r, 2000));
      const idleFps = (window.moyuRig.stats().frames - f0) / ((performance.now() - t0) / 1000);
      ids.forEach(id => window.moyuDev.play('lift', id === 'me' ? 'self' : id));
      await new Promise(r => setTimeout(r, 600)); // 金竿的竿尖 110 毫秒起、浮标 385 毫秒起，600 毫秒时两段都在
      const per = ids.map(id => { const p = window.moyuRig.probe(id === 'me' ? 'self' : id); const n = B.fx(id);
        return { id, set: p.fxSeeds.hat.id, nodes: n.map(x => x.kind[0] + ':' + x.slot + ':' + x.set).sort(), foot: p.foot, anchors: p.anchors }; });
      const f1 = window.moyuRig.stats().frames, t1 = performance.now();
      for (let i = 0; i < 6; i++) { ids.forEach(id => window.moyuDev.play('lift', id === 'me' ? 'self' : id)); await new Promise(r => setTimeout(r, 500)); }
      const liftFps = (window.moyuRig.stats().frames - f1) / ((performance.now() - t1) / 1000);
      return { per, idleFps, liftFps, total: B.fx().length };
    })()`);
    const bad = r.per.filter(p => p.nodes.length !== 5 || !p.nodes.every(n => n.endsWith(':' + p.set)) || !['hat', 'body', 'grip', 'tip', 'water'].every(k => Math.abs(p.anchors[k][0] - p.foot[0]) < 300));
    check(`B14-31 房间演示 5 人各穿一套金整套一起提竿：每人 5 个节点（常驻帽衣竿 + 竿尖、浮标），都是自己那一套，锚点都在自己脚点附近（不串位）；帧率记下：待机 ${r.idleFps.toFixed(1)}、连提 ${r.liftFps.toFixed(1)} 帧/秒（不设门槛）`,
      r.per.length === 5 && new Set(r.per.map(p => p.set)).size === 5 && bad.length === 0 && r.total === 25, { per: r.per.map(p => ({ id: p.id, set: p.set, nodes: p.nodes.length })), bad, idleFps: +r.idleFps.toFixed(1), liftFps: +r.liftFps.toFixed(1) });
    await ev(`window.moyuDev.room('end')`);
  }

  // ══════════ B14-81 六角色切换 ══════════
  if (want('81')) { await clearSave(); await roleCase(side, check); }

  // ══════════ B14-82 页签只筛选；B14-83 概率显示；B14-84 余额不足；B14-85 预览未拥有 ══════════
  if (want('82')) {
    await clearSave();
    await wardrobe({ coins: 5000 });
    await load();
    await panel('皮肤');
    const tabs = await ev(`[...document.querySelectorAll('#pet .skin .tabpill')].map(b => b.dataset.tab + ':' + b.innerText.trim())`);
    // 抽到后页面会跳到抽到那件所在的页签（方便看它），所以每抽之前都点回"头饰"，记下点抽取时停在哪个页签
    const got = [], tabAt = [];
    for (let i = 0; i < 50; i++) {
      await sel('#pet .tabpill[data-tab=Hat]', 120);
      tabAt.push(await ev(`document.querySelector('#pet .tabpill.lime')?.dataset.tab`));
      const r = await drawOnce();
      if (!r) break;
      got.push(r.skin);
    }
    const p = await P();
    const cats = [...new Set(got.map(id => id.split('_')[0]))].sort();
    await close();
    check('B14-82 皮肤页页签只有头饰、衣服、鱼竿三个（没有手套、场景）；停在"头饰"页签连抽 50 次：抽到的帽、衣、竿三类都有（页签不改抽取范围），扣币和持有对得上',
      JSON.stringify(tabs) === JSON.stringify(['Hat:头饰', 'Cloth:衣服', 'Rod:鱼竿']) && got.length === 50 && tabAt.every(t => t === 'Hat') && JSON.stringify(cats) === '["CLOTH","HAT","ROD"]' && p.DrawSeq === 50,
      { tabs, n: got.length, cats, counts: Object.fromEntries(cats.map(c => [c, got.filter(g => g.startsWith(c)).length])), coins: p.Coins, owned: p.OwnedSkins.length });
  }
  if (want('83')) {
    await clearSave();
    await wardrobe({ own: ['HAT_white-dawn', 'ROD_gold-koi', 'CLOTH_blue-chart'], streak: 0, coins: 300 });
    const read = async () => {
      await panel('皮肤');
      await sel('#pet [data-act=odds]', 200);
      const r = await ev(`(() => { const o = document.querySelector('#pet .odds-detail'); return o && { pool: o.dataset.pool, streak: o.dataset.streak, unowned: o.dataset.unowned, poolText: o.querySelector('[data-stat=pool]')?.innerText.trim(), tiers: [...o.querySelectorAll('.tier-tag')].map(t => t.dataset.tier + ':' + t.dataset.percent + ':' + t.innerText.trim()), guaranteed: o.querySelector('[data-stat=guaranteed]')?.innerText.trim() ?? null, text: o.innerText }; })()`);
      const side2 = await ev(`({ streak: document.querySelector('#pet .skin-side [data-stat=streak]')?.dataset.streak, guaranteed: !!document.querySelector('#pet .skin-side [data-stat=guaranteed]') })`);
      await close();
      return { ...r, side: side2 };
    };
    const s0 = await read();
    await wardrobe({ streak: 4 });
    const s4 = await read();
    const p = await P();
    const k = 90 - p.OwnedSkins.length;
    check('B14-83 连续重复 0：概率说明是普通抽那套（白 44%、绿 30%、蓝 20%、紫 5%、金 1%，006 原句），没有必新那句；连续重复 4：只显示"下一抽必出新款。"和"每款机会为1/87"（未拥有 87 件），不出品阶概率；显示的计数和档里一致',
      s0.pool === 'all' && s0.streak === '0' && JSON.stringify(s0.tiers) === JSON.stringify(['White:44:白色 44%', 'Green:30:绿色 30%', 'Blue:20:蓝色 20%', 'Purple:5:紫色 5%', 'Gold:1:金色 1%']) && s0.poolText === TXT('TXT-SKIN-006') && !s0.guaranteed && !s0.side.guaranteed
      && s4.pool === 'new' && s4.streak === '4' && s4.unowned === String(k) && k === 87 && s4.guaranteed === TXT('TXT-SKIN-008') && s4.poolText === TXT('TXT-SKIN-009').replace('{未拥有数量}', k) && s4.tiers.length === 0 && !s4.text.includes('44%') && s4.side.guaranteed && p.DuplicateStreak === 4,
      { s0: { pool: s0.pool, streak: s0.streak, tiers: s0.tiers }, s4: { pool: s4.pool, streak: s4.streak, unowned: s4.unowned, guaranteed: s4.guaranteed, poolText: s4.poolText, tiers: s4.tiers } });
  }
  if (want('84')) {
    await clearSave();
    await wardrobe({ coins: 60 });
    await panel('皮肤');
    const r0 = await ev(`(() => { const b = document.querySelector('#pet .draw-btn'), l = document.querySelector('#pet [data-stat=lack]'); return { disabled: b.disabled, title: b.title, lack: l?.innerText.trim(), data: l?.dataset.lack }; })()`);
    await sel('#pet .draw-btn', 300);
    await sel('#pet .tabpill[data-tab=Rod]', 150);
    await sel('#pet .skin-cell[data-skin=ROD_gold-crane]', 200);
    await B(`ready(() => document.querySelector('#pet .skin-stage g.bear[data-preview]'))`);
    const pv = await ev(`(() => { const g = document.querySelector('#pet .skin-stage g.bear[data-preview]'); return { rod: g.dataset.rod, rodArt: g.dataset.rodArt, name: document.querySelector('#pet .item-name').dataset.name }; })()`);
    await close();
    const p = await P();
    check('B14-84 余额 60：抽取按钮不可用，写"金币不够，还差 40。"（data-lack 40）；点了不扣、不出结果页；仍能浏览和预览（点丹顶纸羽竿，预览换上这根竿）',
      r0.disabled && r0.lack === '金币不够，还差 40。' && r0.data === '40' && r0.title === r0.lack && p.Coins === 60 && p.DrawSeq === 0 && pv.rod === 'ROD_gold-crane' && pv.rodArt.includes('rod/gold-crane.') && pv.name === 'ROD_gold-crane', { r0, pv, coins: p.Coins });
  }
  if (want('85')) {
    await clearSave();
    const me0 = await ev(`window.__b.me().dataset.skins`);
    await panel('皮肤');
    await sel('#pet .tabpill[data-tab=Hat]', 150);
    await sel('#pet .skin-cell[data-skin=HAT_gold-crane]', 200);
    await B(`ready(() => document.querySelector('#pet .skin-stage g.bear[data-preview]'))`);
    const r = await ev(`(() => { const g = document.querySelector('#pet .skin-stage g.bear[data-preview]'), b = document.querySelector('#pet .item-row .equip'); return { hat: g.dataset.hat, state: g.dataset.state, ready: g.dataset.ready, equipOff: b.disabled, state2: document.querySelector('#pet .item-state').dataset.state, hint: document.querySelector('#pet [data-hint=locked]')?.innerText.trim() }; })()`);
    await sel('#pet .item-row .equip', 300);
    await close();
    const me1 = await ev(`window.__b.me().dataset.skins`);
    const p = await P();
    check('B14-85 新档点没有的鹤羽前庭礼冠：预览里穿上了（预览角色画成 F01:gold-crane_base）；装备按钮不可用、标"未拥有"和未拥有提示；点了装备也没装上，场景里的角色不变',
      r.hat === 'HAT_gold-crane' && r.state === 'F01:gold-crane_base' && r.ready === 'true' && r.equipOff && r.state2 === 'locked' && r.hint === TXT('TXT-SKIN-004') && me1 === me0 && p.Equipped.Hat === 'BASE_HAT', { r, me0, me1 });
  }

  // ══════════ B14-86 抽到后自己选装不装；B14-87 刷新不重置计数 ══════════
  if (want('86')) {
    await clearSave();
    await wardrobe({ coins: 300, streak: 0 });
    await panel('皮肤');
    const p0 = await P();
    // 第一抽：看揭晓前的样子，点跳过
    await sel('#pet .draw-btn', 150);
    await waitFor(`!!document.querySelector('#pet .draw-result')`, 6000);
    const pre = await ev(`(() => { const d = document.querySelector('#pet .draw-result'); return { revealed: d.dataset.revealed, skip: !!d.querySelector('[data-act=skip]'), preview: !!d.querySelector('g.bear') }; })()`);
    const pMid = await P();
    await sel('#pet [data-act=skip]', 150);
    const after = await ev(`(() => { const d = document.querySelector('#pet .draw-result'); return { revealed: d.dataset.revealed, skin: d.dataset.skin, dup: d.dataset.duplicate }; })()`);
    await sel('#pet [data-act=equip-drawn]', 600);
    await settle();
    const p1 = await P();
    const closed1 = await ev(`!document.querySelector('#pet .draw-result')`);
    // 第二抽：关闭
    const r2 = await drawOnce({ equip: false });
    const p2 = await P();
    await close();
    const slot = id => ({ HAT: 'Hat', CLOTH: 'Cloth', ROD: 'Rod' })[id.split('_')[0]];
    const cost = (p, q) => p.Coins - q.Coins;
    check('B14-86 第一抽：结果页先未揭晓（有"跳过"）、扣币和发放在揭晓前就存好了；点"跳过"立刻揭晓，点"装备"装上并关掉结果页；第二抽点"关闭"：没装上；两抽各扣一次（新款 100 / 重复 80），抽奖序号只加 2',
      pre.revealed === 'false' && pre.skip && pMid.DrawSeq === p0.DrawSeq + 1 && after.revealed === 'true' && closed1 && p1.Equipped[slot(after.skin)] === after.skin
      && !!r2 && (r2.skin === after.skin || p2.Equipped[slot(r2.skin)] !== r2.skin)
      && cost(p0, p1) === (after.dup === 'true' ? 80 : 100) && cost(p1, p2) === (r2.dup ? 80 : 100) && p2.DrawSeq === p0.DrawSeq + 2 && p2.Ledger.length === p0.Ledger.length + 2,
      { pre, after, equipped1: p1.Equipped, r2: r2 && { skin: r2.skin, dup: r2.dup }, equipped2: p2.Equipped, coins: [p0.Coins, pMid.Coins, p1.Coins, p2.Coins], seq: [p0.DrawSeq, p2.DrawSeq] });
  }
  if (want('87')) {
    await clearSave();
    await wardrobe({ streak: 3 });
    await load();
    await panel('皮肤');
    const s = await ev(`document.querySelector('#pet .skin-side [data-stat=streak]').dataset.streak`);
    await close();
    check('B14-87 连续重复 3 时刷新：档里和皮肤页显示的都还是 3', (await P()).DuplicateStreak === 3 && s === '3', { s });
  }

  // ══════════ B14-88 集齐停抽；B14-89 保存没就绪不收费 ══════════
  if (want('88')) {
    await clearSave();
    await wardrobe({ own: 'all', coins: 500 });
    await panel('皮肤');
    const r = await ev(`(() => { const b = document.querySelector('#pet .draw-btn'); return { disabled: b.disabled, all: b.dataset.allOwned, text: b.innerText.trim(), note: document.querySelector('#pet [data-stat=all-owned]')?.innerText.trim() }; })()`);
    await sel('#pet .draw-btn', 400);
    await close();
    const p = await P();
    check('B14-88 90 件全有：抽取按钮不可用、写"已集齐"和"已拥有全部可抽外观，不再扣除金币。"；点了余额仍 500、不出结果页',
      r.disabled && r.all === 'true' && r.text === '已集齐' && r.note === TXT('TXT-SKIN-015').split(' / ')[1] && p.Coins === 500 && p.DrawSeq === 0 && p.OwnedSkins.length === 90, { r, coins: p.Coins });
  }
  if (want('89')) {
    await clearSave();
    await wardrobe({ coins: 300 });
    await panel('皮肤');
    const p0 = await P(), saved0 = (await raw()).p;
    await ev('window.moyuDev.failSaves(true)');
    await sel('#pet .draw-btn', 1200);
    const r = await ev(`({ result: !!document.querySelector('#pet .draw-result'), notice: document.querySelector('.notice')?.innerText.trim() ?? null, err: document.querySelector('.notice')?.dataset.error ?? null })`);
    const p1 = await P();
    await ev('window.moyuDev.failSaves(false)');
    await sleep(300);
    const saved1 = (await raw()).p;
    await close();
    check('B14-89 模拟保存失败时点抽取：不扣币、不发东西（页面档和存档里的金币、持有、序号都不变），不出结果页，提示保存问题',
      !r.result && r.err === 'true' && p1.Coins === p0.Coins && p1.OwnedSkins.length === p0.OwnedSkins.length && p1.DrawSeq === p0.DrawSeq && saved1.Coins === saved0.Coins && saved1.DrawSeq === saved0.DrawSeq,
      { r, coins: [p0.Coins, p1.Coins, saved0.Coins, saved1.Coins], seq: [p0.DrawSeq, p1.DrawSeq] });
  }

  // ══════════ B14-90 旧档迁移（含 B14-80 旧档那一半） ══════════
  let legacyFixture = null;
  if (want('90', '80')) {
    await clearSave();
    await ev('window.moyuDev.injectFish(4)');
    await settle();
    const OLD = ['BASE_CHAR', 'BASE_ROD', 'BASE_GLOVE', 'BASE_SCENE', ...['CHAR', 'ROD', 'GLOVE', 'SCENE'].flatMap(c => [1, 2, 3].map(i => `WEB_${c}_0${i}`))];
    legacyFixture = await patch(p => {
      p.Schema = 2; delete p.Role; delete p.RoleChosen;
      p.OwnedSkins = [...OLD];
      p.Equipped = { Character: 'WEB_CHAR_02', Rod: 'WEB_ROD_01', Glove: 'WEB_GLOVE_03', Scene: 'WEB_SCENE_02' };
      p.Coins = 345; p.DuplicateStreak = 2; p.DrawSeq = 7;
      p.Fish[0].Place = 'Tank'; p.Fish[0].TankId = 'tank1'; p.BackgroundTankId = 'tank1';
      p.Ledger.push({ Id: 'legacy-draw-1', OpId: 'legacy-op-1', Kind: 'Draw', AtMs: 1765000000000, Delta: -100, BalanceAfter: 445, Lines: [], SkinId: 'WEB_SCENE_02', Duplicate: false, Guaranteed: false });
    });
    await legacyCase(side, check, legacyFixture);
  }

  // ══════════ B14-91 网页模拟房间 ══════════
  if (want('91')) {
    await load();
    await ev('window.moyuDev.roomFill(5)');
    for (let k = 1; k <= 4; k++) await B(`ready(() => document.querySelector('#pet svg.scene g.bear[data-actor=sim${k}]'))`);
    await panel('房间');
    await sleep(500);
    const r = await ev(`(() => ({
      scene: [...document.querySelectorAll('#pet svg.scene g.bear')].map(g => ({ id: g.dataset.actor, skins: g.dataset.skins, state: g.dataset.state, ready: g.dataset.ready })),
      panel: [...document.querySelectorAll('#pet .panel.room .member-row')].map(r => ({ id: r.dataset.member, look: r.querySelector('svg[data-member-look]')?.dataset.memberLook, ready: r.querySelector('g.bear')?.dataset.ready ?? null })),
    }))()`);
    await close();
    const sims = r.scene.filter(s => s.id !== 'me');
    const roles = sims.map(s => s.skins.split(' ')[0]);
    const dupRole = roles.find((x, i) => roles.indexOf(x) !== i);
    const samePanel = r.scene.every(s => r.panel.some(p => p.look === s.skins));
    check('B14-91 房间演示 5 人：模拟成员的角色、帽、衣、竿各不相同（四套互不相同，至少两人同角色不同装扮），都画出来了；房间面板里每人的小预览（data-member-look）和场景里的一致',
      sims.length === 4 && new Set(sims.map(s => s.skins)).size === 4 && sims.every(s => s.ready === 'true') && !!dupRole && new Set(sims.filter(s => s.skins.startsWith(dupRole + ' ')).map(s => s.skins)).size >= 2 && r.panel.length === 5 && samePanel,
      r);
    await ev(`window.moyuDev.room('end')`);
  }

  // ══════════ B14-93 界面文字和定稿一致 ══════════
  if (want('93')) await textCase();

  // ══════════ B14-94 缓存版本 ══════════
  if (want('94')) {
    const rec = await main.recordNet();
    await load();
    await sleep(400);
    const manUrl = rec.list.map(r => r.url).find(u => /\/img\/art\/role\/manifest\.json/.test(u));
    await rec.stop();
    const build = await ev(`document.querySelector('meta[name=app-build]').content`);
    const dir = rel?.dir || path.join(REPO, 'web/Moyu.Web/wwwroot');
    const roleDir = path.join(dir, 'img/art/role');
    const bad = [];
    let n = 0;
    const walk = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (/\.(webp|json)$/.test(e.name) && !/^(manifest|sources)\.json$/.test(e.name)) {
      n++; const m = /\.([0-9a-f]{10})\.(webp|json)$/.exec(e.name); const h = crypto.createHash('sha256').update(fs.readFileSync(p)).digest('hex').slice(0, 10); if (!m || m[1] !== h) bad.push(path.relative(roleDir, p)); } } };
    walk(roleDir);
    check('B14-94 角色素材地址都带版本：清单按 ?v=<构建号> 取（换构建就换地址）；状态文件、角色图、竿图、特效贴图的文件名里 10 位哈希等于文件内容 SHA-256 前 10 位（换图就换地址，旧缓存不会被当成新图）',
      manUrl && manUrl.endsWith('manifest.json?v=' + encodeURIComponent(build)) && n === 5804 && bad.length === 0, { manUrl: manUrl?.replace(/^.*\/img/, 'img'), build, files: n, bad: bad.slice(0, 10) });
  }

  // ══════════ B14-95 皮肤页排版（B8-06 的量法，三个页签各选最长名字那件） ══════════
  if (want('95')) {
    await load();
    await panel('皮肤');
    const res = [];
    for (const tab of ['Hat', 'Cloth', 'Rod']) {
      await sel(`#pet .tabpill[data-tab=${tab}]`, 150);
      const longest = await ev(`[...document.querySelectorAll('#pet .skin-cell')].sort((a, b) => b.querySelector('.nm').innerText.length - a.querySelector('.nm').innerText.length)[0].dataset.skin`);
      await sel(`#pet .skin-cell[data-skin="${longest}"]`, 250);
      res.push(await ev(`(() => {
        const p = document.querySelector('#pet').getBoundingClientRect(), s = p.width / 1600;
        const R = x => { const r = x.getBoundingClientRect ? x.getBoundingClientRect() : x; return { l: (r.left - p.left) / s, t: (r.top - p.top) / s, r: (r.right - p.left) / s, b: (r.bottom - p.top) / s }; };
        const hit = (a, b, tol = 0) => Math.min(a.r, b.r) - Math.max(a.l, b.l) > tol && Math.min(a.b, b.b) - Math.max(a.t, b.t) > tol;
        const inside = (a, b, tol = 1) => a.l >= b.l - tol && a.t >= b.t - tol && a.r <= b.r + tol && a.b <= b.b + tol;
        const text = el => { const r = document.createRange(); r.selectNodeContents(el); return R(r.getBoundingClientRect()); };
        const cut = el => el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1;
        const panel = document.querySelector('#pet .skin'), P = R(panel), bad = [];
        let gridB = 0;
        for (const c of document.querySelectorAll('#pet .skin-cell')) {
          const nm = c.querySelector('.nm'), tag = c.querySelector('.tag'), C = R(c), N = text(nm);
          if (nm.getClientRects().length !== 1) bad.push('折行 ' + nm.innerText);
          if (!inside(N, C, 0)) bad.push('出卡 ' + nm.innerText);
          gridB = Math.max(gridB, C.b);
          if (tag) { const T = R(tag); gridB = Math.max(gridB, T.b); if (hit(T, N)) bad.push('标签压名字 ' + nm.innerText); if (T.t < (C.t + C.b) / 2) bad.push('标签太高 ' + nm.innerText); }
        }
        const list = document.querySelector('#pet .skin .skin-list'), L = R(list);
        if (gridB > L.b + 1) bad.push('卡片出卡片区');
        for (const sel of ['.skin-preview', '.item-name', '.item-state', '.item-row .btn', '.skin-desc']) { const e = document.querySelector('#pet .skin ' + sel); if (!e) bad.push('没有 ' + sel); else if (hit(R(e), L)) bad.push('压卡片区 ' + sel); }
        const nm = document.querySelector('#pet .skin .item-name'); if (nm.getClientRects().length !== 1) bad.push('预览名字折行');
        for (const e of panel.querySelectorAll('*')) {
          if (e.closest('svg') && e.tagName.toLowerCase() !== 'svg') continue;
          const r = e.getBoundingClientRect(); if (!r.width || !r.height) continue;
          if (!inside(R(e), P, 1)) bad.push('出面板 ' + (e.dataset?.stat || e.className));
          const txt = [...e.childNodes].some(n => n.nodeType === 3 && n.textContent.trim());
          if (txt && getComputedStyle(e).display !== 'inline' && cut(e) && !/auto|scroll/.test(getComputedStyle(e).overflowY)) bad.push('截断 ' + (e.dataset?.stat || e.className));
        }
        return { tab: ${JSON.stringify(tab)}, longest: ${JSON.stringify(longest)}, bad: [...new Set(bad)] }; })()`));
    }
    await main.shot('95-skin');
    await close();
    check('B14-95 皮肤页三个页签各选名字最长的那件：卡片名字一行、不出卡、标签不压名字且在下半格；预览、名字、状态、装备按钮、描述不压卡片区，预览名字一行；面板里的东西都不出面板、不截断（B8-06 的量法）',
      res.length === 3 && res.every(r => r.bad.length === 0), res);
  }

  // ══════════ B14-92 回环联机换装、重进 ══════════
  if (want('92')) await netCase();

  // ══════════ B14-97 整轮没有 404、没有报错（单独一轮主流程） ══════════
  if (want('97')) {
    await send('Page.navigate', { url: 'about:blank' });
    await sleep(300);
    await send('Storage.clearDataForOrigin', { origin: base.origin, storageTypes: 'local_storage,indexeddb' });
    const errs0 = consoleErrors.length;
    const rec = await main.recordNet();
    await load();
    await wardrobe({ coins: 400 });
    await panel('皮肤');
    for (const t of ['Hat', 'Cloth', 'Rod']) { await sel(`#pet .tabpill[data-tab=${t}]`, 120); await sel(`#pet .skin-cell[data-tier=Gold]`, 300); }
    await drawOnce({ equip: true });
    await sel('#pet [data-act=role]'); await sel('#pet .role-cell[data-role=F05]'); await sel('#pet [data-act=role-confirm]', 600);
    await close();
    for (const th of ['gold-sun', 'purple-aurora', 'gold-whale', 'purple-firefly']) { await B(`wear(${JSON.stringify(full(th))})`); await ev(`window.moyuDev.play('lift')`); await sleep(400); }
    await ev(`window.moyuDev.play('miss')`); await sleep(500); await ev(`window.moyuDev.play('catch')`); await sleep(500);
    await ev('window.moyuDev.roomFill(5)'); await sleep(2500); await ev(`window.moyuDev.room('end')`);
    await sleep(600);
    const bad = rec.list.filter(r => (r.status !== null && r.status >= 400) || (r.failed && !r.failed.includes('取消')));
    const role = rec.list.filter(r => r.url.includes('/img/art/role/')).length;
    await rec.stop();
    check('B14-97 清存档后主流程（皮肤页三个页签、抽一次并装备、选角色、换四套紫金整套提竿、落空、钓中、五人房间）：网络里没有 4xx、5xx 或失败的请求，控制台没有错误',
      bad.length === 0 && consoleErrors.length === errs0 && role >= 8, { requests: rec.list.length, role, bad, errors: consoleErrors.slice(errs0) });
  }

  // ══════════ B14-02 / B14-S2 正式包里的角色素材 ══════════
  if (want('S2', '02')) {
    const dir = rel?.dir;
    if (!dir) skip('B14-S2 Release 网页包里的角色素材', '没带 --release，不知道正式包在哪');
    else {
      const files = [];
      const walk = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else files.push({ p: path.relative(dir, p).replace(/\\/g, '/'), size: fs.statSync(p).size }); } };
      walk(dir);
      const role = files.filter(f => f.p.startsWith('img/art/role/'));
      const bad = role.filter(f => /painted-round|F02-rabbit|\.html?$|\.js$|\.psd$|\.kra$|mix-repairs|mix-checks|motion-checks|art-direction|sheets-current|mix-matrix|rabbit-review/i.test(f.p));
      const texts = role.filter(f => f.p.endsWith('.json') && !f.p.endsWith('sources.json')).map(f => fs.readFileSync(path.join(dir, f.p), 'utf8')).join('\n');
      const mb = b => +(b / 1048576).toFixed(1);
      check('B14-S2 / B14-02 Release 网页包里的角色素材：没有 painted-round、actors/F02-rabbit、评审页（.html）、制作源和评审脚本；游戏读的清单和状态文件里也不引用 painted-round、F02-rabbit；记下大小',
        role.length === 5806 && bad.length === 0 && !/painted-round|F02-rabbit/.test(texts),
        { roleFiles: role.length, roleMB: mb(role.reduce((a, f) => a + f.size, 0)), packageMB: mb(files.reduce((a, f) => a + f.size, 0)), bad: bad.slice(0, 10) });
    }
  }

  // ══════════ B14-AI1—3 看图用的截图（只在 B14_ONLY 里写了 AI 时跑，正式一轮不跑） ══════════
  // 每张只截本人角色那一块（脚点上方 330、左右各 170、下方 40 个场景单位；画布 4 倍像素，一个场景单位一个像素），在 map1 的样例脚点待机；
  // 再把同组的拼成 5×3 的总览（ai/sheets/），开发方逐张总览看。输出 ai/<组>/<名>.png、ai/sheets/<组>-<n>.png、ai/ai.json
  if ((process.env.B14_ONLY || '').split(',').includes('AI')) {
    const dir = path.join(out, 'ai');
    fs.rmSync(dir, { recursive: true, force: true });
    const list = [];
    await clearSave();
    await ev(`window.__b.still(false)`);
    const crop = async (group, name, look) => {
      if (!(await B(`wear(${JSON.stringify(look)})`))) throw new Error('试穿没画出来：' + JSON.stringify(look));
      await sleep(350);
      const box = await ev(`(() => { const [x, y] = window.__b.pt(window.__b.me().dataset.foot); const a = window.__b.scene(x - 170, y - 330), b = window.__b.scene(x + 170, y + 40); return { x: a.x, y: a.y, width: b.x - a.x, height: b.y - a.y, scale: 1 }; })()`);
      const r = await send('Page.captureScreenshot', { format: 'png', clip: box });
      const file = path.join(dir, group, name + '.png');
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
      list.push({ group, name, file: path.relative(out, file), look, state: await ev(`window.__b.me().dataset.state`) });
    };
    const themeName = th => ITEM_COPY[`HAT_${th}`]?.name ?? th;
    // AI1：糯耳裸装 + 30 整套；六只裸装同一个钓位
    await crop('ai1-F02', '00-bare', { role: 'F02', ...BASE });
    for (const [i, th] of THEMES.entries()) await crop('ai1-F02', `${String(i + 1).padStart(2, '0')}-${th}`, { role: 'F02', ...full(th) });
    for (const r of ROLES) await crop('ai1-six', `${r}-bare`, { role: r, ...BASE });
    // AI2：鹤庭羽冠 × 六角色 × 5 种身体（裸身 + 四件带坐具的衣服）
    for (const r of ROLES) for (const c of ['BASE_CLOTH', ...SEATS]) await crop('ai2-crane', `${r}-${c.replace(/^CLOTH_/, '')}`, { role: r, hat: 'HAT_gold-crane', cloth: c, rod: 'BASE_ROD' });
    // AI3：30 顶帽单戴 × 六角色；跨套每角色 30 张（帽、衣不同套，竿随机；固定种子，可复现）
    for (const r of ROLES) for (const th of THEMES) await crop(`ai3-hat-${r}`, th, { role: r, hat: `HAT_${th}`, cloth: 'BASE_CLOTH', rod: 'BASE_ROD' });
    let s = 20261218;
    const rnd = n => { s = (s * 1103515245 + 12345) % 2147483648; return Math.floor(s / 2147483648 * n); }; // 取高位（低位周期短，会重复）
    for (const r of ROLES) for (let i = 0; i < 30; i++) {
      const h = THEMES[rnd(30)]; let c = THEMES[rnd(30)]; if (c === h) c = THEMES[(THEMES.indexOf(c) + 1) % 30];
      const rod = THEMES[rnd(30)];
      await crop(`ai3-mix-${r}`, `${String(i + 1).padStart(2, '0')}-${h}+${c}`, { role: r, hat: `HAT_${h}`, cloth: `CLOTH_${c}`, rod: `ROD_${rod}` });
    }
    await ev(`window.moyuDev.tryOn()`);
    // 六只并排：本人 F01 + 4 名模拟成员 F02—F05 裸装；再把 sim4 换成 F06 截一次（房间最多 5 人）
    await ev(`window.moyuDev.roomFill(5)`);
    await sleep(800);
    for (const [k, set] of [[0, ['F02', 'F03', 'F04', 'F05']], [1, ['F02', 'F03', 'F04', 'F06']]]) {
      for (let i = 1; i <= 4; i++) await ev(`window.moyuDev.roomLook('sim${i}', ${JSON.stringify({ role: set[i - 1], ...BASE })})`);
      await B(`until(() => [...document.querySelectorAll('#pet svg.scene g.bear')].every(g => g.dataset.ready === 'true'), 8000)`);
      await sleep(600);
      const r = await send('Page.captureScreenshot', { format: 'png' });
      const file = path.join(dir, 'ai1-room', `room-${k + 1}.png`);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
    }
    await ev(`window.moyuDev.room('end')`);
    // 总览：同组 15 张一页
    const sheetTab = await openTab(null);
    await sheetTab.send('Emulation.setDeviceMetricsOverride', { width: 1800, height: 1300, deviceScaleFactor: 1, mobile: false });
    const groups = [...new Set(list.map(m => m.group))];
    let sheets = 0;
    for (const g of groups) {
      const items = list.filter(m => m.group === g);
      for (let i = 0; i < items.length; i += 15) {
        const cells = items.slice(i, i + 15).map(m => `<figure><img src="data:image/png;base64,${fs.readFileSync(path.join(out, m.file)).toString('base64')}"><figcaption>${m.name} · ${(m.state || '').replace(/</g, '')}</figcaption></figure>`).join('');
        const html = `<!doctype html><meta charset="utf-8"><style>body{margin:0;padding:8px;background:#cfd3da;font:12px "Microsoft YaHei",sans-serif;display:grid;grid-template-columns:repeat(5,344px);gap:8px}figure{margin:0;background:#fff;padding:2px}img{display:block;width:340px;height:370px}figcaption{padding:2px;white-space:nowrap;overflow:hidden}</style>${cells}`;
        await sheetTab.ev(`document.open(); document.write(${JSON.stringify(html)}); document.close(); true`);
        await sheetTab.waitFor(`[...document.images].every(i => i.complete)`, 10000);
        const hgt = await sheetTab.ev('document.documentElement.scrollHeight');
        const res = await sheetTab.send('Page.captureScreenshot', { format: 'png', clip: { x: 0, y: 0, width: 1800, height: hgt, scale: 1 }, captureBeyondViewport: true });
        fs.mkdirSync(path.join(dir, 'sheets'), { recursive: true });
        fs.writeFileSync(path.join(dir, 'sheets', `${g}-${i / 15 + 1}.png`), Buffer.from(res.data, 'base64'));
        sheets++;
      }
    }
    fs.writeFileSync(path.join(dir, 'ai.json'), JSON.stringify(list, null, 1));
    check('B14-AI 截图齐了（看图另做）：AI1 糯耳 31 张 + 六只裸装 6 张 + 房间并排 2 张；AI2 鹤庭羽冠 30 张；AI3 帽单戴 180 张、跨套 180 张',
      list.length === 31 + 6 + 30 + 180 + 180, { shots: list.length, sheets, dir });
  }

  check('B14 全程控制台没有报错', consoleErrors.length === 0, consoleErrors.slice(0, 5));

  // ─────────── B14-93 ───────────
  async function textCase() {
    const bad = [];
    const eq = (what, got, exp) => { if (got !== exp) bad.push({ what, got, exp }); };
    const leak = async where => { const t = await ev(`(() => { const p = document.querySelector('#pet'); const titles = [...p.querySelectorAll('[title]')].map(e => e.title).join(' '); return p.innerText + ' ' + titles; })()`); const m = t.match(/\b(?:HAT|CLOTH|ROD|BASE)_[A-Za-z-]+|\bF0[1-6]\b|WEB_[A-Z]+/g); if (m) bad.push({ what: '露出 ID：' + where, got: [...new Set(m)] }); };
    await clearSave();
    // 第一次入口
    eq('入口条', await ev(`document.querySelector('#pet [data-note=role-offer]')?.innerText.replace(/\\s+/g, ' ').trim()`), TXT('TXT-ROLE-002') + ' ' + TXT('TXT-ROLE-001'));
    await leak('场景');
    await sel('#pet [data-act=role-offer]');
    eq('选角色页标题', await ev(`document.querySelector('#pet .role-picker .over-head b')?.innerText.trim()`), TXT('TXT-ROLE-001'));
    eq('首次选择', await ev(`document.querySelector('#pet .role-first')?.innerText.trim()`), TXT('TXT-ROLE-002'));
    eq('确认', await ev(`document.querySelector('#pet [data-act=role-confirm]')?.innerText.trim()`), TXT('TXT-ROLE-003'));
    eq('使用中', await ev(`document.querySelector('#pet .role-cell[data-in-use=true] .tag')?.innerText.trim()`), TXT('TXT-ROLE-004'));
    for (const r of ROLES) {
      await sel(`#pet .role-cell[data-role=${r}]`, 150);
      eq(`${r} 名字`, await ev(`document.querySelector('#pet .role-cell[data-role=${r}] .nm')?.innerText.trim()`), ROLE_COPY[r].name);
      eq(`${r} 介绍`, await ev(`document.querySelector('#pet .role-intro')?.innerText.trim()`), ROLE_COPY[r].intro);
    }
    await leak('选角色页');
    await close();
    // 皮肤页
    await panel('皮肤');
    eq('角色入口', await ev(`document.querySelector('#pet [data-act=role]')?.innerText.trim()`), TXT('TXT-ROLE-001'));
    eq('页签', (await ev(`[...document.querySelectorAll('#pet .tabpill')].map(b => b.innerText.trim()).join(' / ')`)), TXT('TXT-SKIN-001'));
    const [locked, owned, equipped] = TXT('TXT-SKIN-002').split(' / ');
    const acts = TXT('TXT-SKIN-003').split(' / ');
    eq('抽取按钮', await ev(`document.querySelector('#pet .draw-btn')?.innerText.trim()`), acts[2]);
    eq('查看内容', await ev(`document.querySelector('#pet [data-act=odds]')?.innerText.trim()`), acts[3]);
    eq('单价', await ev(`document.querySelector('#pet .skin-side [data-stat=price]')?.textContent.trim()`), TXT('TXT-SKIN-005'));
    eq('连续重复', await ev(`document.querySelector('#pet .skin-side [data-stat=streak]')?.innerText.trim()`), TXT('TXT-SKIN-007').replace('{次数}', 0));
    let cells = 0;
    for (const tab of ['Hat', 'Cloth', 'Rod']) {
      await sel(`#pet .tabpill[data-tab=${tab}]`, 120);
      const ids = await ev(`[...document.querySelectorAll('#pet .skin-cell')].map(c => c.dataset.skin)`);
      for (const id of ids) {
        cells++;
        const c = await ev(`(() => { const c = document.querySelector('#pet .skin-cell[data-skin="${id}"]'); return { nm: c.querySelector('.nm').innerText.trim(), title: c.title, tag: c.querySelector('.tag')?.innerText.trim() ?? null }; })()`);
        eq(`${id} 格子名`, c.nm, ITEM_COPY[id]?.name); eq(`${id} 格子提示`, c.title, ITEM_COPY[id]?.name);
        await sel(`#pet .skin-cell[data-skin="${id}"]`, 60);
        const d = await ev(`(() => ({ name: document.querySelector('#pet .item-name')?.innerText.trim(), desc: document.querySelector('#pet .skin-desc')?.innerText.trim(), tier: document.querySelector('#pet .skin-stage .tier-tag')?.innerText.trim() ?? null, state: document.querySelector('#pet .item-state')?.innerText.trim(), equip: document.querySelector('#pet .item-row .equip')?.innerText.trim(), hint: document.querySelector('#pet [data-hint=locked]')?.innerText.trim() ?? null }))()`);
        eq(`${id} 名字`, d.name, ITEM_COPY[id]?.name); eq(`${id} 描述`, d.desc, ITEM_COPY[id]?.desc);
        const def = POOL.find(p => p.id === id);
        eq(`${id} 品阶`, d.tier, def ? TIER_NAME[def.tier] : null);
        if (def) { eq(`${id} 状态`, d.state, locked); eq(`${id} 格子标签`, c.tag, locked); eq(`${id} 装备按钮`, d.equip, acts[1]); eq(`${id} 未拥有提示`, d.hint, TXT('TXT-SKIN-004')); }
        else { eq(`${id} 状态`, d.state, equipped); eq(`${id} 格子标签`, c.tag, equipped); }
      }
    }
    void owned;
    await leak('皮肤页');
    // 概率说明（普通）
    await sel('#pet [data-act=odds]', 200);
    const o = await ev(`(() => { const o = document.querySelector('#pet .odds-detail'); return { title: o.querySelector('.over-head b')?.innerText.trim(), pool: o.querySelector('[data-stat=pool]')?.innerText.trim(), rules: o.querySelector('[data-stat=rules]')?.innerText.trim(), streak: o.querySelector('[data-stat=streak]')?.innerText.trim(), tiers: [...o.querySelectorAll('.tier-tag')].map(t => t.innerText.trim()), notes: o.querySelector('.skin-notes')?.innerText.trim(), text: o.innerText }; })()`);
    eq('概率说明标题', o.title, acts[3]); eq('普通抽公示', o.pool, TXT('TXT-SKIN-006')); eq('规则补充', o.rules, TXT('TXT-SKIN-020')); eq('说明里的计数', o.streak, TXT('TXT-SKIN-007').replace('{次数}', 0));
    eq('品阶标签', o.tiers.map(t => t.split(' ')[0]).join(' / '), TXT('TXT-SKIN-021'));
    eq('说明含单价', o.text.includes(TXT('TXT-SKIN-005')), true);
    eq('穿戴说明等', [TXT('TXT-SKIN-023'), TXT('TXT-SKIN-017'), TXT('TXT-SKIN-016')].every(t => o.notes?.includes(t)), true);
    await leak('概率说明');
    await close();
    // 必新
    await wardrobe({ streak: 4, coins: 100 });
    await panel('皮肤');
    eq('必新状态（侧栏）', await ev(`document.querySelector('#pet .skin-side [data-stat=guaranteed]')?.innerText.trim()`), TXT('TXT-SKIN-008'));
    await sel('#pet [data-act=odds]', 200);
    const g = await ev(`(() => { const o = document.querySelector('#pet .odds-detail'); return { pool: o.querySelector('[data-stat=pool]')?.innerText.trim(), g: o.querySelector('[data-stat=guaranteed]')?.innerText.trim(), text: o.innerText }; })()`);
    eq('必新概率', g.pool, TXT('TXT-SKIN-009').replace('{未拥有数量}', 90)); eq('必新那句', g.g, TXT('TXT-SKIN-008')); eq('必新时不出普通公示', g.text.includes(TXT('TXT-SKIN-006')), false);
    await close();
    // 抽到新款
    await panel('皮肤');
    const r1 = await drawOnce();
    eq('新款结果', r1?.text, TXT('TXT-SKIN-012').replace('{外观名}', ITEM_COPY[r1?.skin]?.name));
    // 抽到重复：把下一抽的那件先放进已拥有
    const rr = await raw();
    const dupId = nextDraw(rr.seed, rr.p.DrawSeq, [], 0);
    await wardrobe({ own: [...new Set([...rr.p.OwnedSkins, dupId])], streak: 0, coins: 100 });
    await panel('皮肤');
    const r2 = await drawOnce();
    eq('重复结果', r2?.text, TXT('TXT-SKIN-013').replace('{外观名}', ITEM_COPY[dupId]?.name));
    eq('预知的重复件', r2?.skin, dupId);
    // 余额不足（还差 80）、集齐
    eq('余额不足', await ev(`document.querySelector('#pet [data-stat=lack]')?.innerText.trim()`), TXT('TXT-SKIN-014').replace('{金币}', 80));
    await close();
    await wardrobe({ own: 'all' });
    await panel('皮肤');
    const [tag, note] = TXT('TXT-SKIN-015').split(' / ');
    eq('集齐标签', await ev(`document.querySelector('#pet .draw-btn')?.innerText.trim()`), tag);
    eq('集齐说明', await ev(`document.querySelector('#pet [data-stat=all-owned]')?.innerText.trim()`), note);
    await leak('集齐');
    await close();
    // 页面上不好造出来的几句（确认框、未就绪、处理中）：查 Texts.cs 里的原句
    const cs = name => new RegExp(`${name}(?:\\(long \\w+\\))? (?:=|=>) \\$?"([^"]*)"`).exec(TEXTS)?.[1];
    eq('确认（010）', cs('DrawConfirm'), TXT('TXT-SKIN-010').replace('{余额}', '{balance}'));
    eq('确认补充（011）', cs('DrawConfirmNote'), TXT('TXT-SKIN-011'));
    eq('未就绪（018）', cs('ArtNotReady'), TXT('TXT-SKIN-018'));
    eq('处理中（019）', cs('Processing'), TXT('TXT-SKIN-019'));
    eq('清退（022，B14-90 比过页面）', cs('LegacyCleared'), TXT('TXT-SKIN-022'));
    check(`B14-93 走一遍选角色、皮肤页 ${cells} 格、概率说明（普通、必新）、抽到新款和重复、余额不足、集齐：六角色名和介绍、默认三件和 90 件的名字和描述、页签、品阶、状态、操作、公示、规则、保底、结果、集齐都和 06 定稿 Q34（及 03 保留的 TXT-SKIN-002—019）逐字一致；没有把物品 ID、角色 ID 露给玩家`,
      cells === 93 && bad.length === 0, { cells, bad: bad.slice(0, 20), badN: bad.length });
  }

  // ─────────── B14-92 ───────────
  async function netCase() {
    const people = [];
    const url = name => { const u = new URL(base.href); u.searchParams.set('net', relay.url); u.searchParams.set('name', name); return u.href; };
    async function person(name) {
      const t = await openTab(null, { isolated: true });
      await t.size(1600, 900);
      await t.send('Page.navigate', { url: url(name) });
      if (!(await t.waitFor(`!!window.__b && !!window.moyuNet && !!document.querySelector('#pet svg.scene[data-scene-ready="true"]') && window.__b.save() === '已保存'`, 40000))) throw new Error(name + ' 没加载出来');
      const p = { name, id: `u-${name}`, t, ev: t.ev, side: { label: '', ev: t.ev, waitFor: t.waitFor, click: (q, s = 300) => t.clickAt(q, s) } };
      p.roomPanel = async () => { if (!(await t.ev('!!window.__t.room()'))) { await closePanels(p.side); await openPanel(p.side, '房间'); } };
      people.push(p);
      return p;
    }
    /** 这一端看到的每个人的外观：{ 成员号: "角色 帽 衣 竿" }。 */
    const looks = p => p.ev(`(() => { const out = {}; const me = window.__b.me(); if (me) out[${JSON.stringify(p.id)}] = me.dataset.skins;
      for (const f of document.querySelectorAll('#pet svg.scene g.friend')) out[f.dataset.member] = f.querySelector('g.bear')?.dataset.skins; return out; })()`);
    const A = await person('A');
    await A.ev(`window.moyuDev.wardrobe({ own: 'all', roleChosen: true })`);
    await A.roomPanel();
    await clickSel(A.side, '[data-net=create]');
    await A.t.waitFor(`window.__t.room()?.count === '1'`, 8000);
    const lobby = relay.lobbyOf('A');
    for (const n of ['B', 'C', 'D', 'E']) {
      const p = await person(n);
      await p.ev(`window.moyuDev.wardrobe(${JSON.stringify({ own: 'all', roleChosen: true, role: ROLES[people.length - 1], ...full(THEMES[people.length * 5]) })})`);
      await p.roomPanel();
      relay.accept(n, lobby);
      await p.t.waitFor(`window.__t.room()?.count === '${people.length}'`, 8000);
    }
    await Promise.all(people.map(p => p.t.waitFor(`window.__t.room()?.count === '5'`, 8000)));
    for (const p of people) await closePanels(p.side);
    await sleep(800);
    const others = people.slice(1);
    const seen = async (pred, ms = 2000) => { const t0 = Date.now(); const res = await Promise.all(others.map(async p => { const ok = await p.t.waitFor(`(() => { const f = document.querySelector('#pet svg.scene g.friend[data-member="u-A"] g.bear'); return f && (${pred}); })()`, ms + 500); return { name: p.name, ok, at: Date.now() - t0 }; })); return res; };
    // A 换帽（皮肤页点格子、点装备）
    await openPanel(A.side, '皮肤');
    await clickSel(A.side, '#pet .tabpill[data-tab=Hat]', 150);
    await clickSel(A.side, '#pet .skin-cell[data-skin=HAT_gold-crane]', 200);
    const tHat = Date.now();
    await clickSel(A.side, '#pet .item-row .equip', 0);
    const hat = await seen(`f.dataset.hat === 'HAT_gold-crane'`);
    // A 换角色
    await clickSel(A.side, '#pet [data-act=role]');
    await clickSel(A.side, '#pet .role-cell[data-role=F04]', 200);
    await clickSel(A.side, '#pet [data-act=role-confirm]', 0);
    const role = await seen(`f.dataset.role === 'F04'`);
    await closePanels(A.side);
    void tHat;
    await sleep(800);
    const before = await Promise.all(people.map(looks));
    // A 离开再进
    await A.roomPanel();
    await clickSel(A.side, '#pet .room .leave', 600);
    await sleep(1500);
    const lobby2 = relay.lobbyOf('B') ?? lobby;
    relay.accept('A', lobby2);
    await A.t.waitFor(`window.__t.room()?.count === '5'`, 10000);
    await closePanels(A.side);
    await sleep(1500);
    const rejoin = await Promise.all(people.map(looks));
    // C 刷新后重进
    const C = people[2];
    await C.t.send('Page.navigate', { url: url('C') });
    await C.t.waitFor(`!!window.__b && !!window.moyuNet && window.__b.save() === '已保存' && !!document.querySelector('#pet svg.scene[data-scene-ready="true"]')`, 40000);
    await C.roomPanel();
    relay.accept('C', lobby2);
    await C.t.waitFor(`window.__t.room()?.count === '5'`, 10000);
    await closePanels(C.side);
    await sleep(1500);
    const reload = await Promise.all(people.map(looks));
    const norm = v => JSON.stringify(Object.keys(v).sort().map(k => [k, v[k]]));
    const ref = norm(before[0]);
    const all5 = arr => arr.every(v => Object.keys(v).length === 5 && norm(v) === ref);
    check('B14-92 回环联机 5 端：A 在皮肤页换上鹤羽前庭礼冠、在选角色页换成 F04，其余 4 端 2 秒内都看到；A 离开再进、C 刷新后重进，5 端看到的每个人的角色和三件装备都和之前一样',
      hat.every(h => h.ok && h.at <= 2000) && role.every(h => h.ok && h.at <= 2000) && all5(before) && JSON.parse(ref).find(([k]) => k === 'u-A')?.[1].startsWith('F04 HAT_gold-crane') && all5(rejoin) && all5(reload),
      { hat, role, before: before[0], same: [all5(before), all5(rejoin), all5(reload)], rejoinA: rejoin[0], reloadC: reload[2] });
    relay.close();
  }
}

// ════════════════════════════════ PC（--pc） ════════════════════════════════
// B14-96：用外壳（测试模式）跑 B14-10（每品阶 1 套、只路亚）、20—22、26、81、90，和网页同一套页面量法。
// B14-92 的回环联机走的是网页的 ?net= 回环服务，PC 的真实 Steam 联机在 B14-M2（真人两个账号），这里不跑。
async function runPc() {
  const { launch, PACKED } = await import('./b4.mjs');
  await runBatch({
    batch: 'b14-pc', helpers: HELPERS, async run({ check, setBuild }) {
      const { spawnSync } = await import('node:child_process');
      const PC = path.join(REPO, 'pc');
      if (!PACKED) {
        const r = spawnSync(process.execPath, [path.join(PC, 'build-web.mjs')], { cwd: PC, encoding: 'utf8', stdio: 'inherit' });
        if (r.status !== 0) throw new Error('网页发布失败（pc/build-web.mjs）');
      }
      const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'moyu-b14-pc-'));
      const p = await launch({ userData, port: Number(process.env.PC_PORT || 9373) });
      try {
        await p.send('Page.enable');
        await p.send('Page.addScriptToEvaluateOnNewDocument', { source: HELPERS });
        await p.ev(HELPERS);
        const ready = `!!window.__b && !!window.moyuDev && !!document.querySelector('#pet svg.scene[data-scene-ready="true"]') && window.__b.save() === '已保存' && window.__b.me()?.dataset.ready === 'true'`;
        if (!(await p.waitFor(ready, 40000))) throw new Error('PC 页面没就绪');
        // 外壳小窗按 1 倍像素画，画布一个像素是 4 个场景单位，竿尖那根细线读出来只有半透明；和网页一样按 4 倍像素画，像素检查才量得出来（只改绘制分辨率，不改布局）
        const vp = await p.ev('({ w: innerWidth, h: innerHeight })');
        await p.send('Emulation.setDeviceMetricsOverride', { width: vp.w, height: vp.h, deviceScaleFactor: 4, mobile: false }).catch(() => { });
        await sleep(500);
        setBuild(await p.ev(`document.querySelector('meta[name=app-build]')?.content`));
        await p.ev('window.__b.warm()');
        const side = {
          label: 'PC ', ev: p.ev, waitFor: p.waitFor, click: (q, s = 300) => p.click(q, s),
          async load() { await p.ev('location.reload(); true').catch(() => { }); await sleep(800); if (!(await p.waitFor(ready, 40000))) throw new Error('PC 页面刷新后没就绪'); await p.ev('window.__b.warm()'); await sleep(300); },
        };
        const groups = TIERS.map((t, i) => ({ role: ROLES[i], theme: byTier(t)[i] }));
        // 网页那边每段都先清档重开；PC 这边几段连着跑，段与段之间取消试穿、等本人回到待机（上一段留下的落空终姿会挡住下一段的提竿）
        const reset = () => p.ev('(async () => { await window.moyuDev.tryOn(); await window.__b.ready(); await window.__b.toIdle(); return true; })()');
        if (want('10')) await gripCase(side, check, groups, ['路亚']);
        if (want('20', '21')) { await reset(); await purpleCase(side, check, { idleMs: 1500 }); }
        if (want('22')) { await reset(); await goldCase(side, check, { idleMs: 1500 }); }
        if (want('26')) { await reset(); await switchCase(side, check); }
        if (want('81')) { await reset(); await roleCase(side, check); }
        if (want('90')) {
          // 夹具：当前档改成 B12 版本（版本 2、16 件旧外观），写进去再刷新
          await p.ev('window.moyuDev.injectFish(3)');
          await sleep(1200);
          const rec = await p.ev(`window.__b.idb('get')`);
          const fx = JSON.parse(rec.json.replace(/"Seed":(\d+)/, '"Seed":"$1"'));
          fx.Schema = 2; delete fx.Role; delete fx.RoleChosen;
          fx.OwnedSkins = ['BASE_CHAR', 'BASE_ROD', 'BASE_GLOVE', 'BASE_SCENE', ...['CHAR', 'ROD', 'GLOVE', 'SCENE'].flatMap(c => [1, 2, 3].map(i => `WEB_${c}_0${i}`))];
          fx.Equipped = { Character: 'WEB_CHAR_02', Rod: 'WEB_ROD_01', Glove: 'WEB_GLOVE_03', Scene: 'WEB_SCENE_02' };
          fx.Coins = 345; fx.DuplicateStreak = 2;
          const json = JSON.stringify(fx).replace(/"Seed":"(\d+)"/, '"Seed":$1');
          await p.ev(`window.moyuDev.writeSave({ reload: false })`);
          await p.ev(`window.__b.idb('put', ${JSON.stringify({ revision: rec.revision + 1000, json })})`);
          await side.load();
          await legacyCase(side, check, fx);
        }
        check('PC B14-96 PC 页面控制台没有报错', p.errors.length === 0, p.errors.slice(0, 5));
      } finally {
        await p.kill();
      }
    },
  });
}
