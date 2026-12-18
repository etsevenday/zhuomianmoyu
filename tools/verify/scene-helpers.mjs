// B13 起各批脚本共用的场景几何：三张场景原画的岸区、浅水多边形，从策划交付的 map-layouts.json 读，
// 按 02 §2.2 的公式自己换算成 1600×900 画布坐标（不信页面给的点串），再做点在多边形里的判断。
// 旧脚本里写死的"岸边 (1000, 565)""浅水 (700, 700)"在新图上不再成立，改用这里按地图取的点。
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const LAYOUT = path.join(REPO, 'doc/策划案/场景与鱼类美术接入 v0.1/assets/map-layouts.json');
const Q36 = path.join(REPO, 'doc/策划案/同图房间 v0.1/assets/Q36 五人岸钓样例.json');

export const CANVAS = { w: 1600, h: 900 };
/** 占地框（Q36）：宽 180、深 40，以脚点为底边中点。 */
export const FOOTPRINT = { w: 180, h: 40 };

const layout = JSON.parse(fs.readFileSync(LAYOUT, 'utf8'));
const q36 = JSON.parse(fs.readFileSync(Q36, 'utf8'));

/** 02 §2.2：纵向铺满 900，s = 900 / 原画高；横向居中留边。 */
export function transformOf(imgW, imgH) {
  const s = CANVAS.h / imgH;
  const w = imgW * s, h = imgH * s;
  const x0 = (CANVAS.w - w) / 2;
  return { s, x0, y0: 0, w, h, toCanvas: ([u, v]) => ({ x: x0 + u * w, y: v * h }) };
}

/** 每张图：id、主题、原画尺寸、摆放矩形、岸区和浅水（画布坐标）、Q36 样例脚点。 */
export const MAPS = Object.fromEntries(layout.maps.map(m => {
  const t = transformOf(m.imageSize[0], m.imageSize[1]);
  const feet = q36.maps.find(x => x.id === m.id)?.example_feet.map(([x, y]) => ({ x, y })) ?? [];
  return [m.id, {
    id: m.id, theme: m.theme, imageSize: m.imageSize,
    rect: { x: t.x0, y: 0, w: t.w, h: t.h },
    shore: m.zones.shore.map(t.toCanvas), shallow: m.zones.shallow.map(t.toCanvas),
    shoreUv: m.zones.shore, shallowUv: m.zones.shallow, feet,
  }];
}));
export const MAP_IDS = Object.keys(MAPS);
/** 场景图地址里该有的题材词（ART-002-01）。 */
export const THEME_SRC = { map1: 'pond', map2: 'lake', map3: 'sea' };

/** 点在多边形里（射线法；恰好在边上算哪边不保证，用例都离边至少 1）。 */
export function inPoly(p, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i], b = poly[j];
    if ((a.y > p.y) !== (b.y > p.y) && p.x < (b.x - a.x) * (p.y - a.y) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}
export const inShore = (mapId, p) => inPoly(p, MAPS[mapId].shore);
export const inShallow = (mapId, p) => inPoly(p, MAPS[mapId].shallow);

/** 两个脚点的占地框相交（180 × 40，脚点在底边中点）：横向差 < 180 且纵向差 < 40。 */
export const boxesOverlap = (a, b) => Math.abs(a.x - b.x) < FOOTPRINT.w && Math.abs(a.y - b.y) < FOOTPRINT.h;

/** 第 i 条边的中点和朝外、朝里的法向点（离边 d）。 */
export function edgeProbe(poly, i, d = 1) {
  const a = poly[i], b = poly[(i + 1) % poly.length];
  const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
  const len = Math.hypot(b.x - a.x, b.y - a.y);
  const nx = -(b.y - a.y) / len, ny = (b.x - a.x) / len;
  const p1 = { x: mx + nx * d, y: my + ny * d }, p2 = { x: mx - nx * d, y: my - ny * d };
  return inPoly(p1, poly) ? { mid: { x: mx, y: my }, inside: p1, outside: p2 } : { mid: { x: mx, y: my }, inside: p2, outside: p1 };
}

/** 外接矩形里、但不在多边形里的点（凹处），从多边形重心附近往下找第一个。 */
export function concavePoint(poly, avoid = () => false) {
  const xs = poly.map(p => p.x), ys = poly.map(p => p.y);
  const box = { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
  for (let fy = 0.5; fy < 1; fy += 0.05) for (let fx = 0.3; fx < 0.8; fx += 0.02) {
    const p = { x: box.x0 + fx * (box.x1 - box.x0), y: box.y0 + fy * (box.y1 - box.y0) };
    if (!inPoly(p, poly) && !avoid(p)) return { ...p, box };
  }
  return null;
}

/** 浅水里、不在岸区里、离两块区域的边都至少 margin 的点；从画面中间往两边找，nearX 给了就从那里找起。 */
export function shallowPoint(mapId, { nearX = 800, margin = 12 } = {}) {
  const ok = p => [[0, 0], [margin, 0], [-margin, 0], [0, margin], [0, -margin]].every(([dx, dy]) => {
    const q = { x: p.x + dx, y: p.y + dy };
    return inShallow(mapId, q) && !inShore(mapId, q);
  });
  for (let k = 0; k < 120; k++) {
    const x = nearX + (k % 2 ? 1 : -1) * Math.ceil(k / 2) * 10;
    for (let y = 450; y <= 760; y += 4) { const p = { x, y }; if (ok(p)) return p; }
  }
  return null;
}

/** 岸区在横坐标 x 处最长那一段竖线的中点（x 处不在岸区里返回 null）。用来在岸上任意横坐标找一个脚点。 */
export function shoreAt(mapId, x) {
  let best = null, start = null;
  for (let y = 300; y <= 700; y += 0.5) {
    const inside = inShore(mapId, { x, y });
    if (inside && start === null) start = y;
    if (!inside && start !== null) { if (!best || y - start > best[1] - best[0]) best = [start, y]; start = null; }
  }
  return best && best[1] - best[0] >= 4 ? { x, y: Math.round((best[0] + best[1]) / 2 * 10) / 10 } : null;
}

/** "x,y" 换成点。 */
export const pt = s => { if (!s) return null; const [x, y] = String(s).split(',').map(Number); return { x, y }; };
export const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
