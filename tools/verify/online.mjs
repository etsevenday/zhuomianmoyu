#!/usr/bin/env node
// 上线后的简单检查（测试用例准则 §4"上线后（部署确认）"）：不跑功能用例，只确认部署。
//
// 用法：
//   node tools/verify/online.mjs [网址] [输出目录]
//   网址默认线上 https://etsevenday.github.io/zhuomianmoyu/ ，自动加 ?dev=1
//
// 查四样：
//   1. 页面构建号里的提交号 = origin/main 上最后一个会触发构建的提交（pages.yml 的 paths-ignore 那几类不算）；
//   2. 小窗加载出来，场景图（webp）请求成功；
//   3. 存档状态是"已保存"；
//   4. 控制台无报错。
// 另外列出 pc-latest 标签指向哪个提交（只报告，不判；PC 包由 CI 跑完 b6 才发布）。
// 先 git fetch origin 再跑。无人值守的 git-watch 推送后用它代替内置浏览器。
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { runBatch } from './cdp.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const git = (...a) => execFileSync('git', a, { cwd: REPO, encoding: 'utf8' }).trim();
// 和 .github/workflows/pages.yml 的 paths-ignore 一致：只改这些的推送不构建
const expected = git('log', '-1', '--format=%h', 'origin/main', '--', '.',
  ':(exclude)doc', ':(exclude)AGENTS.md', ':(exclude)README.md', ':(exclude)CLAUDE.md', ':(exclude).claude', ':(exclude)tools');
let pcLatest = '';
try { pcLatest = git('ls-remote', '--tags', 'origin', 'refs/tags/pc-latest').split(/\s+/)[0].slice(0, 7); } catch { }

await runBatch({
  batch: 'online',
  helpers: '',
  async run({ main, base, check, consoleErrors, setBuild }) {
    const { ev, waitFor } = main;
    await main.send('Page.navigate', { url: base.href });
    const loaded = await waitFor(`!!document.querySelector('.taskbar') && !!(document.querySelector('#pet') || document.querySelector('#avatar'))`, 40000);
    const build = await ev(`document.querySelector('meta[name=app-build]')?.content ?? null`);
    setBuild(build);
    check(`构建号是 origin/main 最后一个代码提交 ${expected}`, !!build && build.includes(expected), { build, expected });
    check('小窗加载出来', loaded);
    const art = await waitFor(`performance.getEntriesByType('resource').some(e => /\\.webp(\\?|$)/.test(e.name) && (e.responseStatus ?? 200) === 200)`, 20000);
    check('场景图（webp）加载成功', art);
    const saved = await waitFor(`document.querySelector('[data-stat=save]')?.innerText.trim() === '已保存'`, 20000);
    check('存档"已保存"', saved, await ev(`document.querySelector('[data-stat=save]')?.innerText.trim() ?? null`));
    await main.shot('online');
    check('控制台无报错', consoleErrors.length === 0, consoleErrors.slice(0, 5));
    console.log(`pc-latest 指向 ${pcLatest || '（取不到）'}${pcLatest && pcLatest === expected ? '，等于本次代码提交' : ''}`);
  },
});
