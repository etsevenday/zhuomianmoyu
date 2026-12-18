#!/usr/bin/env node
// B11 房主断网迁移浏览器验收：执行 doc/测试用例/B11 房主断网迁移.md 里方式为 B 的用例，每个 check 名以用例号开头。
//
// 用法：
//   node tools/verify/b11.mjs [网址|--release] [输出目录]
//   --release：先照 CI 的方式发布本地 Release 包，挂在 http://127.0.0.1:5199/zhuomianmoyu/ 上测（推送前的主关卡）
//
// 和 b9 一样起回环服务（relay.mjs）、开 4 个隔离的浏览器上下文当 A—D。"房主断网"用回环服务的 silence（连接不断、房间里还挂着名，
// 但他发的、发给他的都丢掉），"Steam 终于把他移出、换房间所有者"用 drop。时钟不加速：120 秒上限按真实时间等（全程约 5 分钟），
// 毫秒边界由内核测试（B11-02、04）测；这里页面每秒检查一次，所以时刻允许晚 1 秒多。
import { runBatch, sleep } from './cdp.mjs';
import { startRelay } from './relay.mjs';
import { shoreAt, boxesOverlap } from './scene-helpers.mjs';
import { T_, ROOM_HELPERS as HELPERS } from './room-helpers.mjs';

const LOCKED = '正在切换房主，暂时不能切图或换位。'; // TXT-ROOM-027
const FAILED = '房主迁移失败，已返回单机。个人进度和资产已保留。'; // TXT-ROOM-031
const relay = await startRelay({ port: Number(process.env.RELAY_PORT || 5196) });

await runBatch({
  batch: 'b11',
  helpers: HELPERS,
  async run({ main, base, check, openTab, consoleErrors, setBuild }) {
    const url = name => { const u = new URL(base.href); u.searchParams.set('net', relay.url); u.searchParams.set('name', name); return u.href; };

    function person(name, t) {
      const id = `u-${name}`;
      const T = expr => t.ev(`window.__t.${expr}`);
      const p = {
        name, id, t, T, ev: t.ev, waitFor: t.waitFor,
        room: () => T('room()'),
        bears: () => T(`bears(${JSON.stringify(id)})`),
        seen: () => t.ev('window.__seen'),
        sawAny: text => t.ev(`window.__seen.includes(${JSON.stringify(text)})`),
        clearSeen: () => t.ev('window.__seen = []; true'),
        profile: () => t.ev('window.moyuDev.profile()'),
        map: () => t.ev(`document.querySelector('svg.scene').dataset.map`),
        migrating: () => t.ev(`document.querySelector('[data-stat=room-migrating]')?.innerText.trim() ?? null`),
        async load() {
          await t.size(1600, 900);
          await t.send('Page.navigate', { url: url(name) });
          if (!(await t.waitFor(`!!window.__t && !!window.moyuDev && !!window.moyuNet && !!document.querySelector('#pet') && window.__t.save() === '已保存'`, 40000))) throw new Error(`${name} 没加载出来`);
          await sleep(300);
        },
        async clickSel(sel, wait = 300) {
          const pt = await t.ev(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; e.scrollIntoView({ block: 'nearest' }); return window.__t.center(e); })()`);
          if (!pt) throw new Error(`${name} 找不到：${sel}`);
          await t.clickAt(pt, wait);
        },
        async clickBtn(text, wait = 300) {
          const pt = await T(`center(window.__t.btn(${JSON.stringify(text)}))`);
          if (!pt) throw new Error(`${name} 找不到按钮：${text}`);
          await t.clickAt(pt, wait);
        },
        async closePanels() {
          for (let i = 0; i < 3; i++) {
            const x = await T(`center(document.querySelector('#pet .panel-head .x, #pet .popup-head .x'))`);
            if (!x) return;
            await t.clickAt(x);
          }
        },
        async openPanel(panel) {
          await p.closePanels();
          if (['地图', '皮肤', '设置'].includes(panel)) { await p.clickBtn('更多'); await p.clickBtn(panel); } else await p.clickBtn(panel);
        },
        async roomPanel() { if (!(await p.room())) await p.openPanel('房间'); },
        assets: async () => { const x = await p.profile(); return { fish: x.Fish.length, coins: x.Coins, inputs: x.LifetimeInputs }; },
      };
      return p;
    }
    async function open(name) {
      const t = await openTab(null, { isolated: true });
      const p = person(name, t);
      await p.load();
      return p;
    }
    const countIs = n => `window.__t.room()?.count === '${n}'`;
    const all = (ps, expr, ms = 8000) => Promise.all(ps.map(p => p.waitFor(expr, ms)));
    const sawExpr = text => `window.__seen.includes(${JSON.stringify(text)})`;
    /** 各页第一次出现 text 的时刻（相对 t0，秒）；超时为 null。 */
    const firstSeen = (ps, text, t0, ms) => Promise.all(ps.map(async p => (await p.waitFor(sawExpr(text), ms)) ? (Date.now() - t0) / 1000 : null));
    const round1 = x => x === null ? null : Math.round(x * 10) / 10;

    // ═════════════ 准备：A 建房，B、C、D 进房，A 切到地图二 ═════════════
    await main.send('Page.navigate', { url: base.href }); // 不带回环地址：只读构建号，不上线
    await main.waitFor(`!!document.querySelector('meta[name=app-build]')`, 40000);
    setBuild(await main.ev(`document.querySelector('meta[name=app-build]')?.content`));
    const A = await open('A');
    const B = await open('B');
    const C = await open('C');
    const D = await open('D');
    const four = [A, B, C, D];
    await A.openPanel('房间');
    await A.clickSel('[data-net=create]');
    if (!(await A.waitFor(countIs(1), 8000))) throw new Error('A 建房失败');
    const lobby = relay.lobbyOf('A');
    for (const [p, n] of [[B, 2], [C, 3], [D, 4]]) {
      await A.waitFor(`!!document.querySelector('.friend-row[data-friend="${p.name}"] .invite')`, 8000);
      await A.clickSel(`.friend-row[data-friend="${p.name}"] .invite`);
      relay.accept(p.name, lobby);
      await p.openPanel('房间');
      if (!(await A.waitFor(countIs(n), 8000))) throw new Error(`${p.name} 没进房`);
    }
    await A.openPanel('地图');
    await A.clickSel('.map-row:nth-child(2)');
    await A.closePanels();
    if (!(await Promise.all(four.map(p => p.waitFor(`document.querySelector('svg.scene').dataset.map === 'map2'`, 8000)))).every(Boolean)) throw new Error('没有全房到地图二');
    for (const p of four) await p.roomPanel();
    await sleep(3000); // 让房主在、还在都跑几轮
    const assets0 = { B: await B.assets(), C: await C.assets() };

    // ═════════════ B11-20 静默断开房主 A ═════════════
    const bcd = [B, C, D];
    for (const p of bcd) await p.clearSeen();
    const t0 = Date.now();
    relay.silence('A');
    await sleep(4000);
    const at4 = await Promise.all(bcd.map(async p => ({ count: (await p.room())?.count, migrating: await p.sawAny(T_.migrating) })));
    const confirmAt = await firstSeen(bcd, T_.migrating, t0, 15000);
    const tConfirm = Date.now();
    await sleep(500);
    {
      const rooms = await Promise.all(bcd.map(p => p.room()));
      const bears = await Promise.all(bcd.map(p => p.bears()));
      const migratingLine = await Promise.all(bcd.map(p => p.migrating()));
      check('B11-20 静默断开房主 A：第 4 秒 B、C、D 仍 4/5、没有"正在切换房主…"；6—11 秒内三页都出"房主已离开，正在切换房主…"，A 的角色不在、3/5、成员列表没有 A、没人是房主',
        at4.every(x => x.count === '4' && !x.migrating) && confirmAt.every(s => s !== null && s >= 6 && s <= 11) &&
        rooms.every(r => r.count === '3' && !r.members.some(m => m.id === 'u-A') && !r.members.some(m => m.host)) &&
        bears.every(bs => bs.length === 3 && !bs.some(b => b.id === 'u-A')) && migratingLine.every(s => s === T_.migrating),
        { at4, confirmAt: confirmAt.map(round1), counts: rooms.map(r => r.count), hosts: rooms.map(r => r.members.filter(m => m.host).map(m => m.id)), bears: bears.map(bs => bs.map(b => b.id)) });
    }

    // ═════════════ B11-21 等待中不能切图、选位 ═════════════
    {
      await C.openPanel('地图');
      const note = await C.ev(`({ kind: document.querySelector('.map-note')?.dataset.note, text: document.querySelector('.map-note')?.innerText.trim() })`);
      await C.clearSeen();
      await C.clickSel('.map-row:nth-child(1)');
      await sleep(800);
      const mapSaid = await C.sawAny(LOCKED);
      const mapAfter = await C.map();
      await C.closePanels();
      const bs = await C.bears();
      const me = bs.find(b => b.id === 'u-C');
      // 岸边空处：B13 起按地图二的岸区多边形找和谁都不相交的一点（原来是 y = 565 直线上离谁都超过 200 的 x）
      let spot = null;
      for (let cx = 150; cx <= 1450 && !spot; cx += 10) { const q = shoreAt('map2', cx); if (q && bs.every(b => !boxesOverlap(q, b))) spot = q; }
      const x = spot?.x ?? null;
      await C.clearSeen();
      if (spot) await C.t.clickAt(await C.T(`scene(${spot.x}, ${spot.y})`), 0);
      await sleep(1500);
      const placeSaid = await C.sawAny(LOCKED);
      const meAfter = (await C.bears()).find(b => b.id === 'u-C');
      check('B11-21 等待中：C 的地图页说明"正在切换房主，暂时不能切图或换位。"，点地图一出这句、仍在地图二；单击岸边空处出这句、位置不动',
        note.kind === 'migrating' && note.text === LOCKED && mapSaid && mapAfter === 'map2' && x !== null && placeSaid && Math.abs(meAfter.x - me.x) < 1 && Math.abs(meAfter.y - me.y) < 1,
        { note, mapSaid, mapAfter, spot, placeSaid, me, meAfter });
      await C.roomPanel();
    }

    // ═════════════ B11-22 过了旧的 10 秒仍在等 ═════════════
    {
      const wait = tConfirm + 25000 - Date.now();
      if (wait > 0) await sleep(wait);
      const st = await Promise.all(bcd.map(async p => ({ line: await p.migrating(), count: (await p.room())?.count, failed: await p.sawAny(FAILED) })));
      check('B11-22 确认后 25 秒（过了以前的 10 秒上限）：B、C、D 仍显示"房主已离开，正在切换房主…"、3/5，没有"房主迁移失败…"',
        st.every(s => s.line === T_.migrating && s.count === '3' && !s.failed), st);
    }

    // ═════════════ B11-23 等待中 D 离开 ═════════════
    await D.roomPanel();
    await D.clearSeen();
    const leaveBtn = await D.ev(`(() => { const b = window.__t.btn('离开房间'); return b ? { disabled: b.disabled } : null; })()`);
    await D.clickBtn('离开房间');
    await D.waitFor(sawExpr(T_.left('地图二')), 5000);
    await sleep(500);
    const dLeft = { seen: await D.seen(), room: await D.room(), map: await D.map() };

    // ═════════════ B11-24 回环服务把 A 移出（所有者给 B） ═════════════
    for (const p of [B, C]) await p.clearSeen();
    relay.drop('A');
    await all([B, C], sawExpr(T_.newHost('B')), 8000);
    await sleep(3000);
    {
      const rooms = await Promise.all([B, C].map(p => p.room()));
      const seen = await Promise.all([B, C].map(p => p.seen()));
      check('B11-24 回环服务移出 A、所有者给 B：B、C 出"B已成为房主。"，两页房主都是 B、2/5、仍在地图二；没有"房主迁移失败…"',
        seen.every(s => s.includes(T_.newHost('B')) && !s.includes(FAILED)) && rooms.every(r => r.count === '2' && r.map === 'map2' && r.members.find(m => m.host)?.id === 'u-B'),
        { seen: seen.map(s => s.filter(x => x.includes('房主'))), rooms: rooms.map(r => ({ count: r.count, map: r.map, host: r.members.find(m => m.host)?.id })) });
      const dNow = { room: await D.room(), seen: await D.seen() };
      check('B11-23 等待中 D 点"离开房间"（按钮可点）：出"已离开房间，留在地图二。…"、回单机、没有"重新加入"；之后的交接不把 D 拉回（仍在单机、没出"B已成为房主。"）',
        leaveBtn && !leaveBtn.disabled && dLeft.seen.includes(T_.left('地图二')) && dLeft.room.count === null && !dLeft.room.buttons.includes('重新加入') && dLeft.map === 'map2' &&
        dNow.room.count === null && !dNow.seen.includes(T_.newHost('B')) && !relay.lobbies.get(lobby)?.members.includes('u-D'),
        { leaveBtn, dLeft: { seen: dLeft.seen.slice(0, 4), count: dLeft.room.count, buttons: dLeft.room.buttons, map: dLeft.map }, dNow: { count: dNow.room.count, seen: dNow.seen } });
    }

    // ═════════════ B11-25 旧房主回来是成员 ═════════════
    {
      await A.roomPanel();
      await A.waitFor(`window.__t.room()?.status === ${JSON.stringify(T_.selfDropped)}`, 8000);
      const ar0 = await A.room();
      for (const p of [B, C]) await p.clearSeen();
      await A.clickBtn('重新加入');
      await all([A, B, C], countIs(3), 10000);
      await sleep(800);
      const ar = await A.room();
      const rejoin = await Promise.all([B, C].map(p => p.sawAny(T_.rejoined('A'))));
      const hosts = await Promise.all([A, B, C].map(async p => (await p.room()).members.find(m => m.host)?.id));
      check('B11-25 A 被移出后回单机、"连接已中断…"、有"重新加入"；点了回房是成员，3 页 3/5、房主仍是 B；B、C 出"A已重新加入房间。"',
        ar0.status === T_.selfDropped && ar0.buttons.includes('重新加入') && ar.count === '3' && ar.members.find(m => m.self)?.host === false && hosts.every(h => h === 'u-B') && rejoin.every(Boolean),
        { a0: { status: ar0.status, buttons: ar0.buttons }, a: ar.members, hosts, rejoin });
    }

    // ═════════════ B11-26 120 秒上限 ═════════════
    {
      const ac = [A, C];
      for (const p of ac) await p.clearSeen();
      const t1 = Date.now();
      relay.silence('B');
      const conf = await firstSeen(ac, T_.migrating, t1, 15000);
      const confAbs = conf.map(s => s === null ? null : t1 + s * 1000);
      const first = Math.min(...confAbs.filter(Boolean));
      await sleep(Math.max(0, first + 110000 - Date.now()));
      const at110 = await Promise.all(ac.map(async p => ({ line: await p.migrating(), failed: await p.sawAny(FAILED) })));
      const failAt = await Promise.all(ac.map(async (p, i) => (await p.waitFor(sawExpr(FAILED), 25000)) ? (Date.now() - confAbs[i]) / 1000 : null));
      await sleep(500);
      const after = await Promise.all(ac.map(async p => { await p.roomPanel(); const r = await p.room(); return { count: r.count, status: r.status, buttons: r.buttons, map: await p.map() }; }));
      check('B11-26 静默新房主 B：A、C 确认失联后 110 秒仍在等（"房主已离开，正在切换房主…"、没有失败）；确认后 119.5—123 秒内出"房主迁移失败，已返回单机。…"，回单机、有"重新加入"、仍在地图二',
        conf.every(s => s !== null) && at110.every(x => x.line === T_.migrating && !x.failed) && failAt.every(s => s !== null && s >= 119.5 && s <= 123) &&
        after.every(x => x.count === null && x.status === FAILED && x.buttons.includes('重新加入') && x.map === 'map2'),
        { confirm: conf.map(round1), at110, failAfterConfirm: failAt.map(round1), after: after.map(x => ({ count: x.count, status: x.status, rejoin: x.buttons.includes('重新加入'), map: x.map })) });
    }

    // ═════════════ B11-27 迁移不改个人资产 ═════════════
    {
      const assets1 = { B: await B.assets(), C: await C.assets() };
      check('B11-27 两次迁移前后 B、C 的鱼数、金币、输入次数都不变', JSON.stringify(assets0) === JSON.stringify(assets1), { before: assets0, after: assets1 });
    }

    // ═════════════ B11-28 没有报错 ═════════════
    check('B11-28 全程各页面控制台没有报错', consoleErrors.length === 0, consoleErrors.slice(0, 5));
    relay.close();
  },
});
