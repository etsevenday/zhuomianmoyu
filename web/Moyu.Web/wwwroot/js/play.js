// 网页核心循环在浏览器这边的三件事：收工作输入、存玩法档、多标签页只让一个写。
//
// 工作输入（01 §1）：页面里游戏界面以外的真实键盘按下、鼠标点击各算 1 次。
//   - 只认 isTrusted 的事件：页面脚本合成的不算；页面外（别的软件、别的标签页）本来就收不到，也不补。
//   - 键盘：keydown 计 1，自动连发（repeat）不计，松开不计；输入法按真实按键计，composition/input 事件不另计。
//   - 鼠标：一次按下到松开算一次点击（主/中/次键都算），双击是两次；按住移动超过 5 像素就算拖，不计。
//   - 游戏界面（小窗、收起头像、任务栏和桌面上的"桌面摸鱼"入口、开发条）上的操作都是管理操作，不计。
// 玩法档（03 §5）：IndexedDB 一条记录 {revision, json}，整份档案在一个事务里写完才算保存成功；读写失败照实报告。
// 写权（06 §3）：Web Locks 拿到锁的标签页才能计数和交易，别的标签页只读，等锁空出来再接手。
window.moyuPlay = (() => {
  const DB_NAME = 'zhuomianmoyu-play';
  const STORE = 'profile';
  const KEY = 'main';
  const LOCK = 'zhuomianmoyu-writer';
  const DRAG_THRESHOLD = 5;
  const GAME_UI = '#pet, #avatar, .dev-strip, [data-game-ui]';

  let dotnet = null;
  let press = null;
  let failSaves = false;
  let frozen = false; // 开发入口写入存档夹具后、刷新前：不再存，免得把夹具盖掉
  let acts = 0;

  // PC 版窗口里收到的键鼠都是对小窗的操作，这里一律不算；别的程序里的输入由外壳的后台输入转来（B5，见 init）
  const isGame = el => !!window.moyuPc || !!(el && el.closest && el.closest(GAME_UI));

  function work() {
    if (!dotnet) return;
    dotnet.invokeMethodAsync('OnWorkInput').then(clip => { if (clip) act(clip); }).catch(() => { });
  }

  // 角色的短动作：每次重新播放，高频时互相打断，停下就停，不排队补播（02 §2）。
  // clip：lift 提竿；miss 到随机节点判了没出鱼的落空（B14，终姿停约 2 秒，js/rig.js 里提竿不打断落空和钓中）
  function act(clip = 'lift') {
    acts++;
    const pet = document.getElementById('pet');
    if (pet) pet.dataset.acts = String(acts);
    replay(document.querySelector('#pet svg.scene g.bear[data-hit="character"]'));
    window.moyuRig?.play('self', clip === 'miss' ? 'miss' : 'lift');
  }

  function replay(bear) {
    if (!bear) return;
    bear.classList.remove('act');
    void bear.getBoundingClientRect();
    bear.classList.add('act');
  }

  // 好友收获的提示音（同图房间 01 §4.6）：一声短促的两音，克制。静音、收起由 .NET 判定后才调用。
  // 占位音色，等正式音效替换。浏览器没给声音权限（页面还没被点过）时静默失败。
  let audio = null;
  let chimes = 0;
  function chime() {
    chimes++;
    try {
      audio = audio || new AudioContext();
      const t = audio.currentTime;
      [[880, 0], [1175, 0.09]].forEach(([freq, at]) => {
        const osc = audio.createOscillator();
        const gain = audio.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq;
        gain.gain.setValueAtTime(0.0001, t + at);
        gain.gain.exponentialRampToValueAtTime(0.06, t + at + 0.02);
        gain.gain.exponentialRampToValueAtTime(0.0001, t + at + 0.25);
        osc.connect(gain).connect(audio.destination);
        osc.start(t + at);
        osc.stop(t + at + 0.3);
      });
    } catch { }
  }

  function onKeyDown(e) {
    if (!e.isTrusted || e.repeat || isGame(e.target)) return;
    work();
  }

  function onPointerDown(e) {
    if (!e.isTrusted) return;
    press = { id: e.pointerId, x: e.clientX, y: e.clientY, game: isGame(e.target), moved: false };
  }

  function onPointerMove(e) {
    if (press && e.pointerId === press.id && Math.hypot(e.clientX - press.x, e.clientY - press.y) > DRAG_THRESHOLD) press.moved = true;
  }

  function onPointerUp(e) {
    if (!e.isTrusted || !press || e.pointerId !== press.id) return;
    const p = press;
    press = null;
    if (p.game || p.moved || isGame(e.target)) return;
    work();
  }

  // ---- IndexedDB ----

  function openDb() {
    return new Promise((ok, bad) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => ok(req.result);
      req.onerror = () => bad(req.error);
      req.onblocked = () => bad(new Error('数据库被占用'));
    });
  }

  async function load() {
    try {
      const db = await openDb();
      try {
        const rec = await new Promise((ok, bad) => {
          const req = db.transaction(STORE, 'readonly').objectStore(STORE).get(KEY);
          req.onsuccess = () => ok(req.result);
          req.onerror = () => bad(req.error);
        });
        if (rec === undefined) return { status: 'none' };
        if (!rec || typeof rec.json !== 'string' || typeof rec.revision !== 'number') return { status: 'error', message: '存档格式不对' };
        return { status: 'ok', json: rec.json, revision: rec.revision };
      } finally { db.close(); }
    } catch (err) {
      return { status: 'error', message: String(err && err.message || err) };
    }
  }

  // 只有记录里的修订号还是 baseRevision 时才写（别的标签页写过就拒绝），事务 complete 才算成功
  async function save(json, baseRevision) {
    if (failSaves) return { ok: false, message: '模拟保存失败' };
    if (frozen) return { ok: false, message: '正在写入存档夹具' };
    try {
      const db = await openDb();
      try {
        return await new Promise((ok) => {
          const tx = db.transaction(STORE, 'readwrite');
          const store = tx.objectStore(STORE);
          let result = { ok: true };
          const get = store.get(KEY);
          get.onsuccess = () => {
            const cur = get.result;
            const curRev = cur && typeof cur.revision === 'number' ? cur.revision : 0;
            if (cur !== undefined && curRev !== baseRevision) {
              result = { ok: false, message: '存档已被别处改过' };
              tx.abort();
              return;
            }
            store.put({ revision: baseRevision + 1, json }, KEY);
          };
          tx.oncomplete = () => ok(result);
          tx.onabort = () => ok(result.ok ? { ok: false, message: String(tx.error && tx.error.message || '保存中断') } : result);
          tx.onerror = () => { };
        });
      } finally { db.close(); }
    } catch (err) {
      return { ok: false, message: String(err && err.message || err) };
    }
  }

  // ---- 写权 ----

  // 立刻拿得到锁返回 true；拿不到返回 false，并在后台排队，轮到时通知 .NET 接手（接手前重新读档）
  function acquireWriter() {
    if (!navigator.locks) return Promise.resolve(true);
    return new Promise(resolve => {
      navigator.locks.request(LOCK, { ifAvailable: true }, lock => {
        if (!lock) {
          resolve(false);
          navigator.locks.request(LOCK, () => {
            dotnet?.invokeMethodAsync('OnWriterGranted');
            return new Promise(() => { });
          });
          return;
        }
        resolve(true);
        return new Promise(() => { }); // 页面在就一直拿着
      });
    });
  }

  return {
    init(ref) {
      dotnet = ref;
      document.addEventListener('keydown', onKeyDown, true);
      document.addEventListener('pointerdown', onPointerDown, true);
      document.addEventListener('pointermove', onPointerMove, true);
      document.addEventListener('pointerup', onPointerUp, true);
      document.addEventListener('pointercancel', () => { press = null; }, true);
      // PC 版"后台输入"开着时，外壳每收到别的程序里的一次按下或点击就转来一次，和页面里的一样计
      window.moyuPc?.onWork(work);
    },
    load,
    save,
    acquireWriter,
    act,
    friendAct: id => { replay(document.querySelector(`#pet svg.scene g.friend[data-member="${id}"] g.bear`)); window.moyuRig?.play(id, 'lift'); },
    chime,
    now: () => Date.now(),
    // 新档的随机上下文：64 位，十进制字符串交给 .NET（JS 数字装不下 64 位整数）
    newSeed() {
      const a = new Uint32Array(2);
      crypto.getRandomValues(a);
      return ((BigInt(a[0]) << 32n) | BigInt(a[1])).toString();
    },
    // 开发入口（只在 ?dev=1 下由 .NET 打开）：验收脚本和试玩用来构造前置条件
    enableDev(ref) {
      window.moyuDev = {
        injectFish: n => ref.invokeMethodAsync('DevInjectFish', n),
        addCoins: n => ref.invokeMethodAsync('DevAddCoins', n),
        failSaves: on => { failSaves = !!on; return ref.invokeMethodAsync('DevSaveFailureChanged', failSaves); },
        profile: () => ref.invokeMethodAsync('DevProfileJson').then(j => JSON.parse(j)),
        // 手竿计时：把页面看到的"现在"往后拨，再立刻检查一次
        skew: ms => ref.invokeMethodAsync('DevSkew', ms),
        poleTick: () => ref.invokeMethodAsync('DevPoleTick'),
        // 同图房间：把上一条好友收获消息原样重发一次、再发一条旧代次的（模拟网络重复和迟到），返回被接受的条数
        roomReplay: () => ref.invokeMethodAsync('DevRoomReplay'),
        // 同图房间：界面上这时点不到的演示（收起时让好友收获、查看鱼缸时让对方断线或结束模拟）：catch / drop / end
        room: (action, id) => ref.invokeMethodAsync('DevRoom', action, id ?? null),
        // B13：模拟房间加到 n 人（含本人，没房间先建，最多到上限），返回人数
        roomFill: n => ref.invokeMethodAsync('DevRoomFill', n),
        // B13：让某位模拟成员换模式（Lure / Pole / Wade），返回房间结果：Ok / Unchanged（摸鱼被拒）/ Migrating / NotFound
        roomMode: (id, mode) => ref.invokeMethodAsync('DevRoomMode', id, String(mode)),
        // ── B14 角色与外观 ──
        // 直接造外观档：{ own: ['HAT_gold-crane', …] | 'all' | 'none', role, roleChosen, hat, cloth, rod, streak, coins }，返回存成功没有
        wardrobe: spec => ref.invokeMethodAsync('DevWardrobe', JSON.stringify(spec ?? {})),
        // 试穿任意一身（不要求拥有、不存档）：tryOn({ role, hat, cloth, rod })，给的项换、没给的照装备；tryOn() 取消。返回"角色 帽 衣 竿"
        tryOn: (look) => ref.invokeMethodAsync('DevTryOn', look?.role ?? null, look?.hat ?? null, look?.cloth ?? null, look?.rod ?? null),
        // 给模拟成员换一身：roomLook('sim1', { role, hat, cloth, rod })，返回"角色 帽 衣 竿"，没有这个模拟成员返回空串
        roomLook: (id, look) => ref.invokeMethodAsync('DevRoomLook', id, look?.role ?? null, look?.hat ?? null, look?.cloth ?? null, look?.rod ?? null),
        // 让场景里的角色播一个动作（'lift' / 'catch' / 'miss'，不计输入、不动存档）：id 是 g.bear 的 data-actor，本人可写 'self'；返回播了没有
        play: (clip, id = 'self') => window.moyuRig.play(id, clip),
        // 角色渲染的探针：实际画出来的握点、竿柄、竿尖、钓线两端、浮漂、近爪、眼位、坐具、绘制顺序、特效……（见开发记录 B14 §3）
        rig: id => window.moyuRig.probe(id ?? 'self'),
        // 解析一个帽衣状态（不画）：rigResolve('F02', 'gold-hour', 'base') 或用物品 ID，返回状态记录和图地址
        rigResolve: (role, hat, cloth) => window.moyuRig.resolve(role, hat, cloth),
        // 卡住状态文件的加载（只加载基础数据），看角色会不会先被创建：rigHold(true) / rigHold(false)
        rigHold: on => window.moyuRig.hold(on),
        // B13：写入存档夹具再刷新。prefs 是小窗设置（localStorage，PetPrefs 的字段），profile 是玩法档（IndexedDB，moyuDev.profile() 的格式）；
        // 不给的那份不动。写入后本页不再保存，刷新后按夹具载入
        writeSave: async ({ prefs, profile, reload = true } = {}) => {
          frozen = true;
          window.moyuPet.freeze();
          if (prefs !== undefined) {
            try { window.localStorage.setItem('moyu.prefs.v1', prefs === null ? '' : JSON.stringify(prefs)); } catch { }
          }
          if (profile !== undefined) {
            const db = await openDb();
            try {
              await new Promise((ok, bad) => {
                const tx = db.transaction(STORE, 'readwrite');
                const store = tx.objectStore(STORE);
                if (profile === null) store.delete(KEY);
                else store.put({ revision: typeof profile.Revision === 'number' && profile.Revision > 0 ? profile.Revision : 1, json: JSON.stringify(profile) }, KEY);
                tx.oncomplete = ok;
                tx.onabort = () => bad(tx.error);
              });
            } finally { db.close(); }
          }
          if (reload) setTimeout(() => window.location.reload(), 50);
          return true;
        },
      };
    },
    get failingSaves() { return failSaves; },
    // 页面收到并被接受的工作输入次数（小熊动作次数），收起时 #pet 不在也照样记
    get acts() { return acts; },
    // 好友收获提示音响过几次（验收用）
    get chimes() { return chimes; },
  };
})();
