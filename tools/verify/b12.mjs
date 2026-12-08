// B12 解锁后前台验收：node tools/verify/b12.mjs [--release] [输出目录]
// 以测试模式启动 Electron（沿用 b4 的启动和 CDP），用外壳测试入口 window.moyuPc.test.lock(true/false) 模拟锁屏 / 解锁
// （和系统 powerMonitor 的 lock-screen / unlock-screen 走同一个处理函数），读外壳状态核对系统置顶、玩家置顶偏好、后台输入。
// 不发系统键鼠、不锁真实屏幕、不把小窗设成前台：真锁屏、真前台切换只能在真实桌面上做（用例表的 M 项）。
// 用现成的网页包 pc/.web（没有就先 cd pc && npm run build:web）；--release 只为和其他批次的命令一致。
// MOYU_PC_APP=<试玩包里的 桌面摸鱼.exe>：改测打好的包。
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { launch, sleep, PACKED } from './b4.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const out = path.resolve(process.argv.find((a, i) => i >= 2 && !a.startsWith('--')) || path.join(os.tmpdir(), 'moyu-b12'));
fs.mkdirSync(out, { recursive: true });
const PORT = Number(process.env.PLAYTEST_PORT || 9371);

const results = [];
function check(name, pass, detail = '') {
  results.push({ name, pass: !!pass, detail });
  console.log(`${pass ? '✅' : '❌'} ${name}${detail !== '' ? ' — ' + (typeof detail === 'string' ? detail : JSON.stringify(detail)) : ''}`);
}

const tmpData = name => fs.mkdtempSync(path.join(os.tmpdir(), `moyu-b12-${name}-`));
const RESTORE_WAIT = 1900; // 外壳解锁后 1.5 秒放回置顶，留余量

/** 设置面板里"置顶"开关（第 3 个开关）是不是开着；读完关掉面板。 */
async function topmostSwitch(p) {
  await p.btn('更多'); await p.btn('设置');
  const on = await p.ev(`document.querySelectorAll('.setting-row [role=switch]')[2]?.getAttribute('aria-checked')`);
  await p.btn('更多');
  return on;
}

async function clickTopmostSwitch(p) {
  await p.btn('更多'); await p.btn('设置');
  await p.click(await p.T(`center(document.querySelectorAll('.setting-row [role=switch]')[2])`));
  await p.btn('更多');
}

const lock = (p, on) => p.ev(`window.moyuPc.test.lock(${on})`);
const brief = st => ({ topmost: st.topmost, focused: st.focused, lock: st.lock, input: st.input.status, on: st.input.on, capture: st.capture.running });

async function run() {
  // ── 置顶开（默认） ──
  const p = await launch({ userData: tmpData('on'), port: PORT });
  try {
    if (!(await p.waitFor(`window.moyuPc.test.state().then(s => s.topmost === true)`, 8000))) throw new Error('启动后置顶没开');
    const st0 = await p.state();
    const sw0 = await topmostSwitch(p);

    await lock(p, true);
    const st1 = await p.state();
    const sw1 = await topmostSwitch(p);
    check('B12-01 置顶开时锁屏：系统置顶暂时撤掉，玩家的置顶偏好和设置里的开关仍是开',
      st0.topmost === true && st1.topmost === false && st1.lock.locked === true && st1.lock.topmostWanted === true && sw0 === 'true' && sw1 === 'true',
      { before: brief(st0), locked: brief(st1), sw0, sw1 });

    // 锁屏期间页面又同步了一次置顶（例如存档后整页状态重发）：不提前放回
    await p.ev(`window.moyuPc.sync({ topmost: true })`);
    await sleep(200);
    const st2 = await p.state();
    check('B12-03 锁屏期间页面再同步"置顶开"：系统置顶仍撤着，偏好记成开', st2.topmost === false && st2.lock.topmostWanted === true, brief(st2));

    await lock(p, false);
    const st3 = await p.state();
    await sleep(RESTORE_WAIT);
    const st4 = await p.state();
    check('B12-02 解锁：先不放回置顶，约 1.5 秒后放回；小窗不在前台时不做让出（yields 0），也没变成前台',
      st3.topmost === false && st3.lock.locked === false && st4.topmost === true && st4.lock.yields === 0 && st4.focused === false && st3.focused === false,
      { justUnlocked: brief(st3), later: brief(st4) });

    // 重复事件：连着两次锁屏只算一次；没锁时来解锁不动作
    await lock(p, true); await lock(p, true);
    await lock(p, false); await lock(p, false);
    await sleep(RESTORE_WAIT);
    const st5 = await p.state();
    check('B12-04 重复的锁屏 / 解锁事件：各只处理一次，置顶照常放回', st5.lock.locks === 2 && st5.lock.unlocks === 2 && st5.topmost === true, brief(st5));

    check('B12-05 锁屏解锁不改后台输入：开关、状态、采集进程前后一样',
      st0.input.on === st5.input.on && st0.input.status === st5.input.status && st0.capture.running === st5.capture.running && st0.inputFile === st5.inputFile,
      { before: { on: st0.input.on, status: st0.input.status, file: st0.inputFile }, after: { on: st5.input.on, status: st5.input.status, file: st5.inputFile } });

    // 解锁后放回置顶前玩家关了置顶：按玩家最后的选择，不放回
    await lock(p, true);
    await clickTopmostSwitch(p);
    const st6 = await p.state();
    await lock(p, false);
    await sleep(RESTORE_WAIT);
    const st7 = await p.state();
    const sw7 = await topmostSwitch(p);
    check('B12-06 锁屏期间偏好改成关：解锁后不放回置顶，设置里是关', st6.lock.topmostWanted === false && st7.topmost === false && sw7 === 'false',
      { duringLock: brief(st6), after: brief(st7), sw7 });

    // ── 置顶关 ──
    await lock(p, true);
    const st8 = await p.state();
    await lock(p, false);
    await sleep(RESTORE_WAIT);
    const st9 = await p.state();
    check('B12-07 置顶关时锁屏 / 解锁：系统置顶全程是关，偏好仍是关', st8.topmost === false && st9.topmost === false && st9.lock.topmostWanted === false, { locked: brief(st8), after: brief(st9) });

    const errs = p.errors.slice();
    check('B12-09 页面控制台没有报错', errs.length === 0, errs.slice(0, 5));
  } finally {
    await p.kill();
  }
}

// B12-08 静态：锁屏这段只动自己的窗口，不取别的窗口的信息，不写文件、不打日志
function staticChecks() {
  const main = fs.readFileSync(path.join(REPO, 'pc/src/main.js'), 'utf8');
  const seg = /\/\/ ───── 锁屏解锁后的前台[\s\S]*?\/\/ ───── 后台输入/.exec(main)?.[0] || '';
  const code = seg.replace(/\/\/.*$/gm, '');
  const banned = ['getTitle', 'getMediaSourceId', 'desktopCapturer', 'fs.', 'writeFile', 'console.', 'webContents.send', 'spawn', 'process.'].filter(w => code.includes(w));
  const wired = /powerMonitor\.on\('lock-screen', onLock\)/.test(main) && /powerMonitor\.on\('unlock-screen', onUnlock\)/.test(main);
  check('B12-08 锁屏段只操作小窗自己（置顶、blur），不取别的窗口标题 / 程序名，不写文件不打日志；接了系统锁屏 / 解锁事件',
    seg.length > 0 && banned.length === 0 && wired, { found: seg.length > 0, banned, wired });
}

let fatal = null;
try {
  staticChecks();
  if (!PACKED && !fs.existsSync(path.join(REPO, 'pc/.web/wwwroot/index.html'))) throw new Error('没有网页包：先 cd pc && npm run build:web');
  await run();
} catch (e) {
  fatal = String(e?.stack || e);
  console.error('脚本中断：', fatal);
}
const failed = results.filter(r => !r.pass).length;
const file = path.join(out, 'b12-results.json');
fs.writeFileSync(file, JSON.stringify({ time: new Date().toISOString(), passed: results.length - failed, failed, fatal, results }, null, 2));
console.log(`\n${results.length - failed}/${results.length} 通过${fatal ? '（脚本中断）' : ''}；结果 ${file}`);
process.exit(failed || fatal ? 1 : 0);
