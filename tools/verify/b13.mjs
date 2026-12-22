#!/usr/bin/env node
// B13 场景与鱼类美术浏览器验收：执行 doc/测试用例/B13 场景与鱼类美术.md 里方式为 B、S 的用例，每个 check 名以用例号开头。
//
// 用法：
//   node tools/verify/b13.mjs [网址|--release] [输出目录]
//   --release：先照 CI 的方式发布本地 Release 包，挂在 http://127.0.0.1:5199/zhuomianmoyu/ 上测（推送前的主关卡）
//   node tools/verify/b13.mjs --pc [--release] [输出目录]：只跑 PC 外壳那一条（B13-71）。以测试模式启动 Electron（b4 的 launch），
//     不发系统键鼠：指针都是 CDP 送进页面的，穿透看外壳记的 ignoring；MOYU_PC_APP=<包里的 桌面摸鱼.exe> 改测打好的包。
//
// 区域判断不信页面：岸区、浅水多边形从策划交付的 map-layouts.json 读，按 02 §2.2 自己换算（scene-helpers.mjs）。
// 握点、竿柄端点、浮漂、波纹、脚点都按图形元素的实际位置量（getScreenCTM），再和页面写的 data-* 对照。
// 鱼嘴贴钩（B13-45）把正在显示的那一帧画到 canvas 上，自己找鱼头最前端，不用页面算的 data-mouth。
// 需要拦截、拖慢的请求走 CDP Fetch 域（cdp.mjs 的 intercept），网络记录走 Network 域（recordNet）。
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runBatch, sleep, near } from './cdp.mjs';
import { startRelay, CAPACITY } from './relay.mjs';
import { T_ as ROOM_T, ROOM_HELPERS } from './room-helpers.mjs';
import { MAPS, MAP_IDS, THEME_SRC, inShore, inShallow, inPoly, boxesOverlap, edgeProbe, concavePoint, shallowPoint, pt, dist } from './scene-helpers.mjs';
import { decodePng, pixel, colorDiff } from './png.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PC_MODE = process.argv.includes('--pc');
if (PC_MODE) process.argv.splice(process.argv.indexOf('--pc'), 1);

// ───── 素材实测数据（素材子代理量的；表里"下包后取""按清单"的值） ─────
const ART_SIZE = { map1: [1671, 941], map2: [1672, 941], map3: [1672, 941] };
const SPECIES = ['TMP_F001', 'TMP_F002', 'TMP_F003', 'TMP_F101', 'TMP_F201', 'TMP_F301'];
const SWIM_FRAMES = { TMP_F001: 44, TMP_F002: 48, TMP_F003: 37, TMP_F101: 47, TMP_F201: 42, TMP_F301: 57 };
const CATCH_FRAMES = 28;
const FPS = 25;
const SPECIES_MAP = { TMP_F001: 'map1', TMP_F002: 'map1', TMP_F003: 'map1', TMP_F101: 'map1', TMP_F201: 'map2', TMP_F301: 'map3' };
const SPECIES_LEN = { TMP_F001: [60, 100], TMP_F002: [120, 200], TMP_F003: [240, 400], TMP_F101: [450, 650], TMP_F201: [600, 900], TMP_F301: [900, 1300] };
// B13-28 采样点（场景坐标）：透明 2 个、不透明 2 个（岸区内、深水）
const ALPHA_PTS = {
  map1: { clear: [{ x: 800.5, y: 100.4 }, { x: 20.0, y: 876.1 }], solid: [{ x: 593.9, y: 425.6, kind: '岸区内' }, { x: 799.5, y: 719.2, kind: '深水' }] },
  map2: { clear: [{ x: 800.0, y: 100.4 }, { x: 19.6, y: 876.1 }], solid: [{ x: 573.3, y: 416.0, kind: '岸区内' }, { x: 800.0, y: 719.2, kind: '深水' }] },
  map3: { clear: [{ x: 800.0, y: 100.4 }, { x: 19.6, y: 876.1 }], solid: [{ x: 600.1, y: 418.0, kind: '岸区内' }, { x: 800.0, y: 719.2, kind: '深水' }] },
};
const ZIP = 'E:/Workspace/桌面摸鱼-素材/art-handoff-2026-12-11/zip/moyu-art-handoff-2026-12-11.zip';
const ZIP_SHA = '1a6af76a37bbf0ddf8d0f05fc9025caa0e1f04e5b46e6dcb11cc9f3a7163c904';
const POLE_STEP = 4.5 * 60 * 1000;

// ───── 页面里的取数小工具（每次加载自动注入） ─────
const HELPERS = ROOM_HELPERS + `
window.__s = {
  svg() { return document.querySelector('#pet svg.scene'); },
  scene(x, y) { const r = this.svg().getBoundingClientRect(); return { x: r.left + x / 1600 * r.width, y: r.top + y / 900 * r.height }; },
  toScene(sx, sy) { const r = this.svg().getBoundingClientRect(); return { x: (sx - r.left) / r.width * 1600, y: (sy - r.top) / r.height * 900 }; },
  pt(s) { if (!s) return null; const [x, y] = s.split(',').map(Number); return { x, y }; },
  center(e) { if (typeof e === 'string') e = document.querySelector(e); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; },
  rect(e) { if (typeof e === 'string') e = document.querySelector(e); if (!e) return null; const r = e.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height }; },
  btn(text) { return [...document.querySelectorAll('#pet button'), ...document.querySelectorAll('button')].find(b => b.offsetParent !== null && (b.title === text || (b.innerText || '').trim() === text)); },
  save() { return document.querySelector('[data-stat=save]')?.innerText.trim() ?? null; },
  pet() { return this.rect('#pet'); },
  info() {
    const s = this.svg(); if (!s) return null;
    const img = s.querySelector('image.scene-art');
    return { map: s.dataset.map, shown: s.dataset.sceneMap, src: s.dataset.sceneSrc, ready: s.dataset.sceneReady, rect: s.dataset.sceneRect, href: img?.getAttribute('href') ?? null,
      shore: s.querySelector('polygon.scene-shore')?.getAttribute('points') ?? null, shallow: s.dataset.shallow ?? null, skin: s.dataset.scene };
  },
  hitAt(sx, sy) {
    const e = document.elementFromPoint(sx, sy); if (!e) return 'none';
    const h = e.closest('[data-hit]'); if (h) return h.getAttribute('data-hit');
    if (e.closest('button')) return 'button';
    if (e.closest('#pet')) return 'pet-other:' + (e.getAttribute('class') || e.tagName);
    return 'desktop';
  },
  sceneHit(x, y) { const p = this.scene(x, y); return this.hitAt(p.x, p.y); },
  /** 元素自己坐标里的点 → 场景坐标（按元素实际的变换，含 CSS 变换）。 */
  ctmPt(el, x, y) { const p = new DOMPoint(x, y).matrixTransform(el.getScreenCTM()); return this.toScene(p.x, p.y); },
  /** 量的时候停住动画（小熊、好友的起伏，浮漂的晃动），量完放开。 */
  still(on) {
    let st = document.getElementById('__still');
    if (on && !st) { st = document.createElement('style'); st.id = '__still'; st.textContent = '#pet svg.scene * { animation: none !important; }'; document.head.appendChild(st); }
    if (!on && st) st.remove();
  },
  /** 一只熊：页面写的点和按图形量出来的点。 */
  measure(g) {
    const r2 = v => Math.round(v * 100) / 100;
    const q = p => p && { x: r2(p.x), y: r2(p.y) };
    const member = g.closest('g.friend')?.dataset.member ?? 'self';
    const mode = g.dataset.mode;
    const data = {}; for (const k of ['foot', 'grip', 'rodButt', 'rodTip', 'float', 'ripple']) data[k] = this.pt(g.dataset[k]);
    const foot = this.ctmPt(g, 0, 0);
    // B14 起角色、竿、线、浮漂由 js/rig.js 画在 canvas.rig 上，没有 SVG 图形可量：改按它这一帧实际画出来的点量
    // （moyuRig.probe，场景坐标）。竿柄端点 / 竿梢是竿图（或程序画的基础竿）实际的两端，握点是角色图上的握点，
    // 浮漂是线头挂着的那个漂，波纹是水面上的落漂点。量法变了，判定不变。
    const p = window.moyuRig?.probe(g) ?? null;
    const P = a => a && { x: a[0], y: a[1] };
    const butt = p && P(p.rodButt), tip = p && P(p.rodTip), grip = p && P(p.grip);
    const rodLen = butt && tip ? Math.hypot(tip.x - butt.x, tip.y - butt.y) : 0;
    const float = p && p.bobKind === 'float' ? P(p.bob) : null;
    const ripple = p && P(p.float);
    const ls = p && P(p.lineStart), le = p && P(p.lineEnd);
    const lineLen = ls && le ? r2(Math.hypot(le.x - ls.x, le.y - ls.y)) : null;
    return { member, mode, data, foot: q(foot), butt: q(butt), rodLen: r2(rodLen), grip: q(grip), float: q(float), ripple: q(ripple), lineD: ls && le ? 'M' + ls.x + ',' + ls.y + ' L' + le.x + ',' + le.y : null, lineLen };
  },
  /** 等画布按停住的动画重画两帧再量（rig.js 每帧读好友起伏的实际变换）；后台页面不出帧时最多等 300 ms。 */
  frames(n = 2) { return new Promise(ok => { const f = k => k ? requestAnimationFrame(() => f(k - 1)) : ok(); f(n); setTimeout(ok, 300); }); },
  async bears() { this.still(true); try { await this.frames(); return [...document.querySelectorAll('#pet svg.scene g.bear')].map(g => this.measure(g)); } finally { this.still(false); } },
  self() { const g = document.querySelector('#pet svg.scene g.bear[data-hit=character]'); return g ? this.pt(g.dataset.foot) ?? (() => { const m = /translate\\(([-\\d.]+) ([-\\d.]+)\\)/.exec(g.getAttribute('transform')); return { x: +m[1], y: +m[2] }; })() : null; },
  mode() { return document.querySelector('#pet svg.scene g.bear[data-hit=character]')?.dataset.mode ?? null; },
  prefs() { try { return JSON.parse(localStorage.getItem('moyu.prefs.v1') || 'null'); } catch { return 'bad'; } },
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
  /** 解码一张图，返回它的 alpha 外接框（alpha >= 128）和尺寸。 */
  async alphaBox(src, sx = 0, sy = 0, sw = 0, sh = 0) {
    const img = new Image(); img.src = src; await img.decode();
    sw = sw || img.naturalWidth; sh = sh || img.naturalHeight;
    const c = document.createElement('canvas'); c.width = sw; c.height = sh;
    const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(img, sx, sy, sw, sh, 0, 0, sw, sh);
    const a = g.getImageData(0, 0, sw, sh).data;
    let x0 = sw, x1 = -1, y0 = sh, y1 = -1;
    for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) if (a[(y * sw + x) * 4 + 3] >= 128) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
    return { w: img.naturalWidth, h: img.naturalHeight, x0, x1: x1 + 1, y0, y1: y1 + 1 };
  },
  /** 鱼头最前端：这一帧里最左的不透明列（alpha >= 128），取这一列不透明像素的平均 y（帧像素坐标）。 */
  async noseOf(src, vb) {
    const img = new Image(); img.src = src; await img.decode();
    const c = document.createElement('canvas'); c.width = vb.w; c.height = vb.h;
    const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(img, vb.x, vb.y, vb.w, vb.h, 0, 0, vb.w, vb.h);
    const a = g.getImageData(0, 0, vb.w, vb.h).data;
    for (let x = 0; x < vb.w; x++) { let n = 0, sy = 0; for (let y = 0; y < vb.h; y++) if (a[(y * vb.w + x) * 4 + 3] >= 128) { n++; sy += y; } if (n) return { x, y: sy / n }; }
    return null;
  },
  /** 两张图逐像素比（同尺寸）：差超过 tol 的像素占比。 */
  async imgDiff(srcA, vbA, srcB, tol = 40) {
    const draw = async (src, vb) => { const img = new Image(); img.src = src; await img.decode(); vb = vb || { x: 0, y: 0, w: img.naturalWidth, h: img.naturalHeight };
      const c = document.createElement('canvas'); c.width = vb.w; c.height = vb.h; const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(img, vb.x, vb.y, vb.w, vb.h, 0, 0, vb.w, vb.h); return { d: g.getImageData(0, 0, vb.w, vb.h).data, w: vb.w, h: vb.h }; };
    const A = await draw(srcA, vbA), B = await draw(srcB, null);
    if (A.w !== B.w || A.h !== B.h) return { size: [A.w, A.h, B.w, B.h] };
    let diff = 0, opaque = 0;
    for (let i = 0; i < A.d.length; i += 4) {
      const oa = A.d[i + 3] >= 128, ob = B.d[i + 3] >= 128;
      if (oa || ob) opaque++;
      if (oa !== ob || (oa && Math.max(Math.abs(A.d[i] - B.d[i]), Math.abs(A.d[i + 1] - B.d[i + 1]), Math.abs(A.d[i + 2] - B.d[i + 2])) > tol)) diff++;
    }
    return { diff, opaque, ratio: diff / Math.max(1, opaque) };
  },
};
// 上钩那条鱼的逐帧快照：每一帧动画（排在 art.js 取帧之后）记下帧号、所用帧框、钩位和屏上变换，用来量帧号序列和鱼嘴
window.__hookRec = [];
(function rec() {
  const el = document.querySelector('#pet svg.scene g.hook svg.fish');
  if (el && el.getAttribute('data-anim') === 'catch') {
    const vb = el.viewBox.baseVal, last = window.__hookRec[window.__hookRec.length - 1];
    const f = +el.getAttribute('data-frame');
    if (!last || last.frame !== f || last.el !== el.getAttribute('data-t0')) {
      const m = el.getScreenCTM(), sr = document.querySelector('#pet svg.scene').getBoundingClientRect();
      window.__hookRec.push({ t: Date.now(), frame: f, el: el.getAttribute('data-t0'), playT0: +el.getAttribute('data-play-t0'), frames: +el.getAttribute('data-frames'),
        src: el.getAttribute('data-src'), vb: { x: vb.x, y: vb.y, w: vb.width, h: vb.height }, hook: el.getAttribute('data-hook'), mouth: el.getAttribute('data-mouth'),
        m: { a: m.a, b: m.b, c: m.c, d: m.d, e: m.e, f: m.f }, sr: { x: sr.x, y: sr.y, w: sr.width, h: sr.height }, member: el.closest('g.hook')?.dataset.member });
    }
  }
  requestAnimationFrame(rec);
})();
`;

if (PC_MODE) {
  await runPc();
} else {
  const relay = await startRelay();
  await runBatch({ batch: 'b13', helpers: HELPERS, run: ctx => runWeb(ctx, relay) });
}

// ════════════════════════════════ 网页 ════════════════════════════════
// B13_ONLY=20,24,…：只跑这几段（写脚本时用；正式一轮不设，全部跑）
function want(...tags) {
  const only = (process.env.B13_ONLY || '').split(',').map(s => s.trim()).filter(Boolean);
  return !only.length || tags.some(t => only.includes(t));
}
async function runWeb({ main, base, check, skip, openTab, consoleErrors, setBuild, out, rel }, relay) {
  const { ev, waitFor, clickAt, dragBy, send } = main;
  const S = expr => ev(`window.__s.${expr}`);
  const P = () => ev('window.moyuDev.profile()');
  const info = () => S('info()');

  async function load(url = base.href, { ready = true } = {}) {
    await send('Page.navigate', { url });
    const want = ready ? `&& !!document.querySelector('#pet svg.scene[data-scene-ready="true"]') && window.__s.save() === '已保存'` : '';
    if (!(await waitFor(`!!window.__s && !!window.moyuDev && !!document.querySelector('#pet') ${want}`, 40000)))
      throw new Error('页面没就绪：' + JSON.stringify(await ev(`({ info: window.__s?.info(), save: window.__s?.save(), reason: document.querySelector('[data-stat=save]')?.dataset.reason, pet: !!document.querySelector('#pet'), avatar: !!document.querySelector('#avatar') })`).catch(e => String(e))));
    await sleep(400);
  }
  const settle = async () => { await sleep(900); return waitFor(`window.__s.save() === '已保存'`, 10000); };
  /** 清存档：先离开页面（不让旧页面再存），再清这个源的 localStorage 和 IndexedDB，最后重新打开。 */
  async function clearSave() {
    await send('Page.navigate', { url: 'about:blank' });
    await sleep(300);
    await send('Storage.clearDataForOrigin', { origin: base.origin, storageTypes: 'local_storage,indexeddb' });
    await load();
  }
  async function clickBtn(text, settleMs = 300) {
    const p = await S(`center(window.__s.btn(${JSON.stringify(text)}))`);
    if (!p) throw new Error(`找不到按钮：${text}`);
    await clickAt(p, settleMs);
  }
  const clickSel = async (sel, settleMs = 300) => {
    const p = await ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; e.scrollIntoView({ block: 'nearest' }); return window.__s.center(e); })()`);
    if (!p) throw new Error(`找不到：${sel}`);
    await clickAt(p, settleMs);
  };
  async function closePanels() {
    for (let i = 0; i < 3; i++) {
      const x = await S(`center(document.querySelector('#pet .panel-head .x, #pet .popup-head .x'))`);
      if (!x) return;
      await clickAt(x);
    }
  }
  async function openPanel(name) {
    await closePanels();
    if (['地图', '皮肤', '设置'].includes(name)) { await clickBtn('更多'); await clickBtn(name); } else await clickBtn(name);
  }
  const modeText = () => ev(`document.querySelector('#pet .mode span')?.innerText ?? null`);
  async function setMode(label) {
    if ((await modeText()) === label) return;
    await closePanels();
    await clickBtn(await modeText());
    await clickBtn(label);
  }
  /** 地图面板里点第 i 张（0 起），不等图；返回时面板还开着。 */
  async function pickMap(i) {
    if (!(await ev(`!!document.querySelector('#pet .map-row')`))) await openPanel('地图');
    await clickSel(`#pet .map-row:nth-child(${i + 1})`, 0);
  }
  async function setMap(i, { wait = true } = {}) {
    await pickMap(i);
    if (wait) await waitFor(`window.__s.info().map === '${MAP_IDS[i]}' && window.__s.info().ready === 'true'`, 15000);
    await closePanels();
    await sleep(300);
  }
  const clickScene = async (p, settleMs = 400) => clickAt(await S(`scene(${p.x}, ${p.y})`), settleMs);
  const self = () => S('self()');
  /** 改 IndexedDB 里的原始档再刷新；Seed 按字符串处理（64 位整数，JSON 会丢精度）。prefs 给了就一起写进 localStorage。 */
  async function patch(fn, { prefs } = {}) {
    await settle();
    const rec = await S(`idb('get')`);
    const p = JSON.parse(rec.json.replace(/"Seed":(\d+)/, '"Seed":"$1"'));
    fn?.(p);
    const json = JSON.stringify(p).replace(/"Seed":"(\d+)"/, '"Seed":$1');
    // 先让本页不再存（开发入口 writeSave 的冻结），再写夹具、刷新：旧页面迟到的保存盖不掉
    await ev(`window.moyuDev.writeSave({ ${prefs !== undefined ? `prefs: ${JSON.stringify(prefs)}, ` : ''}reload: false })`);
    await S(`idb('put', ${JSON.stringify({ revision: rec.revision + 1000, json })})`);
    await load();
    return p;
  }
  /** B14 起旧档载入会出一次旧外观清退提示条：点"知道了"收掉，免得挡后面的点击。 */
  async function closeLegacy() {
    const ok = await ev(`(() => { const b = document.querySelector('#pet [data-act=legacy-ok]'); if (!b) return null; const r = b.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
    if (ok) { await clickAt(ok, 400); await settle(); }
  }
  /** 手竿：拨时钟 + 手动推一次手竿计时，直到多一条鱼（每步 4.5 分钟）。 */
  async function catchOne() {
    await setMode('手竿');
    const n0 = (await P()).Fish.length;
    for (let i = 0; i < 20; i++) {
      await ev(`window.moyuDev.skew(${POLE_STEP})`);
      await ev('window.moyuDev.poleTick()');
      await sleep(120);
      if ((await P()).Fish.length > n0) return (await P()).Fish.at(-1);
    }
    throw new Error('手竿拨了 90 分钟还没出鱼');
  }
  const hookEl = `document.querySelector('#pet svg.scene g.hook svg.fish')`;
  /** 截小窗那一块（PNG 解码好）。 */
  async function petShot(name, rect) {
    rect = rect || await S('pet()');
    const r = await send('Page.captureScreenshot', { format: 'png', clip: { x: rect.x, y: rect.y, width: rect.w, height: rect.h, scale: 1 } });
    if (name) fs.writeFileSync(path.join(out, 'screenshots', name + '.png'), Buffer.from(r.data, 'base64'));
    return { img: decodePng(r.data), at: Date.now(), rect };
  }
  const polyOf = s => s.trim().split(/\s+/).map(p => { const [x, y] = p.split(',').map(Number); return { x, y }; });
  const sameVerts = (a, b, tol = 0.02) => a.length === b.length && a.every((p, i) => near(p.x, b[i].x, tol) && near(p.y, b[i].y, tol));
  const r1 = v => Math.round(v * 10) / 10;

  // ══════════ B13-47 首屏不拉鱼的序列（新档、全新页面，先开网络记录再导航） ══════════
  let net = await main.recordNet();
  await load();
  setBuild(await ev(`document.querySelector('meta[name=app-build]')?.content`));
  if (want('47')) {
    await sleep(800);
    const reqs = net.list.map(r => r.url.replace(/^https?:\/\/[^/]+/, ''));
    const art = reqs.filter(u => u.includes('/img/art/'));
    const fishReq = art.filter(u => u.includes('/img/art/fish/'));
    const scenes = art.filter(u => u.includes('/img/art/scene/'));
    // B14 起角色画在 canvas 上（rig.js），"画出来了"看 g.bear 的 data-ready（rig 解析好状态、图解码完才写 true）
    const bear = await waitFor(`document.querySelector('#pet svg.scene g.bear[data-hit=character]')?.dataset.ready === 'true'`, 15000);
    check('B13-47 新档首屏：请求里有当前地图的场景图（池塘）、角色已画出，没有任何鱼的图或序列帧，也没拉别的地图',
      scenes.length >= 1 && scenes.every(u => u.includes('pond.webp')) && fishReq.length === 0 && bear, { art, bear });
  }
  await net.stop();

  // ══════════ B13-20 三图显示对应题材 ══════════
  if (want('20')) {
    const rows = [];
    for (let i = 0; i < 3; i++) {
      const id = MAP_IDS[i];
      if (i > 0) await setMap(i);
      const s = await info();
      const dec = (await ev('window.moyuArt.info()')).find(a => a.src === s.src);
      const want = MAPS[id].rect;
      const [x, y, w, h] = (s.rect || '').split(',').map(Number);
      // 图元素真的画在这个矩形上（屏上的框换回场景坐标）
      const box = await ev(`(() => { const r = document.querySelector('#pet svg.scene image.scene-art').getBoundingClientRect(); const a = window.__s.toScene(r.left, r.top), b = window.__s.toScene(r.right, r.bottom); return { x: a.x, y: a.y, w: b.x - a.x, h: b.y - a.y }; })()`);
      const decoded = await ev(`(() => { const i = new Image(); i.src = ${JSON.stringify(s.src)}; return i.decode().then(() => [i.naturalWidth, i.naturalHeight]); })()`);
      const shoreOk = sameVerts(polyOf(s.shore), MAPS[id].shore), shallowOk = sameVerts(polyOf(s.shallow), MAPS[id].shallow);
      rows.push({ id, src: s.src, href: s.href, ready: s.ready, natural: dec && [dec.naturalWidth, dec.naturalHeight], decoded, rect: [x, y, w, h], box: Object.values(box).map(r1), shoreOk, shallowOk });
    }
    const ok = rows.every(r => r.src.includes(THEME_SRC[r.id]) && r.href === r.src && r.ready === 'true' && JSON.stringify(r.natural) === JSON.stringify(ART_SIZE[r.id])
      && JSON.stringify(r.decoded) === JSON.stringify(ART_SIZE[r.id]) && near(r.rect[0], MAPS[r.id].rect.x, 0.01) && r.rect[1] === 0 && near(r.rect[2], MAPS[r.id].rect.w, 0.01) && r.rect[3] === 900
      && near(r.box[0], r.rect[0], 0.6) && near(r.box[2], r.rect[2], 0.6) && near(r.box[3], 900, 0.6));
    const m1 = rows[0];
    check('B13-20 依次切到 map1/2/3：图地址含 pond/lake/sea，已解码，原始尺寸 1671×941、1672×941、1672×941；摆放矩形按 B13-01（map1 x 0.90 y 0 宽 1598.19 高 900），屏上图框和它一致',
      ok && m1.rect.join() === '0.9,0,1598.19,900', rows);
    check('B13-20 页面上三图的岸区、浅水多边形顶点和 map-layouts.json 按 02 §2.2 换算的值一致（差 0.02 以内）', rows.every(r => r.shoreOk && r.shallowOk), rows.map(r => ({ id: r.id, shore: r.shoreOk, shallow: r.shallowOk })));
    await setMap(0);
  }

  // ══════════ B13-21 取消切图 ══════════
  if (want('21')) {
    const before = { info: await info(), foot: await self() };
    await openPanel('地图');
    await sleep(300);
    await closePanels();
    await sleep(500);
    const after = { info: await info(), foot: await self() };
    check('B13-21 在 map1 打开地图面板不选、关掉：仍是池塘图，地图、位置、区域都没变',
      after.info.map === 'map1' && after.info.src.includes('pond') && JSON.stringify(before) === JSON.stringify(after), { before: { map: before.info.map, foot: before.foot }, after: { map: after.info.map, src: after.info.src, foot: after.foot } });
  }

  // ══════════ B13-22 切图时图加载失败 ══════════
  if (want('22')) {
    await load();
    const before = { info: await info(), foot: await self(), prof: (await P()).Revision };
    const ref = await petShot('22-before');
    const ic = await main.intercept([{ url: '*scene/lake.webp*', status: 404 }]);
    await pickMap(1);
    await sleep(2000);
    await closePanels();
    await sleep(400);
    const after = { info: await info(), foot: await self() };
    const shot = await petShot('22-lake-404');
    // 画面：小窗里场景图那块和切图前逐点比（避开动的浮漂：只看颜色差很大的点占比）
    let changed = 0, n = 0;
    for (let y = 0; y < ref.img.height; y += 3) for (let x = 0; x < ref.img.width; x += 3) { n++; if (colorDiff(pixel(ref.img, x, y), pixel(shot.img, x, y)) > 40) changed++; }
    const hits = ic.hits.filter(h => h.rule).map(h => h.url.replace(/^.*\/img/, 'img'));
    await ic.stop();
    const regionsSame = after.info.shore === before.info.shore && after.info.shallow === before.info.shallow;
    check('B13-22 湖泊图 404 时切 map2：地图仍是 map1、画面仍是完整的池塘图（截图和切图前不同的点不到 2%），区域仍是 map1 的，位置不变',
      hits.length >= 1 && after.info.map === 'map1' && after.info.shown === 'map1' && after.info.src.includes('pond') && after.info.ready === 'true' && regionsSame
      && JSON.stringify(after.foot) === JSON.stringify(before.foot) && changed / n < 0.02,
      { hits, map: after.info.map, shown: after.info.shown, src: after.info.src, regionsSame, foot: [before.foot, after.foot], changedRatio: +(changed / n).toFixed(4) });
  }

  // ══════════ B13-24 图和区域是同一个版本（新图慢 2 秒） ══════════
  if (want('24')) {
    await load();
    // 区分两张图区域的两个点：A 只在 map2 岸区里（map2 的样例脚点），B 只在 map1 岸区里（map1 的样例脚点）
    const A = MAPS.map2.feet.find(f => !inShore('map1', f)), B = MAPS.map1.feet.find(f => !inShore('map2', f) && inShore('map1', f));
    await clickScene({ x: 790, y: 432 });
    await settle();
    const start = await self();
    const ic = await main.intercept([{ url: '*scene/lake.webp*', delay: 2000 }]);
    await pickMap(1);
    const t0 = Date.now();
    await closePanels();
    await sleep(Math.max(0, 500 - (Date.now() - t0)));
    const early = { at: Date.now() - t0, info: await info() };
    await clickScene(A, 200);
    const afterA = { foot: await self(), info: await info() };
    await clickScene(B, 200);
    const afterB = { foot: await self(), info: await info(), at: Date.now() - t0 };
    const ready = await waitFor(`window.__s.info().map === 'map2' && window.__s.info().ready === 'true'`, 6000);
    const tReady = Date.now() - t0;
    await ic.stop();
    await sleep(400);
    const onMap2 = await self();
    await clickScene(A, 400);
    const late = { foot: await self(), info: await info() };
    await clickScene(B, 400);
    const late2 = await self();
    const eq = (p, q) => p && q && near(p.x, q.x, 1) && near(p.y, q.y, 1);
    check('B13-24 新图拖慢 2 秒、切图后 0.5 秒点：新图上屏之前按旧图（map1）的区域判（点 map2 才有的脚点不动，点 map1 才有的脚点站过去）；上屏后按 map2 判（map2 的脚点站过去、map1 才有的点不动）',
      early.info.map === 'map1' && early.info.src.includes('pond') && afterB.info.map === 'map1' && eq(afterA.foot, start) && eq(afterB.foot, B)
      && ready && tReady >= 1800 && eq(late.foot, A) && late.info.map === 'map2' && eq(late2, A),
      { A, B, start, early: { at: early.at, map: early.info.map, ready: early.info.ready }, afterA: afterA.foot, afterB: afterB.foot, clickedBeforeReadyAt: afterB.at, tReady, onMap2, late: late.foot, late2 });
  }

  // ══════════ B13-26 无效选位留原位；B13-27 拖窗不选位；B13-28 透明处算留白 ══════════
  if (want('26', '27', '28')) {
    await load();
    await setMap(0);
    await clickScene({ x: 790, y: 432 });
    await settle();
  }
  if (want('26')) {
    const p0 = await P(), foot0 = await self();
    const shore = MAPS.map1.shore;
    const probes = [];
    for (const i of [0, 3, 6]) probes.push({ kind: `岸线外 1（第 ${i} 条边）`, p: edgeProbe(shore, i, 1).outside, inside: edgeProbe(shore, i, 1).inside });
    const cav = concavePoint(shore);
    probes.push({ kind: '凹角', p: { x: cav.x, y: cav.y } });
    probes.push({ kind: '浅水', p: shallowPoint('map1') });
    probes.push({ kind: '天空', p: { x: 800, y: 100 } });
    const rows = [];
    for (const pr of probes) {
      const hit = await S(`sceneHit(${pr.p.x}, ${pr.p.y})`);
      const c0 = await P();
      await clickScene(pr.p, 350);
      await sleep(250);
      const f = await self(), c1 = await P();
      rows.push({ kind: pr.kind, p: { x: r1(pr.p.x), y: r1(pr.p.y) }, inShore: inShore('map1', pr.p), hit, moved: !(near(f.x, foot0.x, 0.01) && near(f.y, foot0.y, 0.01)),
        bubble: await ev(`!!document.querySelector('.noroom')`), dInputs: c1.LifetimeInputs - c0.LifetimeInputs, groupsSame: JSON.stringify(c1.Groups) === JSON.stringify(c0.Groups) });
    }
    const inWin = rows.filter(r => r.kind !== '天空'), sky = rows.find(r => r.kind === '天空');
    check('B13-26 map1 岸上：点岸线外 1 的点（3 条边）、凹角里的点、浅水（都落在小窗的原画上），脚点都不变、不冒"放不下"，捕鱼计数（总输入、各组）不变',
      inWin.every(r => !r.inShore && !r.moved && r.hit !== 'character' && !r.bubble && r.dInputs === 0 && r.groupsSame), { foot0, rows: inWin });
    // 天空是原画的透明处，点下去穿透到桌面（B13-28 的留白）。B1-01 已定：穿透到桌面的单击算一次工作输入，所以这一下总输入 +1；
    // 用例表第 2 版原来写"不增加捕鱼计数"，和 B1-01 冲突，归类为用例错，已改表：穿透到桌面的这一下按 B1-01 正好算一次输入
    check('B13-26 点天空（透明处，穿透到桌面）：脚点不变、不冒"放不下"；这一下落到桌面，按 B1-01 正好算一次工作输入（总输入 +1）',
      sky && sky.hit === 'desktop' && !sky.moved && !sky.bubble && sky.dInputs === 1, sky);
    // 正控：同样 3 条边往里 1 的点能站过去（说明上面不动是因为在岸区外，不是点不到）
    const inRows = [];
    for (const pr of probes.slice(0, 3)) { await clickScene(pr.inside, 350); const f = await self(); inRows.push({ p: { x: r1(pr.inside.x), y: r1(pr.inside.y) }, foot: f, ok: near(f.x, pr.inside.x, 0.6) && near(f.y, pr.inside.y, 0.6) }); }
    check('B13-26 正控：同样 3 条边沿法线往里 1 的点都能站过去（落点等于点击处，差 0.6 以内）', inRows.every(r => r.ok), inRows);
  }
  if (want('27')) {
    await clickScene({ x: 790, y: 432 });
    await settle();
    const p0 = await P(), foot0 = await self(), r0 = await S('pet()');
    const water = ALPHA_PTS.map1.solid[1];
    const hit = await S(`sceneHit(${water.x}, ${water.y})`);
    // 小窗默认贴在桌面右下，往右拖会被夹住，所以往左拖
    await dragBy(await S(`scene(${water.x}, ${water.y})`), -100, 0);
    const r1_ = await S('pet()'), foot1 = await self(), p1 = await P();
    check('B13-27 map1 按住水面（深水处）往左拖 100 再松开：窗口左移 100、大小不变，脚点不变，计数不变',
      hit === 'water' && near(r1_.x - r0.x, -100, 1) && near(r1_.y, r0.y, 1) && near(r1_.w, r0.w, 0.5) && JSON.stringify(foot1) === JSON.stringify(foot0) && p1.LifetimeInputs === p0.LifetimeInputs && JSON.stringify(p1.Groups) === JSON.stringify(p0.Groups),
      { hit, moved: [r1_.x - r0.x, r1_.y - r0.y], foot: [foot0, foot1], inputs: [p0.LifetimeInputs, p1.LifetimeInputs] });
  }
  if (want('28')) {
    const rows = [];
    for (let i = 0; i < 3; i++) {
      const id = MAP_IDS[i];
      await setMap(i);
      // 先站到一个不挡采样点的样例脚点
      await clickScene(MAPS[id].feet[3]);
      await settle();
      for (const c of ALPHA_PTS[id].clear) {
        let q = c, note = null;
        let hit = await S(`sceneHit(${q.x}, ${q.y})`);
        if (hit !== 'desktop') {
          // 被界面挡住（底栏）：往上找同一列里 alpha 为 0、点下去落到桌面的点
          note = `原点 (${c.x}, ${c.y}) 落在 ${hit} 上，换点`;
          for (let y = c.y - 20; y > 300; y -= 10) { const a = await ev(`window.moyuArt.alphaAt(${c.x}, ${y})`); const h = await S(`sceneHit(${c.x}, ${y})`); if (a === 0 && h === 'desktop') { q = { x: c.x, y }; hit = h; break; } }
        }
        const alpha = await ev(`window.moyuArt.alphaAt(${q.x}, ${q.y})`);
        const foot0 = await self(), r0 = await S('pet()');
        await clickScene(q, 350);
        const foot1 = await self();
        await dragBy(await S(`scene(${q.x}, ${q.y})`), -60, 0);
        const r1_ = await S('pet()');
        rows.push({ id, kind: '透明', p: q, note, alpha, hit, selected: JSON.stringify(foot1) !== JSON.stringify(foot0), dragged: !near(r1_.x, r0.x, 0.5) });
      }
      for (const c of ALPHA_PTS[id].solid) {
        const alpha = await ev(`window.moyuArt.alphaAt(${c.x}, ${c.y})`);
        const hit = await S(`sceneHit(${c.x}, ${c.y})`);
        const r0 = await S('pet()');
        await clickScene(c, 350);
        const foot1 = await self();
        const selected = near(foot1.x, c.x, 0.6) && near(foot1.y, c.y, 0.6);
        // 不透明处按住拖，和以前一样：水面（不透明处的命中区）拖窗；岸区按住移动不拖窗、也不选位（B0-11）。
        // 角色站在这里时按到的是角色，所以先从这个点挪开再拖
        if (selected) { await clickScene(MAPS[id].feet[3]); await settle(); }
        const r0b = await S('pet()'), foot2 = await self();
        const hit2 = await S(`sceneHit(${c.x}, ${c.y})`);
        await dragBy(await S(`scene(${c.x}, ${c.y})`), -60, 0);
        const r1_ = await S('pet()'), foot3 = await self();
        rows.push({ id, kind: '不透明·' + c.kind, p: c, alpha, hit, hit2, inShore: inShore(id, c), selected, dragged: near(r1_.x - r0b.x, -60, 1), stillAfterDrag: JSON.stringify(foot3) === JSON.stringify(foot2), windowStill: near(r1_.x, r0b.x, 0.5) });
      }
    }
    const ok = rows.every(r => r.kind === '透明'
      ? r.alpha === 0 && r.hit === 'desktop' && !r.selected && !r.dragged
      : r.alpha >= 250 && r.hit2 === (r.inShore ? 'shore' : 'water') && r.stillAfterDrag && (r.inShore ? r.selected && r.windowStill : !r.selected && r.dragged));
    check('B13-28 三图各 2 个透明点（alpha 0）：不选位、不拖窗（点下去落到桌面）；各 2 个不透明点（alpha ≥ 250）照常：岸区内单击选位、按住移动不拖窗（B0-11），深水单击不选位、按住拖窗',
      ok, rows.map(r => ({ ...r, p: { x: r1(r.p.x), y: r1(r.p.y) } })));
    await setMap(0);
  }

  // ══════════ B13-29 画布缩放 ══════════
  if (want('29')) {
    const rows = [];
    const A = MAPS.map1.feet[1], B = MAPS.map1.feet[3];
    for (const [w, h] of [[1600, 900], [1920, 1080], [2560, 1440]]) {
      await main.size(w, h);
      await sleep(400);
      const r = await ev(`(() => { const s = document.querySelector('#pet svg.scene').getBoundingClientRect(), i = document.querySelector('#pet svg.scene image.scene-art').getBoundingClientRect(), p = document.querySelector('#pet').getBoundingClientRect();
        return { pet: [p.width, p.height], ratio: [(i.left - s.left) / s.width, (i.top - s.top) / s.height, i.width / s.width, i.height / s.height] }; })()`);
      await clickScene(A);
      await clickScene(B);
      rows.push({ size: `${w}×${h}`, pet: r.pet.map(r1), ratio: r.ratio.map(v => +v.toFixed(5)), foot: await self() });
    }
    await main.size(1600, 900);
    await settle();
    const r0 = rows[0];
    check('B13-29 小窗 400×225、480×270、640×360：场景图矩形占画布的比例相同，点同一个场景坐标选位，三档落点相同（差 1 以内）',
      rows.map(r => r.pet.join('×')).join() === '400×225,480×270,640×360' && rows.every(r => r.ratio.every((v, i) => near(v, r0.ratio[i], 0.002)) && near(r.foot.x, B.x, 1) && near(r.foot.y, B.y, 1)),
      rows);
  }

  // ══════════ B13-30 切图不闪底色 ══════════
  // 两轮，各从刚打开的页面（湖泊图还没解码）切一次 map1 → map2：一轮录屏（CDP 屏幕广播，页面每画一帧推一帧），
  // 一轮定时截图（约每 50 毫秒一张，截图本身要 100 毫秒上下，做不到更密）。两种录法不混在一起，免得截图打断录屏。
  async function switchFrames(how) {
    await load();
    await setMap(0);
    await clickScene(MAPS.map1.feet[2]);
    await settle();
    await openPanel('地图');
    await sleep(300);
    const pet = await S('pet()');
    // 采样点：两张图都不透明的地方（在本页另解码一份湖泊图算它的 alpha），并且点下去是场景（不是面板、角色、底栏）
    const grid = await ev(`(async () => {
      const img = new Image(); img.src = 'img/art/scene/lake.webp'; await img.decode();
      const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight; const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(img, 0, 0);
      const a = g.getImageData(0, 0, c.width, c.height).data, s = 900 / c.height, x0 = (1600 - c.width * s) / 2;
      const lakeA = (x, y) => { const px = Math.floor((x - x0) / s), py = Math.floor(y / s); return px < 0 || py < 0 || px >= c.width || py >= c.height ? 0 : a[(py * c.width + px) * 4 + 3]; };
      const out = [];
      for (let y = 380; y <= 780; y += 20) for (let x = 40; x <= 1560; x += 30) {
        if (window.moyuArt.alphaAt(x, y) < 250 || lakeA(x, y) < 250) continue;
        const h = window.__s.sceneHit(x, y); if (h !== 'water' && h !== 'shore') continue;
        const p = window.__s.scene(x, y); out.push({ x, y, sx: p.x, sy: p.y });
      }
      return out; })()`);
    const at = (img, g) => pixel(img, g.sx - pet.x, g.sy - pet.y);
    const refA = (await petShot(`30-${how}-ref-pond`, pet)).img;
    // 透明时看到的是什么：把场景图藏起来截一张
    await ev(`document.querySelector('#pet svg.scene image.scene-art').style.visibility = 'hidden'; true`);
    await sleep(150);
    const blank = (await petShot(`30-${how}-ref-blank`, pet)).img;
    await ev(`document.querySelector('#pet svg.scene image.scene-art').style.visibility = ''; true`);
    await sleep(150);
    const got = [];
    let t0, off = null;
    if (how === 'cast') {
      const vp = await ev('({ w: innerWidth, h: innerHeight })');
      off = main.on('Page.screencastFrame', p => {
        got.push({ at: Date.now(), data: p.data, meta: p.metadata });
        main.send('Page.screencastFrameAck', { sessionId: p.sessionId }).catch(() => { });
      });
      await main.send('Page.startScreencast', { format: 'png', maxWidth: vp.w, maxHeight: vp.h, everyNthFrame: 1 });
      await sleep(300);
      t0 = Date.now();
      await clickSel('#pet .map-row:nth-child(2)', 0);
      await sleep(1000);
      await main.send('Page.stopScreencast');
      off();
    } else {
      // 点之前先截一张（旧图），然后点、接着截
      const r0 = await send('Page.captureScreenshot', { format: 'png', clip: { x: pet.x, y: pet.y, width: pet.w, height: pet.h, scale: 1 } });
      t0 = Date.now();
      got.push({ at: t0 - 1, data: r0.data });
      await clickSel('#pet .map-row:nth-child(2)', 0);
      while (Date.now() - t0 < 1000) {
        const r = await send('Page.captureScreenshot', { format: 'png', clip: { x: pet.x, y: pet.y, width: pet.w, height: pet.h, scale: 1 } });
        got.push({ at: Date.now(), data: r.data });
        const wait = 50 - (Date.now() - got.at(-1).at);
        if (wait > 0) await sleep(wait);
      }
    }
    await waitFor(`window.__s.info().map === 'map2' && window.__s.info().ready === 'true'`, 5000);
    await sleep(400);
    const refB = (await petShot(`30-${how}-ref-lake`, pet)).img;
    // 只用池塘、湖泊和"透明时"三者两两明显不同的采样点
    const pts = grid.filter(g => colorDiff(at(refA, g), at(blank, g)) > 30 && colorDiff(at(refB, g), at(blank, g)) > 30 && colorDiff(at(refA, g), at(refB, g)) > 30);
    const frames = got.filter(f => f.at - t0 >= -50 && f.at - t0 <= 1000);
    const rows = frames.map((f, i) => {
      const img = decodePng(f.data);
      const map = f.meta ? (g => pixel(img, g.sx * img.width / f.meta.deviceWidth, (g.sy + (f.meta.offsetTop || 0)) * img.height / f.meta.deviceHeight)) : (g => at(img, g));
      let a = 0, b = 0, bl = 0;
      const colors = new Set();
      for (const g of pts) {
        const c = map(g) || [0, 0, 0, 0];
        colors.add(c.slice(0, 3).map(v => v >> 3).join());
        const dA = colorDiff(c, at(refA, g)), dB = colorDiff(c, at(refB, g)), dBl = colorDiff(c, at(blank, g));
        if (dA <= 24) a++; else if (dB <= 24) b++; else if (dBl <= 24) bl++;
      }
      const row = { i, t: f.at - t0, size: [img.width, img.height], pond: a, lake: b, blank: bl, other: pts.length - a - b - bl, colors: colors.size };
      // 一帧不行：有整块透明（对上"透明时"的超过 2%）、或者既不是整张旧图也不是整张新图（两张图都对不上九成）、或者颜色单一
      row.bad = row.blank > pts.length * 0.02 || Math.max(a, b) < pts.length * 0.9 || row.colors < 20;
      if (row.bad) fs.writeFileSync(path.join(out, 'screenshots', `30-${how}-bad-${String(i).padStart(2, '0')}.png`), Buffer.from(f.data, 'base64'));
      return row;
    });
    fs.writeFileSync(path.join(out, `30-${how}-frames.json`), JSON.stringify(rows, null, 1));
    await closePanels();
    const gaps = frames.map((f, i) => (i ? f.at - frames[i - 1].at : f.at - t0));
    return { how, samples: pts.length, frames: rows.length, maxGapMs: Math.max(...gaps), bad: rows.filter(r => r.bad), pondFrames: rows.filter(r => r.pond >= pts.length * 0.9).length,
      lakeFrames: rows.filter(r => r.lake >= pts.length * 0.9).length, switchedAt: rows.find(r => r.lake >= pts.length * 0.9)?.t };
  }
  if (want('30')) {
    const runs = [await switchFrames('cast'), await switchFrames('shot')];
    check('B13-30 map1 切 map2（录屏逐帧一轮、约每 50 毫秒截图一轮）：1 秒内每一帧的场景区域都是整张旧图或整张新图（采样点九成以上对得上其中一张、对上"透明时"的不到 2%、颜色不单一），中途换过图',
      runs.every(r => r.samples >= 50 && r.frames >= 8 && r.bad.length === 0 && r.pondFrames >= 1 && r.lakeFrames >= 1),
      runs.map(r => ({ ...r, bad: r.bad.slice(0, 6) })));
  }

  // ══════════ B13-31 刷新后恢复 ══════════
  if (want('31')) {
    await setMap(2);
    const want = MAPS.map3.feet[3];
    await clickScene(want);
    await settle();
    const before = await self();
    await load();
    const s = await info(), after = await self(), save = await S('save()');
    check('B13-31 map3 选过位（1010, 480）后刷新：仍是近海图（sea）、同一个脚点，"已保存"',
      near(before.x, want.x, 0.6) && s.map === 'map3' && s.src.includes('sea') && s.ready === 'true' && JSON.stringify(after) === JSON.stringify(before) && save === '已保存',
      { before, after, map: s.map, src: s.src, save });
  }

  // ══════════ B13-32 旧存档（B12 版本：旧坐标、有鱼有币有皮肤） ══════════
  if (want('32')) {
    await load();
    await setMap(0);
    await ev('window.moyuDev.injectFish(4)');
    await ev('window.moyuDev.addCoins(777)');
    await settle();
    await clickScene(MAPS.map1.feet[2]);
    await settle();
    const prefs0 = await S('prefs()');
    if (!prefs0 || prefs0 === 'bad') throw new Error('选过位后小窗设置还没存：' + JSON.stringify(prefs0));
    // B12 的档：落点是旧默认岸上 (330, 565)（三张新图里都不在岸区内）；1 条鱼在缸里、背景设成这个缸；有一件抽来的皮肤并装备；各图有进度
    // B14 起按 Q34：夹具写成真正的 B12 版本（Schema 2、四类旧装备、没有角色字段），旧外观载入时清退成基础三件（B14-90 测清退本身），其余逐项不变
    const fixturePrefs = { ...prefs0, MapId: 'map1', Mode: 'Lure', HasSpot: true, SpotX: 330, SpotY: 565 };
    const fixture = await patch(p => {
      p.Schema = 2; delete p.Role; delete p.RoleChosen;
      p.Fish[0].Place = 'Tank'; p.Fish[0].TankId = 'tank1';
      p.BackgroundTankId = 'tank1';
      p.OwnedSkins = ['BASE_CHAR', 'BASE_ROD', 'BASE_GLOVE', 'BASE_SCENE', 'WEB_CHAR_02', 'WEB_ROD_01'];
      p.Equipped = { Character: 'WEB_CHAR_02', Rod: 'BASE_ROD', Glove: 'BASE_GLOVE', Scene: 'BASE_SCENE' };
      p.Groups = { 'lure|map1': { Count: 321, Cycle: 2, ElapsedMs: 0 }, 'pole|map2': { Count: 0, Cycle: 1, ElapsedMs: 600000 }, 'lure|map3': { Count: 77, Cycle: 0, ElapsedMs: 0 } };
      p.ModeInputs = { lure: 398, pole: 0 };
      p.LifetimeInputs = 398;
    }, { prefs: fixturePrefs });
    const p = await P();
    const foot = await self(), s = await info();
    const keys = ['Coins', 'Fish', 'Records', 'Tanks', 'BackgroundTankId', 'Groups', 'ModeInputs', 'LifetimeInputs', 'NewFishIds', 'Ledger', 'DrawSeq', 'DuplicateStreak'];
    const diff = keys.filter(k => JSON.stringify(p[k]) !== JSON.stringify(fixture[k]));
    const cleared = p.OwnedSkins.length === 0 && JSON.stringify(p.Equipped) === JSON.stringify({ Hat: 'BASE_HAT', Cloth: 'BASE_CLOTH', Rod: 'BASE_ROD' });
    check('B13-32 写入 B12 版本存档夹具（落点 (330, 565)、4 条鱼其中 1 条在缸里设为背景、金币 777、抽来的人物装备中、三组进度）后载入：角色被安排到 map1 岸区内；金币、鱼篓、收藏、图鉴、各图进度逐项和夹具相等；旧外观清退成基础三件（B14 按 Q34 改，原"皮肤逐项相等"）',
      s.map === 'map1' && inShore('map1', foot) && !(near(foot.x, 330, 1) && near(foot.y, 565, 1)) && diff.length === 0 && cleared && p.Coins >= 777,
      { foot, inShore: inShore('map1', foot), diff, coins: p.Coins, skins: p.Equipped, owned: p.OwnedSkins, groups: p.Groups });
    await closeLegacy();
  }

  // ══════════ B13-33 场景外观不再叠装饰 ══════════
  // B14 起按 Q34：场景主题这一类清退了，装不上 WEB_SCENE_01 了；改成用 B12 版本的档装着 WEB_SCENE_01 打开：清退后场景上仍只有原画、命中区和角色，
  // 皮肤页没有场景分类（"仍显示装备中"那一半作废，见本表"作废的用例号"）
  if (want('33')) {
    await patch(p => { p.Schema = 2; delete p.Role; delete p.RoleChosen; p.OwnedSkins = ['BASE_CHAR', 'BASE_ROD', 'BASE_GLOVE', 'BASE_SCENE', 'WEB_SCENE_01']; p.Equipped = { Character: 'BASE_CHAR', Rod: 'BASE_ROD', Glove: 'BASE_GLOVE', Scene: 'WEB_SCENE_01' }; });
    const kids = await ev(`[...document.querySelectorAll('#pet svg.scene > *')].map(e => (e.getAttribute('class') || e.tagName).split(' ')[0])`);
    const deco = await ev(`document.querySelectorAll('#pet svg.scene .scene-skin').length`);
    const p = await P();
    await closeLegacy();
    await openPanel('皮肤');
    const tabs = await ev(`[...document.querySelectorAll('#pet .skin .tabpill')].map(b => b.dataset.tab)`);
    await closePanels();
    // rig-layer：B14 起角色、竿、线、浮漂和特效画在这一层 canvas 上（还是"角色"，不是装饰）
    const allowed = ['bg-tank', 'defs', 'scene-art', 'scene-solid', 'scene-shore', 'friend', 'bear', 'rig-layer', 'hook', 'name-tag', 'noroom'];
    check('B13-33 B12 版本的档装着 WEB_SCENE_01 打开：场景上没有占位装饰（scene-skin 0 个，场景里只有原画、命中区和角色）；档里不再有场景装备，皮肤页没有场景分类（B14 按 Q34 改）',
      deco === 0 && kids.every(k => allowed.includes(k)) && !('Scene' in p.Equipped) && !p.OwnedSkins.some(id => id.startsWith('WEB_')) && JSON.stringify(tabs) === '["Hat","Cloth","Rod"]', { deco, kids, equipped: p.Equipped, tabs });
  }

  // ══════════ B13-86 模式选择里没有摸鱼 ══════════
  if (want('86')) {
    await clearSave();
    await clickBtn(await modeText());
    const opts = await ev(`[...document.querySelectorAll('#pet .mode-menu .opt')].map(b => b.innerText.trim())`);
    await closePanels();
    const rows = [];
    for (const m of ['手竿', '路亚']) {
      await setMode(m);
      await sleep(300);
      const f = await self();
      rows.push({ mode: m, bear: await S('mode()'), text: await modeText(), foot: f, inShore: inShore((await info()).map, f) });
    }
    check('B13-86 清存档后打开模式选择：只有"路亚""手竿"两项；各自能切、切后站在岸区里',
      JSON.stringify(opts) === JSON.stringify(['路亚', '手竿']) && rows[0].bear === 'Pole' && rows[1].bear === 'Lure' && rows.every(r => r.inShore && r.text === r.mode), { opts, rows });
  }

  // ══════════ B13-87 旧摸鱼档进不了浅水 ══════════
  if (want('87')) {
    await ev('window.moyuDev.injectFish(1)');
    await clickScene(MAPS.map1.feet[1]);
    await settle();
    const prefs0 = await S('prefs()');
    const wade = shallowPoint('map1');
    const fixture = await patch(p => {
      p.Groups = { 'wade|map1': { Count: 137, Cycle: 0, ElapsedMs: 0 }, 'wade|map2': { Count: 55, Cycle: 1, ElapsedMs: 0 }, 'lure|map1': { Count: 42, Cycle: 0, ElapsedMs: 0 } };
      p.ModeInputs = { lure: 42, wade: 192 };
      p.LifetimeInputs = 234;
    }, { prefs: { ...prefs0, MapId: 'map1', Mode: 'Wade', HasSpot: true, SpotX: wade.x, SpotY: wade.y } });
    const foot = await self(), mode = await S('mode()'), p = await P();
    const cycle = await ev(`document.querySelector('[data-stat=cycle]')?.innerText.replace(/\\s+/g, '')`);
    const modeLabel = await modeText();
    check('B13-87 写入"当前模式摸鱼、站在浅水、摸鱼进度 137"的夹具后载入：路亚姿态、站在岸区里；档里摸鱼进度仍是 137（另一图 55）；底栏是路亚的本轮进度（42/500）',
      mode === 'Lure' && modeLabel === '路亚' && inShore('map1', foot) && !inShallow('map1', foot) && p.Groups['wade|map1']?.Count === 137 && p.Groups['wade|map2']?.Count === 55
      && p.Groups['lure|map1']?.Count === 42 && /42\/500/.test(cycle || ''),
      { fixtureSpot: wade, foot, mode, modeLabel, cycle, groups: p.Groups, fixtureGroups: fixture.Groups });
  }

  // ══════════ B13-95 网页模拟 5/5，第 6 人被拒 ══════════
  if (want('95')) {
    await load();
    await openPanel('房间');
    await clickBtn('创建模拟房间');
    const counts = [];
    for (let i = 0; i < 5; i++) {
      await ev(`window.__seen = []; true`);
      const add = await ev(`(() => { const b = document.querySelector('#pet [data-demo=add]'); return b ? { off: b.disabled } : null; })()`);
      if (add && !add.off) await clickSel('#pet [data-demo=add]');
      const r = await ev('window.__t.room()');
      counts.push({ count: r?.count, text: await ev(`document.querySelector('#pet [data-stat=room-count]')?.innerText.trim()`), addOff: add?.off ?? null, seen: await ev('window.__seen') });
    }
    const members = (await ev('window.__t.room()')).members.length;
    const bears = await ev(`document.querySelectorAll('#pet svg.scene g.bear').length`);
    const last = counts.at(-1);
    check('B13-95 模拟房间连加 5 次：加到 4 名模拟成员后显示 5/5（"房间人数 5/5（含房主）"），第 5 次添加提示"房间已满（5/5）。"或入口不可用；成员数、场景里的角色都是 5',
      counts[3].count === '5' && counts[3].text === ROOM_T.count(5) && last.count === '5' && (last.addOff === true || last.seen.includes(ROOM_T.full)) && members === 5 && bears === 5 && CAPACITY === 5,
      { counts, members, bears });
  }

  // ══════════ B13-25 五人站位；B13-88 房间里也选不到摸鱼 ══════════
  if (want('25', '88', '101')) {
    const groups = { 全路亚: ['Lure', 'Lure', 'Lure', 'Lure', 'Lure'], 全手竿: ['Pole', 'Pole', 'Pole', 'Pole', 'Pole'], 混合: ['Lure', 'Lure', 'Lure', 'Pole', 'Pole'] };
    const rows = [], tagRows = [];
    let firstBad = null;
    await closePanels();
    const n = await ev('window.moyuDev.roomFill(5)');
    for (let i = 0; i < 3; i++) {
      const id = MAP_IDS[i];
      await setMap(i);
      for (const [g, modes] of Object.entries(groups)) {
        await setMode(modes[0] === 'Lure' ? '路亚' : '手竿');
        for (let k = 1; k <= 4; k++) await ev(`window.moyuDev.roomMode('sim${k}', '${modes[k]}')`);
        await sleep(500);
        const bs = await S('bears()');
        const feet = bs.map(b => b.data.foot);
        const per = bs.map(b => ({
          who: b.member, mode: b.mode,
          footIn: inShore(id, b.data.foot), footMeasured: dist(b.foot, b.data.foot) <= 0.5,
          gripButt: b.grip && b.butt ? +dist(b.grip, b.butt).toFixed(2) : null, rodLen: b.rodLen,
          floatIn: !!b.float && inShallow(id, b.float), rippleIn: !!b.ripple && inShallow(id, b.ripple),
          floatData: b.float && b.data.float ? +dist(b.float, b.data.float).toFixed(2) : null, gripData: b.grip && b.data.grip ? +dist(b.grip, b.data.grip).toFixed(2) : null,
          lineD: b.lineD, lineLen: b.lineLen,
        }));
        const overlap = [];
        for (let a = 0; a < feet.length; a++) for (let c = a + 1; c < feet.length; c++) if (boxesOverlap(feet[a], feet[c])) overlap.push([bs[a].member, bs[c].member]);
        const count = await ev(`document.querySelector('#pet [data-stat=room-count]')?.innerText.trim() ?? (window.__t.room()?.count ?? null)`);
        const modesOk = JSON.stringify(bs.map(b => b.mode).sort()) === JSON.stringify([...modes].sort());
        const ok = bs.length === 5 && modesOk && overlap.length === 0 && per.every(p => p.footIn && p.footMeasured && p.gripButt !== null && p.gripButt <= 2 && p.rodLen > 0 && p.lineLen > 0 && p.floatIn && p.rippleIn);
        rows.push({ map: id, group: g, ok, n: bs.length, modesOk, overlap, feet: feet.map(f => [r1(f.x), r1(f.y)]), per: ok ? undefined : per });
        // B13-101：名字牌（牌子的框）和右上角顶栏的按钮、和别的名字牌都不相交，也不出画面上沿
        tagRows.push({ map: id, group: g, ...(await ev(`(() => {
          const box = el => { const r = el.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom }; };
          const hit = (a, b) => a.l < b.r - 0.5 && b.l < a.r - 0.5 && a.t < b.b - 0.5 && b.t < a.b - 0.5;
          const tags = [...document.querySelectorAll('#pet svg.scene .name-tag')].map(g => ({ id: g.dataset.member, ...box(g.querySelector('rect')) }));
          const btns = [...document.querySelectorAll('#pet .topbar button')].map(b => ({ title: b.title, ...box(b) }));
          const top = document.querySelector('#pet svg.scene').getBoundingClientRect().top;
          const underBtn = tags.flatMap(t => btns.filter(b => hit(t, b)).map(b => [t.id, b.title]));
          const tagTag = []; for (let i = 0; i < tags.length; i++) for (let j = i + 1; j < tags.length; j++) if (hit(tags[i], tags[j])) tagTag.push([tags[i].id, tags[j].id]);
          return { n: tags.length, underBtn, tagTag, aboveTop: tags.filter(t => t.t < top - 0.5).map(t => t.id) }; })()`)) });
        if (!ok && !firstBad) { firstBad = { map: id, group: g, per, bs }; await main.shot(`25-${id}-${g}`); }
      }
    }
    await openPanel('房间');
    const count = await ev(`document.querySelector('#pet [data-stat=room-count]')?.innerText.trim()`);
    check('B13-25 本人 + 4 名模拟成员，三图 ×（全路亚、全手竿、3 路亚 + 2 手竿）9 组：脚点都在岸区多边形里（量的和页面写的差 0.5 以内）、占地框 180×40 两两不相交；握点到竿柄端点（竿的实际起点）不超过 2，竿和竿梢到浮漂的线画得出来；浮漂、波纹中心在浅水多边形里；面板 5/5',
      n === 5 && rows.length === 9 && rows.every(r => r.ok) && count === ROOM_T.count(5), { n, count, rows, firstBad: firstBad && { map: firstBad.map, group: firstBad.group, per: firstBad.per } });
    const tagBad = tagRows.filter(r => r.n !== 5 || r.underBtn.length || r.tagTag.length || r.aboveTop.length);
    check('B13-101 同样 9 组：5 个名字牌都不压在右上角顶栏按钮（房间、静音、收起、关闭）下面，名字牌两两不相交，也不出画面上沿',
      tagRows.length === 9 && tagBad.length === 0, { bad: tagBad, ok: tagRows.length - tagBad.length });

    // B13-88：成员模式只在路亚、手竿里变；让模拟成员换摸鱼被拒
    const tries = [];
    for (let k = 1; k <= 4; k++) tries.push({ id: `sim${k}`, wade: await ev(`window.moyuDev.roomMode('sim${k}', 'Wade')`), pole: await ev(`window.moyuDev.roomMode('sim${k}', 'Pole')`), lure: await ev(`window.moyuDev.roomMode('sim${k}', 'Lure')`) });
    await sleep(400);
    if (!(await ev('!!window.__t.room()'))) await openPanel('房间');
    const members = await ev(`[...document.querySelectorAll('#pet .panel.room .member-row')].map(r => [r.dataset.member, r.dataset.mode])`);
    const bs = await S('bears()');
    const map = (await info()).map;
    check('B13-88 房间演示：面板里各成员模式只在路亚、手竿里；让模拟成员换摸鱼被拒（不是 Ok、模式不变），换手竿、路亚可以；没有成员站在浅水（都在岸区里、没有摸鱼姿态）',
      members.length === 5 && members.every(m => ['Lure', 'Pole'].includes(m[1])) && tries.every(t => t.wade !== 'Ok' && t.pole === 'Ok' && t.lure === 'Ok')
      && bs.every(b => b.mode !== 'Wade' && inShore(map, b.data.foot)), { tries, members, feet: bs.map(b => [b.member, b.mode, b.data.foot]) });
    await closePanels();
  }

  // ══════════ B13-51 房间里好友鱼获归位 ══════════
  if (want('51')) {
    await load();
    await openPanel('房间');
    await clickBtn('创建模拟房间');
    await clickSel('#pet [data-demo=add]');
    await closePanels();
    await sleep(300);
    const p0 = await P();
    await ev(`window.moyuDev.room('catch', 'sim1')`);
    await waitFor(`!!document.querySelector('#pet svg.scene g.hook[data-member=sim1] svg.fish')`, 3000);
    await sleep(200);
    const m = await ev(`(async () => {
      window.__s.still(true);
      try {
        await window.__s.frames();
        const h = document.querySelector('#pet svg.scene g.hook[data-member=sim1]'), f = h.querySelector('svg.fish');
        const friend = document.querySelector('#pet svg.scene g.friend[data-member=sim1] g.bear'), me = document.querySelector('#pet svg.scene g.bear[data-hit=character]');
        // B14 起浮漂画在 canvas.rig 上：按 rig.js 这一帧线头实际挂的点量（钓中时是鱼钩，同一个点）
        const fl = g => { const b = window.moyuRig.probe(g)?.bob; return b ? { x: b[0], y: b[1] } : null; };
        return { self: h.dataset.self, hook: window.__s.pt(f.dataset.hook), friendFloat: fl(friend), myFloat: fl(me), species: f.dataset.species,
          selfHooks: document.querySelectorAll('#pet svg.scene g.hook[data-self=true]').length };
      } finally { window.__s.still(false); } })()`);
    const card = await ev(`window.__t.cards()`);
    await sleep(500);
    const p1 = await P();
    const same = ['Fish', 'Coins', 'Records', 'NewFishIds', 'LifetimeInputs'].every(k => JSON.stringify(p0[k]) === JSON.stringify(p1[k]));
    check('B13-51 模拟房间 2 人，让好友收获一次：鱼挂在好友那根线的浮漂上（钩位和好友浮漂的实际位置差 2 以内），离本人浮漂远，不在自己这边；自己的鱼、金币、图鉴、输入不变',
      m.self === 'false' && dist(m.hook, m.friendFloat) <= 2 && dist(m.hook, m.myFloat) > 100 && m.selfHooks === 0 && same && card.some(c => c.id === 'sim1'),
      { ...m, dHook: +dist(m.hook, m.friendFloat).toFixed(2), dMine: +dist(m.hook, m.myFloat).toFixed(1), same, cards: card.map(c => c.id) });
  }

  // ══════════ B13-40 六鱼五处同源；B13-41 鱼缸比例；B13-42 鱼缸层级；B13-46 游动循环取帧 ══════════
  if (want('40', '41', '42', '46', '100')) {
    await clearSave();
    await ev('window.moyuDev.injectFish(6)');
    // 六种各一条，都放进 1 号缸
    const fx = await patch(p => {
      p.Fish.forEach((f, i) => { const sp = SPECIES[i]; f.SpeciesId = sp; f.MapId = SPECIES_MAP[sp]; f.LengthMm = Math.round((SPECIES_LEN[sp][0] + SPECIES_LEN[sp][1]) / 2); });
      p.Records = Object.fromEntries(p.Fish.map(f => [f.SpeciesId, { Count: 1, FirstAtMs: f.CaughtAtMs, MaxLengthMm: f.LengthMm, MaxFishId: f.Id }]));
    });
    // 鱼篓
    await openPanel('鱼篓');
    const basket = await ev(`Promise.all([...document.querySelectorAll('#pet .basket .fish-cell')].map(async c => { const i = c.querySelector('img.fish-img'); await i.decode().catch(() => {}); return { fish: c.dataset.fish, species: i?.dataset.species, src: i?.getAttribute('src'), ok: !!i && i.complete && i.naturalWidth > 0 }; }))`);
    const basketDetail = [];
    for (const sp of SPECIES) {
      const id = basket.find(b => b.species === sp)?.fish;
      await clickSel(`#pet .basket .fish-cell[data-fish="${id}"] .pick`, 200);
      basketDetail.push(await ev(`(async () => { const i = document.querySelector('#pet .basket .fish-detail img.fish-img'); if (!i) return null; await i.decode().catch(() => {}); return { want: '${sp}', species: i.dataset.species, src: i.getAttribute('src'), ok: i.complete && i.naturalWidth > 0 }; })()`));
    }
    // 图鉴（记录）：逐种点开
    await openPanel('记录');
    const records = [];
    for (const sp of SPECIES) {
      await clickSel(`#pet .record-row[data-species=${sp}]`, 200);
      records.push(await ev(`(async () => { const i = document.querySelector('#pet .records .fish-detail img.fish-img, #pet .fish-detail img.fish-img'); if (!i) return null; await i.decode().catch(() => {}); return { want: '${sp}', species: i.dataset.species, src: i.getAttribute('src'), ok: i.complete && i.naturalWidth > 0 }; })()`));
    }
    // 收藏：全部收进鱼缸
    await openPanel('鱼篓');
    for (let i = 0; i < 6; i++) {
      const ids = await ev(`[...document.querySelectorAll('#pet .basket .fish-cell')].map(c => c.dataset.fish)`);
      if (!ids.length) break;
      await clickSel(`#pet .basket .fish-cell[data-fish="${ids[0]}"] .pick`, 150);
      await clickSel('#pet .basket .collect', 150);
      await waitFor(`window.__s.save() === '已保存'`, 10000);
    }
    await openPanel('收藏');
    await sleep(800);
    const tankSvg = `[...document.querySelectorAll('#pet .tank .tank-fish svg.fish')]`;
    const tank = await ev(`Promise.all(${tankSvg}.map(async f => { const href = f.querySelector('image').getAttribute('href'); const i = new Image(); i.src = href; const ok = await i.decode().then(() => true, () => false);
      return { species: f.dataset.species, href, src: f.dataset.src, anim: f.dataset.anim, ok, len: +f.closest('.tank-fish').dataset.len, scale: +f.closest('.tank-fish').dataset.mmScale }; }))`);
    const placeholders = await ev(`({ g: document.querySelectorAll('g.fish').length, oldSvg: document.querySelectorAll('svg[viewBox="-60 -40 120 80"]').length,
      fishNoImg: [...document.querySelectorAll('svg.fish')].filter(f => f.children.length !== 1 || f.firstElementChild.tagName !== 'image').length })`);
    const own = (r, sp) => r && r.species === sp && String(r.src ?? r.href).includes(`/${sp}/`) && r.ok;
    const basketOk = SPECIES.every(sp => basket.some(b => own(b, sp))) && basketDetail.every(d => own(d, d?.want));
    const recordsOk = records.every(r => own(r, r?.want));
    const tankOk = SPECIES.every(sp => tank.some(t => own({ ...t, src: t.href }, sp)));

    // B13-46：鱼缸里六条鱼各读 3 秒帧号
    const seq = await ev(`new Promise(ok => {
      const els = [...document.querySelectorAll('#pet .tank .tank-fish svg.fish')], rec = els.map(() => []);
      const t0 = performance.now();
      (function step() {
        const now = Date.now();
        els.forEach((el, i) => rec[i].push({ now, frame: +el.dataset.frame, frames: +el.dataset.frames, t0: +el.dataset.playT0, anim: el.dataset.anim }));
        if (performance.now() - t0 < 3000) requestAnimationFrame(step); else ok(els.map((el, i) => ({ species: el.dataset.species, rec: rec[i] })));
      })();
    })`);
    const swim = seq.map(s => {
      const r = s.rec.filter(x => x.anim === 'swim');
      let off = 0, back = 0, wraps = 0;
      for (let i = 0; i < r.length; i++) {
        const x = r[i], want = Math.floor((x.now - x.t0) * FPS / 1000) % x.frames;
        const d = Math.min(Math.abs(x.frame - want), x.frames - Math.abs(x.frame - want));
        if (d > 1) off++;
        if (i && x.frame < r[i - 1].frame) { if (r[i - 1].frame >= x.frames - 2 && x.frame <= 1) wraps++; else back++; }
      }
      return { species: s.species, n: r.length, frames: r[0]?.frames, off, back, wraps, distinct: new Set(r.map(x => x.frame)).size };
    });
    check('B13-46 鱼缸里六种鱼各读 3 秒帧号：等于 floor(经过毫秒 × 25 / 1000) % 帧数（差 1 帧以内），帧数 F001 44、F002 48、F003 37、F101 47、F201 42、F301 57；从最后一帧回到 0，不停、不倒放',
      // 采样数只用来保证量得够：3 秒 × 25 帧 = 75，至少平均每帧一次（原来写死 100，机器忙时浏览器刷新慢会采不够）
      swim.length === 6 && swim.every(s => s.n >= 75 && s.frames === SWIM_FRAMES[s.species] && s.off === 0 && s.back === 0 && s.wraps >= 1 && s.distinct >= s.frames - 2),
      swim);

    // B13-41：同一种鱼最短、最长各一条（F001 60、100 毫米），再加 F001 和 F301 各一条；量屏上鱼长
    await closePanels();
    await patch(p => {
      const base = p.Fish[0];
      const mk = (i, sp, len) => ({ ...base, Id: `F9${i}`, SpeciesId: sp, MapId: SPECIES_MAP[sp], LengthMm: len, CatchEventId: `dev|9${i}`, Place: 'Tank', TankId: 'tank1' });
      p.Fish = [mk(1, 'TMP_F001', 60), mk(2, 'TMP_F001', 100), mk(3, 'TMP_F001', 80), mk(4, 'TMP_F301', 1300)];
      p.NextFishSeq = Math.max(p.NextFishSeq, 100);
      p.Records = { TMP_F001: { Count: 3, FirstAtMs: base.CaughtAtMs, MaxLengthMm: 100, MaxFishId: 'F92' }, TMP_F301: { Count: 1, FirstAtMs: base.CaughtAtMs, MaxLengthMm: 1300, MaxFishId: 'F94' } };
    });
    await openPanel('收藏');
    await sleep(600);
    // 屏上每个帧像素多宽：这个 svg.fish 的实际屏幕变换（含外层游动的平移、翻转）；鱼身框自己从默认表情图的 alpha 量
    const lens = await ev(`Promise.all(${tankSvg}.map(async f => {
      const g = f.closest('.tank-fish'), m = f.getScreenCTM(), box = f.dataset.artBox.split(',').map(Number);
      const own = await window.__s.alphaBox('img/art/fish/' + f.dataset.species + '/proud.webp');
      const pxPerUnit = Math.hypot(m.a, m.b);
      return { id: g.dataset.fish, species: f.dataset.species, len: +g.dataset.len, scale: +g.dataset.mmScale, artBox: box, ownBox: [own.x0, own.y0, own.x1, own.y1],
        pxOwn: pxPerUnit * (own.x1 - own.x0), rectW: f.getBoundingClientRect().width, drawLen: +f.dataset.drawLen };
    }))`);
    const pairs = [];
    for (let a = 0; a < lens.length; a++) for (let b = a + 1; b < lens.length; b++) {
      const want = lens[a].len / lens[b].len, got = lens[a].pxOwn / lens[b].pxOwn;
      pairs.push({ pair: `${lens[a].id}/${lens[b].id}`, want: +want.toFixed(4), got: +got.toFixed(4), err: +Math.abs(got / want - 1).toFixed(4) });
    }
    check('B13-41 鱼缸里 F001 60、100、80 毫米和 F301 1300 毫米：屏上鱼长（屏上框宽 × 自己量的鱼身框）两两之比等于体长比，误差 2% 以内；全缸同一个每毫米缩放；页面的 data-art-box 和图里量的鱼身框一致（差 1 像素以内）',
      lens.length === 4 && pairs.every(p => p.err <= 0.02) && new Set(lens.map(l => l.scale)).size === 1 && lens.every(l => l.artBox.every((v, i) => near(v, l.ownBox[i], 1))),
      { lens: lens.map(l => ({ id: l.id, species: l.species, len: l.len, px: +l.pxOwn.toFixed(2), artBox: l.artBox, ownBox: l.ownBox })), pairs });

    // B13-42：设为背景，回主界面读层级
    await clickSel('#pet .collection .background');
    await waitFor(`document.querySelector('#pet .collection .background')?.dataset.on === 'true'`, 5000);
    await closePanels();
    await sleep(500);
    const layer = await ev(`(() => { const s = document.querySelector('#pet svg.scene'), kids = [...s.children];
      const idx = sel => kids.findIndex(k => k.matches(sel));
      const tank = s.querySelector('.bg-tank');
      return { tank: idx('.bg-tank'), art: idx('image.scene-art'), solid: idx('.scene-solid'), bear: idx('g.bear'), fish: s.querySelectorAll('.bg-tank .bg-fish svg.fish').length,
        pe: tank && getComputedStyle(tank).pointerEvents, z: [...new Set(kids.map(k => getComputedStyle(k).zIndex))] }; })()`);
    check('B13-42 收藏里的鱼缸设为背景、回主界面：背景鱼缸是场景里第一个元素（最底层），场景图、命中区、角色都在它后面画（盖在上面），鱼缸不接指针',
      layer.tank === 0 && layer.art > layer.tank && layer.solid > layer.art && layer.bear > layer.solid && layer.fish === 4 && layer.pe === 'none', layer);
    // B13-100：背景鱼缸的水线真画出来了（d 能解析、有长度），横贯缸内
    const water = await ev(`(() => { const p = document.querySelector('#pet svg.scene .bg-tank .tank-water'); if (!p) return null;
      let len = 0, box = null; try { len = p.getTotalLength(); const b = p.getBBox(); box = { x: b.x, w: b.width }; } catch (e) { }
      return { d: p.getAttribute('d'), len, box }; })()`);
    check('B13-100 背景鱼缸的水线画出来了：路径以 M10 开头（不是字面的"M@TankInset"），长度不小于 1500，横向从 10 到 1590',
      !!water && /^M10 118 /.test(water.d) && water.len >= 1500 && !!water.box && near(water.box.x, 10, 1) && near(water.box.x + water.box.w, 1590, 1), water);

    // B13-40 收尾：出鱼卡片和好友鱼获提示
    const caught = await catchOne();
    await waitFor(`!!document.querySelector('#pet .catch-card img.fish-img')`, 3000);
    const cardImg = await ev(`(async () => { const c = document.querySelector('#pet .catch-card'), i = c?.querySelector('img.fish-img'); if (!i) return null; await i.decode().catch(() => {}); return { fish: c.dataset.fish, species: i.dataset.species, src: i.getAttribute('src'), ok: i.complete && i.naturalWidth > 0 }; })()`);
    await openPanel('房间');
    await clickBtn('创建模拟房间');
    await clickSel('#pet [data-demo=add]');
    await closePanels();
    const friendImgs = [];
    for (let i = 0; i < 4; i++) {
      await ev(`window.moyuDev.room('catch', 'sim1')`);
      await waitFor(`!!document.querySelector('#pet .friend-card img.fish-img')`, 3000);
      friendImgs.push(await ev(`(async () => { const c = document.querySelector('#pet .friend-card'), i = c?.querySelector('img.fish-img'); if (!i) return null; await i.decode().catch(() => {}); return { species: c.dataset.species, imgSpecies: i.dataset.species, src: i.getAttribute('src'), ok: i.complete && i.naturalWidth > 0 }; })()`));
    }
    const cardOk = cardImg && cardImg.species === caught.SpeciesId && own(cardImg, caught.SpeciesId);
    const friendOk = friendImgs.every(f => f && f.species === f.imgSpecies && own({ ...f, species: f.imgSpecies }, f.species));
    const placeholders2 = await ev(`({ g: document.querySelectorAll('g.fish').length, oldSvg: document.querySelectorAll('svg[viewBox="-60 -40 120 80"]').length })`);
    check('B13-40 六种鱼各一条：鱼篓、图鉴、鱼缸里每种鱼的图地址都含它自己的 TMP_F… 编号且已解码；出鱼卡片（这次钓中的那种）、好友鱼获提示（4 次）也是；页面里没有占位 SVG 鱼',
      basketOk && recordsOk && tankOk && cardOk && friendOk && placeholders.g === 0 && placeholders.oldSvg === 0 && placeholders.fishNoImg === 0 && placeholders2.g === 0 && placeholders2.oldSvg === 0,
      { basket, basketDetail, records, tank: tank.map(t => [t.species, t.href, t.ok]), card: cardImg, caught: caught.SpeciesId, friend: friendImgs, placeholders, placeholders2 });
  }

  // ══════════ B13-44 上钩只播一次；B13-45 鱼嘴贴钩 ══════════
  if (want('44', '45')) {
    await clearSave();
    await ev('window.__hookRec = []; true');
    const fish = await catchOne();
    await waitFor(`!!${hookEl}`, 3000);
    // 每 100 毫秒读一次帧号，读 2.5 秒
    const reads = [];
    const t0 = Date.now();
    while (Date.now() - t0 < 2500) {
      reads.push(await ev(`(() => { const f = ${hookEl}; return f ? { t: Date.now(), frame: +f.dataset.frame, anim: f.dataset.anim, frames: +f.dataset.frames, playT0: +f.dataset.playT0 } : null; })()`));
      await sleep(100);
    }
    const r = reads.filter(x => x && x.anim === 'catch');
    const mono = r.every((x, i) => !i || x.frame >= r[i - 1].frame);
    const offs = r.map(x => x.frame - Math.min(Math.floor((x.t - x.playT0) * FPS / 1000), CATCH_FRAMES - 1));
    const last = r.at(-1);
    const sheet = (await ev(`window.__hookRec`)).at(-1);
    // 停住那一帧和特殊表情图比
    const vb27 = { x: (27 % 8) * 320, y: Math.floor(27 / 8) * 200, w: 320, h: 200 };
    const special = await S(`imgDiff(${JSON.stringify(sheet.src)}, ${JSON.stringify(vb27)}, 'img/art/fish/${fish.SpeciesId}/special.webp')`);
    const proud = await S(`imgDiff(${JSON.stringify(sheet.src)}, ${JSON.stringify(vb27)}, 'img/art/fish/${fish.SpeciesId}/proud.webp')`);
    check('B13-44 钓中一条，每 100 毫秒读上钩帧号：按每秒 25 帧只增不减（和按开播时刻算的差 1 帧以内），到第 27 帧（共 28 帧）停住、不回到 0；停住那一帧和特殊表情图一致（不一致像素明显少于和默认表情图比）',
      r.length >= 15 && mono && offs.every(d => Math.abs(d) <= 1) && last.frame === CATCH_FRAMES - 1 && last.frames === CATCH_FRAMES && r.filter(x => x.frame === CATCH_FRAMES - 1).length >= 5
      && special.ratio !== undefined && special.ratio < 0.05 && special.ratio < proud.ratio,
      { species: fish.SpeciesId, frames: r.map(x => x.frame), offs: [...new Set(offs)], special, proud });

    // B13-45：取第 0、13、27 帧附近的快照，自己找鱼头最前端
    const rec = await ev('window.__hookRec');
    const pick = k => rec.reduce((a, x) => (Math.abs(x.frame - k) < Math.abs(a.frame - k) ? x : a), rec[0]);
    const rows = [];
    for (const k of [0, 13, 27]) {
      const x = pick(k);
      const nose = await S(`noseOf(${JSON.stringify(x.src)}, ${JSON.stringify(x.vb)})`);
      // 帧像素 → 这个 svg.fish 的视口坐标（viewBox 原点 + 像素）→ 屏幕（当时的 CTM）→ 场景
      const sx = x.m.a * (x.vb.x + nose.x) + x.m.c * (x.vb.y + nose.y) + x.m.e, sy = x.m.b * (x.vb.x + nose.x) + x.m.d * (x.vb.y + nose.y) + x.m.f;
      const scene = { x: (sx - x.sr.x) / x.sr.w * 1600, y: (sy - x.sr.y) / x.sr.h * 900 };
      const hook = pt(x.hook);
      rows.push({ want: k, frame: x.frame, nose: { x: nose.x, y: +nose.y.toFixed(1) }, scene: { x: r1(scene.x), y: r1(scene.y) }, hook, d: +dist(scene, hook).toFixed(2) });
    }
    check('B13-45 上钩第 0、13、27 帧：把正在显示的那一帧画到 canvas 上找鱼头最前端（最左的不透明列），换成场景坐标和钩位差不超过 2（Q37 建议 A，待确认）',
      rows.length === 3 && rows.every(r => r.d <= 2) && rows[0].frame <= 1 && Math.abs(rows[1].frame - 13) <= 1 && rows[2].frame === 27, rows);
  }

  // ══════════ B13-48 帧没到时用静帧 ══════════
  if (want('48')) {
    await clearSave();
    await setMode('手竿');
    const ic = await main.intercept([{ url: '*-sheet.webp*', delay: 3000 }]);
    const fish = await catchOne();
    const tCatch = Date.now();
    await waitFor(`!!${hookEl}`, 2000);
    const reads = [];
    while (Date.now() - tCatch < 3900) {
      reads.push(await ev(`(() => { const f = ${hookEl}; if (!f) return { t: Date.now() - ${tCatch}, gone: true }; const i = f.querySelector('image'); return { t: Date.now() - ${tCatch}, anim: f.dataset.anim, species: f.dataset.species, href: i.getAttribute('href'), frame: f.dataset.frame ?? null }; })()`));
      await sleep(150);
    }
    const stillImg = await ev(`(() => { const i = new Image(); i.src = 'img/art/fish/${fish.SpeciesId}/proud.webp'; return i.decode().then(() => true, () => false); })()`);
    const sheetAt = ic.hits.filter(h => h.rule && h.url.includes('catch-sheet')).map(h => h.at - tCatch);
    await ic.stop();
    const sp = fish.SpeciesId;
    const early = reads.filter(d => d.t < 2700), late = reads.filter(d => d.t > 3300 && !d.gone);
    check('B13-48 鱼序列拖慢 3 秒时钓中一条：这 3 秒里上钩的一直是同一种鱼的静帧（默认表情图、data-anim=still，图能解码），不是空白；到了以后换成序列（data-anim=catch、用 catch-sheet）',
      early.length >= 10 && early.every(d => !d.gone && d.anim === 'still' && d.species === sp && d.href === `img/art/fish/${sp}/proud.webp`) && stillImg
      && late.length >= 1 && late.every(d => d.anim === 'catch' && d.href === `img/art/fish/${sp}/catch-sheet.webp`),
      { species: sp, sheetRequestedAt: sheetAt, early: early.length, earlyAnims: [...new Set(early.map(d => d.gone ? 'gone' : d.anim))], late: late.map(d => [d.t, d.anim, d.frame]) });
  }

  // ══════════ B13-50 不重复计奖（序列拖慢 3 秒，钓中后 3 秒内切一次图再切回） ══════════
  if (want('50')) {
    await clearSave();
    await setMode('手竿');
    const ic = await main.intercept([{ url: '*-sheet.webp*', delay: 3000 }]);
    const p0 = await P();
    const fish = await catchOne();
    const tCatch = Date.now();
    await pickMap(1);
    await waitFor(`window.__s.info().map === 'map2' && window.__s.info().ready === 'true'`, 5000);
    await clickSel('#pet .map-row:nth-child(1)', 0);
    await waitFor(`window.__s.info().map === 'map1' && window.__s.info().ready === 'true'`, 5000);
    const tBack = Date.now() - tCatch;
    await closePanels();
    await sleep(Math.max(0, 4500 - (Date.now() - tCatch)));
    await settle();
    const p1 = await P();
    await ic.stop();
    const sp = fish.SpeciesId;
    const rec0 = p0.Records[sp]?.Count ?? 0;
    check('B13-50 鱼序列拖慢 3 秒、钓中一条后 3 秒内切到 map2 再切回 map1：鱼篓 +1、图鉴次数 +1，都只加一次（这一事件的鱼只有 1 条）',
      tBack < 3000 && p1.Fish.length === p0.Fish.length + 1 && (p1.Records[sp]?.Count ?? 0) === rec0 + 1 && p1.Fish.filter(f => f.CatchEventId === fish.CatchEventId).length === 1,
      { switchedBackAt: tBack, fish: [p0.Fish.length, p1.Fish.length], record: [rec0, p1.Records[sp]?.Count], species: sp });
  }

  // ══════════ B13-49 帧缺失 ══════════
  if (want('49')) {
    await clearSave();
    const errs0 = consoleErrors.length;
    const ic = await main.intercept([{ url: '*/img/art/fish/*/catch-sheet.webp*', status: 404 }, { url: '*/img/art/fish/*/swim-sheet.webp*', status: 404 }]);
    const p0 = await P();
    const fish = await catchOne();
    await waitFor(`!!${hookEl}`, 2000);
    const seen = [];
    const t0 = Date.now();
    while (Date.now() - t0 < 3000) {
      seen.push(await ev(`(() => { const f = ${hookEl}; return f ? { anim: f.dataset.anim, href: f.querySelector('image').getAttribute('href') } : null; })()`));
      await sleep(200);
    }
    const p1 = await P();
    const hits = ic.hits.filter(h => h.rule).map(h => h.url.replace(/^.*\/img/, 'img'));
    await ic.stop();
    const shown = seen.filter(Boolean);
    check('B13-49 六鱼的序列都 404 时钓中一条：上钩一直显示这种鱼的静帧（data-anim=still），鱼获照常入篓（+1），控制台没有未处理的错误',
      hits.some(h => h.includes(`${fish.SpeciesId}/catch-sheet`)) && shown.length >= 5 && shown.every(s => s.anim === 'still' && s.href === `img/art/fish/${fish.SpeciesId}/proud.webp`)
      && p1.Fish.length === p0.Fish.length + 1 && consoleErrors.length === errs0,
      { species: fish.SpeciesId, hits, shown: shown.length, anims: [...new Set(shown.map(s => s.anim))], fish: [p0.Fish.length, p1.Fish.length], errors: consoleErrors.slice(errs0) });
  }

  // ══════════ B13-96 回环联机满 5 人；B13-23 房间里切图被拒（普通成员） ══════════
  if (want('96', '23')) {
    const people = [];
    const url = name => { const u = new URL(base.href); u.searchParams.set('net', relay.url); u.searchParams.set('name', name); return u.href; };
    async function person(name) {
      const t = await openTab(null, { isolated: true });
      await t.size(1600, 900);
      await t.send('Page.navigate', { url: url(name) });
      if (!(await t.waitFor(`!!window.__s && !!window.moyuNet && !!document.querySelector('#pet svg.scene[data-scene-ready="true"]') && window.__s.save() === '已保存'`, 40000))) throw new Error(name + ' 没加载出来');
      const p = { name, id: `u-${name}`, t, ev: t.ev, S: e => t.ev(`window.__s.${e}`) };
      p.clickSel = async sel => { const q = await t.ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; e.scrollIntoView({ block: 'nearest' }); return window.__s.center(e); })()`); if (!q) throw new Error(`${name} 找不到 ${sel}`); await t.clickAt(q); };
      p.clickBtn = async text => { const q = await t.ev(`window.__s.center(window.__s.btn(${JSON.stringify(text)}))`); if (!q) throw new Error(`${name} 找不到按钮 ${text}`); await t.clickAt(q); };
      p.closePanels = async () => { for (let i = 0; i < 3; i++) { const x = await t.ev(`window.__s.center(document.querySelector('#pet .panel-head .x, #pet .popup-head .x'))`); if (!x) return; await t.clickAt(x); } };
      p.roomPanel = async () => { if (!(await t.ev('!!window.__t.room()'))) { await p.closePanels(); await p.clickBtn('房间'); } };
      people.push(p);
      return p;
    }
    const A = await person('A');
    await A.roomPanel();
    await A.clickSel('[data-net=create]');
    await A.t.waitFor(`window.__t.room()?.count === '1'`, 8000);
    const lobby = relay.lobbyOf('A');
    for (const n of ['B', 'C', 'D', 'E']) {
      const p = await person(n);
      await p.roomPanel();
      relay.accept(n, lobby);
      await p.t.waitFor(`window.__t.room()?.count === '${people.length}'`, 8000);
    }
    const five = people.slice();
    await Promise.all(five.map(p => p.t.waitFor(`window.__t.room()?.count === '5'`, 8000)));
    await sleep(800);
    const F = await person('F');
    await F.roomPanel();
    await F.ev('window.__seen = []; true');
    relay.accept('F', lobby);
    await F.t.waitFor(`window.__seen.includes(${JSON.stringify(ROOM_T.full)})`, 6000);
    await sleep(600);
    for (const p of five) await p.closePanels();
    await sleep(600);
    const view = await Promise.all(five.map(async p => {
      await p.roomPanel();
      const r = await p.ev('window.__t.room()');
      const text = await p.ev(`document.querySelector('#pet [data-stat=room-count]')?.innerText.trim()`);
      await p.closePanels();
      const bs = await p.S('bears()');
      const self = bs.find(b => b.member === 'self');
      const layout = bs.map(b => [b.member === 'self' ? p.id : b.member, Math.round(b.data.foot.x), Math.round(b.data.foot.y)]).sort((a, b) => (a[0] < b[0] ? -1 : 1));
      return { name: p.name, count: r?.count, text, members: r?.members.map(m => m.id).sort().join(), map: (await p.S('info()')).map, layout: JSON.stringify(layout), self: self && [Math.round(self.data.foot.x), Math.round(self.data.foot.y)] };
    }));
    const fr = await F.ev('window.__t.room()');
    const fSeen = await F.ev('window.__seen');
    check('B13-96 回环联机：A 建房，B—E 依次进房，5 端都显示 5/5、成员和落点一致；第 6 个 F 加入时看到"房间已满（5/5）。"，留在单机；房里仍 5 人',
      view.every(v => v.count === '5' && v.text === ROOM_T.count(5)) && new Set(view.map(v => v.members)).size === 1 && new Set(view.map(v => v.layout)).size === 1 && new Set(view.map(v => v.map)).size === 1
      && fSeen.includes(ROOM_T.full) && fr?.count === null && relay.lobbies.get(lobby).members.length === 5,
      { view: view.map(v => ({ name: v.name, count: v.count, map: v.map })), layout: view[0].layout, sameLayout: new Set(view.map(v => v.layout)).size === 1, f: { count: fr?.count, seen: fSeen.slice(-3) } });

    // B13-23：普通成员 B 在地图面板里点地图三
    const B = people[1];
    const before = { info: await B.S('info()'), foot: (await B.S('bears()')).find(b => b.member === 'self').data.foot };
    await B.closePanels();
    await B.clickBtn('更多'); await B.clickBtn('地图');
    const rowsOff = await B.ev(`[...document.querySelectorAll('#pet .map-row')].map(b => b.disabled)`);
    await B.ev(`[...document.querySelectorAll('#pet .map-row')][2].disabled = false; true`); // 硬点一下：按钮可用时也不能切
    await B.clickSel('#pet .map-row:nth-child(3)');
    await sleep(1500);
    await B.closePanels();
    const after = { info: await B.S('info()'), foot: (await B.S('bears()')).find(b => b.member === 'self').data.foot };
    const hostMap = (await A.S('info()')).map;
    check('B13-23 房间里的普通成员 B：地图按钮不可点；硬点"地图三"后画面和区域都保持原图（地图、图地址、岸区不变），全房仍在原图',
      rowsOff.every(Boolean) && after.info.map === before.info.map && after.info.src === before.info.src && after.info.shore === before.info.shore && hostMap === before.info.map && JSON.stringify(after.foot) === JSON.stringify(before.foot),
      { rowsOff, before: before.info.map, after: after.info.map, src: after.info.src, hostMap });
    relay.close();
  }

  // ══════════ B13-70 没有 404、没有报错（单独一轮：清存档进页面、三图、钓中一条、鱼缸） ══════════
  if (want('70')) {
    await send('Page.navigate', { url: 'about:blank' });
    await sleep(300);
    await send('Storage.clearDataForOrigin', { origin: base.origin, storageTypes: 'local_storage,indexeddb' });
    const errs0 = consoleErrors.length;
    const rec = await main.recordNet();
    await load();
    for (let i = 1; i < 3; i++) await setMap(i);
    await setMap(0);
    await catchOne();
    await sleep(2000);
    await ev('window.moyuDev.injectFish(3)');
    await openPanel('鱼篓');
    for (let i = 0; i < 3; i++) {
      const ids = await ev(`[...document.querySelectorAll('#pet .basket .fish-cell')].map(c => c.dataset.fish)`);
      await clickSel(`#pet .basket .fish-cell[data-fish="${ids[0]}"] .pick`, 150);
      await clickSel('#pet .basket .collect', 150);
    }
    await openPanel('收藏');
    await sleep(1500);
    await openPanel('记录');
    await closePanels();
    await sleep(500);
    const bad = rec.list.filter(r => (r.status !== null && r.status >= 400) || (r.failed && !r.failed.includes('取消')));
    const art = rec.list.filter(r => r.url.includes('/img/art/')).map(r => [r.url.replace(/^.*\/img/, 'img'), r.status]);
    await rec.stop();
    check('B13-70 清存档、三图各切一次、钓中一条、收鱼进缸、看收藏和记录：网络里没有 4xx、5xx 或失败的请求，控制台没有错误',
      bad.length === 0 && consoleErrors.length === errs0 && art.length >= 5, { requests: rec.list.length, bad, art, errors: consoleErrors.slice(errs0) });
  }

  // ══════════ B13-S1 素材包校验；B13-S2 正式包只带当前玩法的图 ══════════
  if (want('S1', 'S2')) {
    if (!fs.existsSync(ZIP)) skip('B13-S1 12 月 11 日素材包 SHA-256', `这台电脑上没有 ${ZIP}`);
    else {
      const sha = crypto.createHash('sha256').update(fs.readFileSync(ZIP)).digest('hex');
      const manifest = JSON.parse(fs.readFileSync(path.join(REPO, 'web/Moyu.Web/wwwroot/img/art/manifest.json'), 'utf8'));
      const sources = [...manifest.scenes.map(s => s.source.path), ...Object.values(manifest.fish).flatMap(f => [f.files.swim.source.path, f.files.catch.source.path])];
      const used = sources.every(s => /G-fish-world\/(pond|lake|sea)\/scene-v3\.png$/.test(s) || s.includes('G-legacy-six/'));
      check(`B13-S1 素材包 SHA-256 等于 1a6af76a…c904；包里取用的只有三张 scene-v3.png 和 G-legacy-six（sha256sum 等价：node crypto）`, sha === ZIP_SHA && used,
        { sha, sources: sources.length, used });
    }
    const dir = rel?.dir;
    if (!dir) skip('B13-S2 正式包只带当前玩法的图', '没带 --release，不知道正式包在哪');
    else {
      const files = [];
      const walk = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else files.push({ p: path.relative(dir, p).replace(/\\/g, '/'), size: fs.statSync(p).size }); } };
      walk(dir);
      const imgs = files.filter(f => /\.(png|webp|gif|jpe?g|svg)$/i.test(f.p));
      const art = imgs.filter(f => f.p.startsWith('img/art/'));
      const scenes = art.filter(f => f.p.startsWith('img/art/scene/')).map(f => f.p);
      const fishDirs = [...new Set(art.filter(f => f.p.startsWith('img/art/fish/')).map(f => f.p.split('/')[3]))].sort();
      const newSeq = imgs.filter(f => /(^|\/)(P|L|S)\d{2}([^\d]|$)/.test(f.p));
      const total = files.reduce((a, f) => a + f.size, 0), artBytes = art.reduce((a, f) => a + f.size, 0);
      const mb = b => +(b / 1048576).toFixed(2);
      check('B13-S2 Release 网页包里的图：三张场景图（pond、lake、sea）和六鱼（TMP_F001—F301）的图，没有 P/L/S 编号的新鱼序列；记下包体大小',
        JSON.stringify(scenes.sort()) === JSON.stringify(['img/art/scene/lake.webp', 'img/art/scene/pond.webp', 'img/art/scene/sea.webp']) && JSON.stringify(fishDirs) === JSON.stringify(SPECIES) && newSeq.length === 0,
        { scenes, fishDirs, artFiles: art.length, artMB: mb(artBytes), packageMB: mb(total), otherImages: imgs.filter(f => !f.p.startsWith('img/art/')).map(f => f.p), newSeq: newSeq.map(f => f.p) });
    }
  }

  check('B13 全程控制台没有报错', consoleErrors.length === 0, consoleErrors.slice(0, 5));
}

// ════════════════════════════════ PC（--pc） ════════════════════════════════
async function runPc() {
  const { launch, PACKED } = await import('./b4.mjs');
  // 这一段复用 runBatch 起无头浏览器拿网页版做对照，再起外壳
  await runBatch({
    batch: 'b13-pc', helpers: HELPERS, async run({ main, base, check, out, setBuild, consoleErrors }) {
      const { spawnSync } = await import('node:child_process');
      const PC = path.join(REPO, 'pc');
      if (!PACKED) {
        const r = spawnSync(process.execPath, [path.join(PC, 'build-web.mjs')], { cwd: PC, encoding: 'utf8', stdio: 'inherit' });
        if (r.status !== 0) throw new Error('网页发布失败（pc/build-web.mjs）');
      }
      // B13-S2 的 PC 那一半：外壳装的网页包里的图（测打好的包时看包里的 resources）
      {
        const root = PACKED ? path.join(path.dirname(PACKED), 'resources', 'web', 'wwwroot') : path.join(PC, '.web', 'wwwroot');
        if (fs.existsSync(root)) {
          const files = [];
          const walk = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const q = path.join(d, e.name); if (e.isDirectory()) walk(q); else files.push({ p: path.relative(root, q).replace(/\\/g, '/'), size: fs.statSync(q).size }); } };
          walk(root);
          const art = files.filter(f => f.p.startsWith('img/art/'));
          const scenes = art.filter(f => f.p.startsWith('img/art/scene/')).map(f => f.p).sort();
          const fishDirs = [...new Set(art.filter(f => f.p.startsWith('img/art/fish/')).map(f => f.p.split('/')[3]))].sort();
          const newSeq = files.filter(f => /\.(png|webp|gif)$/i.test(f.p) && /(^|\/)(P|L|S)\d{2}([^\d]|$)/.test(f.p));
          check('B13-S2 PC 包里的网页部分：三张场景图和六鱼的图，没有 P/L/S 编号的新鱼序列',
            JSON.stringify(scenes) === JSON.stringify(['img/art/scene/lake.webp', 'img/art/scene/pond.webp', 'img/art/scene/sea.webp']) && JSON.stringify(fishDirs) === JSON.stringify(SPECIES) && newSeq.length === 0,
            { root, scenes, fishDirs, artMB: +(art.reduce((a, f) => a + f.size, 0) / 1048576).toFixed(2), webMB: +(files.reduce((a, f) => a + f.size, 0) / 1048576).toFixed(2), newSeq: newSeq.map(f => f.p) });
        }
      }
      const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'moyu-b13-pc-'));
      const p = await launch({ userData, port: Number(process.env.PC_PORT || 9372) });
      try {
        await p.ev(HELPERS);
        setBuild(await p.ev(`document.querySelector('meta[name=app-build]')?.content`));
        const S = e => p.ev(`window.__s.${e}`);
        await p.send('Page.enable');
        const pc = { ev: p.ev, S, click: pt => p.click(pt), btn: t => p.btn(t), shot: async () => decodePng((await p.send('Page.captureScreenshot', { format: 'png' })).data) };
        // 网页版对照：1920×1080 视口，小窗 480×270，和外壳窗口一样大
        await main.size(1920, 1080);
        await main.send('Page.navigate', { url: base.href });
        await main.waitFor(`!!window.__s && !!document.querySelector('#pet svg.scene[data-scene-ready="true"]') && window.__s.save() === '已保存'`, 40000);
        const web = { ev: main.ev, S: e => main.ev(`window.__s.${e}`), click: pt => main.clickAt(pt, 400),
          btn: async t => { const q = await main.ev(`window.__s.center(window.__s.btn(${JSON.stringify(t)}))`); await main.clickAt(q); },
          shot: async () => { const r = await main.ev('window.__s.pet()'); return decodePng((await main.send('Page.captureScreenshot', { format: 'png', clip: { x: r.x, y: r.y, width: r.w, height: r.h, scale: 1 } })).data); } };
        const both = [['pc', pc], ['web', web]];
        const mapTo = async (side, i) => {
          if (!(await side.ev(`!!document.querySelector('#pet .map-row')`))) { await side.btn('更多'); await side.btn('地图'); }
          await side.click(await side.ev(`window.__s.center(document.querySelectorAll('#pet .map-row')[${i}])`));
          await side.ev(`new Promise(ok => { const t = Date.now(); (function w() { const s = window.__s.info(); if ((s.map === '${MAP_IDS[i]}' && s.ready === 'true') || Date.now() - t > 8000) ok(); else setTimeout(w, 100); })(); })`);
          for (let k = 0; k < 3; k++) { const x = await side.ev(`window.__s.center(document.querySelector('#pet .panel-head .x, #pet .popup-head .x'))`); if (!x) break; await side.click(x); }
        };
        const rows = [];
        for (let i = 0; i < 3; i++) {
          const id = MAP_IDS[i];
          const foot = MAPS[id].feet[3];
          const r = { map: id };
          for (const [name, side] of both) {
            await mapTo(side, i);
            await side.click(await side.S(`scene(${foot.x}, ${foot.y})`));
            await sleep(600);
            r[name] = { info: await side.S('info()'), foot: await side.S('self()') };
          }
          // 同尺寸截图逐点比：只比场景图不透明处（两边背后的东西不同：网页是假桌面，外壳是透明窗口），停住动画再截
          await pc.S('still(true)'); await web.S('still(true)');
          const a = await pc.shot(), b = await web.shot();
          await pc.S('still(false)'); await web.S('still(false)');
          const mask = await web.ev(`(() => { const r = document.querySelector('#pet').getBoundingClientRect(), out = [];
            for (let y = 0; y < r.height; y += 2) for (let x = 0; x < r.width; x += 2) { const s = window.__s.toScene(r.x + x, r.y + y); if (window.moyuArt.alphaAt(s.x, s.y) >= 250) out.push([x, y]); } return out; })()`);
          let diff = 0;
          for (const [x, y] of mask) { const c1 = pixel(a, x, y), c2 = pixel(b, x, y); if (!c1 || !c2 || colorDiff(c1, c2) > 40) diff++; }
          r.size = [a.width, a.height, b.width, b.height];
          r.diff = +(diff / Math.max(1, mask.length)).toFixed(4);
          r.ok = r.pc.info.map === id && r.pc.info.src === r.web.info.src && near(r.pc.foot.x, foot.x, 0.6) && JSON.stringify(r.pc.foot) === JSON.stringify(r.web.foot) && a.width === b.width && r.diff < 0.01;
          rows.push({ map: id, src: r.pc.info.src, pcFoot: r.pc.foot, webFoot: r.web.foot, size: r.size, diff: r.diff, ok: r.ok });
        }
        // 穿透：指针放在透明处和不透明处（外壳测试模式只按页面判断记 ignoring，不放系统鼠标进来）。在钓鱼之前做，免得出鱼卡片挡住
        const pass = [];
        for (const c of ALPHA_PTS.map3.clear.concat(ALPHA_PTS.map3.solid)) {
          let q0 = c, note = null;
          let h0 = await S(`sceneHit(${c.x}, ${c.y})`);
          if (c.kind === undefined && h0 !== 'desktop' && h0 !== 'none') {
            // 被界面挡住（底栏等）：往上找同一列里 alpha 为 0、指针下面没有东西的点（和网页 B13-28 一样换点）
            note = `原点落在 ${h0} 上，换点`;
            for (let y = c.y - 20; y > 300; y -= 10) { const a = await p.ev(`window.moyuArt.alphaAt(${c.x}, ${y})`); const h = await S(`sceneHit(${c.x}, ${y})`); if (a === 0 && (h === 'desktop' || h === 'none')) { q0 = { x: c.x, y }; h0 = h; break; } }
          }
          const q = await S(`scene(${q0.x}, ${q0.y})`);
          await p.move(q);
          await sleep(250);
          const st = await p.state();
          pass.push({ p: q0, note, alpha: await p.ev(`window.moyuArt.alphaAt(${q0.x}, ${q0.y})`), hit: h0, ignoring: st.ignoring });
        }
        // 钓中一条：两边各钓（手竿拨时钟），鱼获都入篓、上钩都显示这种鱼
        const catchRows = [];
        for (const [name, side] of both) {
          const n0 = (await side.ev('window.moyuDev.profile()')).Fish.length;
          const cur = await side.ev(`document.querySelector('#pet .mode span').innerText`);
          if (cur !== '手竿') { await side.btn(cur); await side.btn('手竿'); }
          for (let k = 0; k < 20 && (await side.ev('window.moyuDev.profile()')).Fish.length === n0; k++) { await side.ev(`window.moyuDev.skew(${POLE_STEP})`); await side.ev('window.moyuDev.poleTick()'); await sleep(150); }
          const prof = await side.ev('window.moyuDev.profile()');
          await sleep(300);
          const hook = await side.ev(`(() => { const f = document.querySelector('#pet svg.scene g.hook svg.fish'); return f && { species: f.dataset.species, anim: f.dataset.anim }; })()`);
          catchRows.push({ side: name, fish: prof.Fish.length - n0, species: prof.Fish.at(-1)?.SpeciesId, hook });
        }
        const passOk = pass.every(x => (x.alpha === 0 ? x.ignoring === true : x.alpha >= 250 && x.ignoring === false));
        check('B13-71 PC 包（测试模式）三图切换、样例脚点选位：场景图地址、脚点和网页同一状态一致，同尺寸截图在场景不透明处不同的像素不到 1%；钓中一条两边都入篓、上钩是同一种鱼的图；穿透开时指针在透明处外壳不接鼠标、不透明处接',
          rows.every(r => r.ok) && catchRows.every(c => c.fish === 1 && c.hook?.species === c.species) && passOk,
          { rows, catchRows, pass, pcErrors: p.errors.slice(0, 5) });
        check('B13-71 PC 页面控制台没有报错', p.errors.length === 0 && consoleErrors.length === 0, { pc: p.errors.slice(0, 5), web: consoleErrors.slice(0, 5) });
      } finally {
        await p.kill();
      }
    },
  });
}
