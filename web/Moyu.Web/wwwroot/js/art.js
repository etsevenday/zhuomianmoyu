// B13 美术接入在浏览器这边的两件事（场景与鱼类美术 02 §2、§3）：
//
// 场景图：loadScene 先在后台把一张原画解码好，再按整张图的 alpha 算出不透明处的轮廓（场景坐标的路径）交给 .NET。
//   .NET 拿到轮廓才把这张图和它的命中区一起换上（图和区域是同一个版本）；加载或解码失败返回 null，画面留在旧图。
//   不透明处 alpha 多为 253、只有少数 255，边缘有半透明过渡；按 alpha >= 128 算实体，alpha 为 0 的透明处是留白。
//   解码好的图一直留着（不被缓存挤掉），换回来时不用再等。
//
// 鱼的帧动画：页面里 svg.fish[data-want=swim|catch] 由这里按时间取帧（每秒 25 帧）。
//   游动：floor(经过毫秒 × 25 / 1000) % 帧数，循环；上钩：min(floor(…), 帧数 − 1)，只播一次、停在最后一帧，
//   每一帧按 manifest 的 mouthDerivedPerFrame 把鱼嘴对到 data-hook（Q37 建议 A）。
//   帧表按需加载（首屏的场景图上屏之前一张都不拉）；没到或读不到时保持 .NET 画好的默认表情静帧，读不到就一直静帧、不重试。
//   帧号、帧数、所用图地址写在 data-frame、data-frames、data-src，实际在放什么写在 data-anim（still / swim / catch），
//   这一段动画按哪个时刻起算写在 data-play-t0（Unix 毫秒）。
window.moyuArt = (() => {
  const SOLID = 128;
  const MANIFEST = 'img/art/manifest.json';

  // ───── 场景图 ─────

  const scenes = new Map(); // src → { img, w, h, alpha }

  async function decode(src) {
    let s = scenes.get(src);
    if (s) return s;
    const img = new Image();
    img.decoding = 'async';
    img.src = src;
    await img.decode();
    const w = img.naturalWidth, h = img.naturalHeight;
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(img, 0, 0);
    const rgba = g.getImageData(0, 0, w, h).data;
    const alpha = new Uint8Array(w * h);
    for (let i = 0; i < alpha.length; i++) alpha[i] = rgba[i * 4 + 3];
    s = { img, w, h, alpha };
    scenes.set(src, s);
    return s;
  }

  const r2 = v => Math.round(v * 100) / 100;

  /** 不透明处的轮廓：逐行找实体像素的连续段，相邻几行一样就并成一个矩形。坐标是场景坐标。 */
  function solidPath(s, x, y, w, h) {
    const sx = w / s.w, sy = h / s.h;
    const parts = [];
    let prev = null, top = 0;
    const flush = (end) => {
      if (!prev) return;
      const y0 = r2(y + top * sy), y1 = r2(y + end * sy);
      for (let i = 0; i < prev.length; i += 2) parts.push(`M${r2(x + prev[i] * sx)} ${y0}H${r2(x + prev[i + 1] * sx)}V${y1}H${r2(x + prev[i] * sx)}Z`);
    };
    for (let row = 0; row <= s.h; row++) {
      let runs = null;
      if (row < s.h) {
        runs = [];
        const base = row * s.w;
        let start = -1;
        for (let col = 0; col <= s.w; col++) {
          const solid = col < s.w && s.alpha[base + col] >= SOLID;
          if (solid && start < 0) start = col;
          else if (!solid && start >= 0) { runs.push(start, col); start = -1; }
        }
      }
      const same = prev && runs && prev.length === runs.length && prev.every((v, i) => v === runs[i]);
      if (same) continue;
      flush(row);
      prev = runs && runs.length ? runs : null;
      top = row;
    }
    return parts.join('');
  }

  /** 解码一张场景图并算好轮廓；失败返回 null。 */
  async function loadScene(src, x, y, w, h) {
    try {
      const s = await decode(src);
      s.rect = { x, y, w, h };
      return solidPath(s, x, y, w, h);
    } catch {
      return null;
    }
  }

  /** 当前画面上那张图在场景坐标 (x, y) 处的 alpha（0—255）；图外、没上屏返回 0。验收和 PC 穿透排查用。 */
  function alphaAt(x, y, src) {
    const svg = document.querySelector('#pet svg.scene');
    src = src || svg?.getAttribute('data-scene-src');
    const s = src && scenes.get(src);
    if (!s || !s.rect) return 0;
    const px = Math.floor((x - s.rect.x) / s.rect.w * s.w);
    const py = Math.floor((y - s.rect.y) / s.rect.h * s.h);
    if (px < 0 || py < 0 || px >= s.w || py >= s.h) return 0;
    return s.alpha[py * s.w + px];
  }

  /** 解码过的场景图：地址、原始尺寸、摆放矩形（验收用）。 */
  function info() {
    return [...scenes.entries()].map(([src, s]) => ({ src, naturalWidth: s.w, naturalHeight: s.h, decoded: true, rect: s.rect }));
  }

  // ───── 鱼的帧动画 ─────

  const FPS = 25;
  let manifest = null;
  let manifestLoading = false;
  const sheets = new Map(); // url → { state: 'loading'|'ok'|'fail', at }
  const play = new WeakMap(); // 元素 → { key, t0, frame }

  function needManifest() {
    if (manifest || manifestLoading) return;
    manifestLoading = true;
    fetch(MANIFEST).then(r => (r.ok ? r.json() : null)).then(m => { manifest = m; }).catch(() => { })
      .finally(() => { manifestLoading = false; });
  }

  function sheet(url) {
    let s = sheets.get(url);
    if (s) return s;
    s = { state: 'loading', at: 0 };
    sheets.set(url, s);
    const img = new Image();
    img.src = url;
    img.decode().then(() => { s.state = 'ok'; s.at = Date.now(); s.img = img; }).catch(() => { s.state = 'fail'; });
    return s;
  }

  function update(el, now) {
    const want = el.getAttribute('data-want');
    const species = el.getAttribute('data-species');
    const fish = manifest?.fish?.[species];
    if (!fish) { needManifest(); return; }
    const file = want === 'catch' ? fish.files.catch : fish.files.swim;
    if (!file) return;
    const url = 'img/art/' + file.file;
    const s = sheet(url);
    if (s.state !== 'ok') return; // 还没到或读不到：保持静帧
    const hookAttr = el.getAttribute('data-hook') || '';
    const key = url + '|' + el.getAttribute('data-t0') + '|' + hookAttr + '|' + el.getAttribute('data-u');
    let p = play.get(el);
    if (!p || p.key !== key) {
      // 上钩从钓中那一刻起算；帧表晚到就从到的那一刻起播，保证完整播一次
      const t0 = want === 'catch' ? Math.max(Number(el.getAttribute('data-t0')) || now, s.at) : now;
      p = { key, t0, frame: -1 };
      play.set(el, p);
      el.setAttribute('data-play-t0', String(t0));
      el.setAttribute('data-frames', String(file.frameCount));
      el.setAttribute('data-src', url);
      el.setAttribute('data-anim', want);
      const img = el.querySelector('image');
      img.setAttribute('href', url);
      img.setAttribute('width', String(file.width));
      img.setAttribute('height', String(file.height));
    }
    const k = Math.max(0, Math.floor((now - p.t0) * FPS / 1000));
    const frame = want === 'catch' ? Math.min(k, file.frameCount - 1) : k % file.frameCount;
    if (frame === p.frame) return;
    p.frame = frame;
    const fw = file.frameWidth, fh = file.frameHeight;
    el.setAttribute('viewBox', `${(frame % file.columns) * fw} ${Math.floor(frame / file.columns) * fh} ${fw} ${fh}`);
    el.setAttribute('data-frame', String(frame));
    if (want === 'catch' && hookAttr) {
      const [hx, hy] = hookAttr.split(',').map(Number);
      const u = Number(el.getAttribute('data-u'));
      const [mx, my] = file.mouthDerivedPerFrame[frame];
      el.setAttribute('x', String(r2(hx - mx * u)));
      el.setAttribute('y', String(r2(hy - my * u)));
      el.setAttribute('data-mouth', `${r2(hx - mx * u + mx * u)},${r2(hy - my * u + my * u)}`);
    }
  }

  function tick() {
    // 首屏：场景图上屏之前不拉任何帧表
    if (document.querySelector('svg.scene[data-scene-ready="true"]') || !document.querySelector('svg.scene')) {
      const now = Date.now();
      for (const el of document.querySelectorAll('svg.fish[data-want="swim"], svg.fish[data-want="catch"]')) {
        try { update(el, now); } catch { }
      }
    }
    requestAnimationFrame(tick);
  }
  requestAnimationFrame(tick);

  return { loadScene, alphaAt, info };
})();
