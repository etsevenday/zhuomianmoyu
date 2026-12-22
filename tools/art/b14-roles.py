"""B14 角色素材管线：把 V11 包里 G-wardrobe-v7/ 的角色成衣图、鱼竿图、特效贴图转成游戏用的资源和清单。

用法（Python 一律 -I；素材包是不可信数据，只当文本 / 图片读，不执行里面的 JS）：

    python -I tools/art/b14-roles.py build --src <解压目录>/G-wardrobe-v7 --zip <moyu-v11-art-review-2026-12-13.zip> [--v7 <V7 解压目录>/G-wardrobe-v7] [--cache <缓存目录>] [--jobs 20]
    python -I tools/art/b14-roles.py check --src <解压目录>/G-wardrobe-v7 [--v7 ...] [--alpha-all]

build 输出到仓库 web/Moyu.Web/wwwroot/img/art/role/（先清空再写）：
    manifest.json            总清单（固定名，网页带 ?v=<构建号> 取）：来源、编码参数、角色、物品、鱼竿、特效、动作常量
    states/F0x.<哈希>.json   每个角色 961 个帽衣状态的图地址和全部定位数据（按需加载，只取当前角色的）
    F0x/<帽>_<衣>.<哈希>.webp 角色成衣图（空位写 base）
    rod/<主题>.<哈希>.webp    30 根鱼竿
    fx/<名>.<哈希>.webp       特效贴图（原样复制）
    sources.json             逐文件来源记录（游戏不读）
文件名里的 <哈希> 是输出内容 SHA-256 的前 10 位，换图时地址跟着变（B14-94）。

状态解析复现包里的运行逻辑（开发记录 B14 §2 写了每条公式的出处）：
    数据加载顺序：painted-data.js、painted-mixes.js、painted-solo.js、painted-previews.js、painted-eyes.js、painted-feet.js
                  → round-v8/register.js 覆盖 F02 → crane-v9/register.js 覆盖鹤庭羽冠（V11 更新说明、各 register.js）
    每个状态的取图和定位：painted-rig.js 的 character()、paintedAccents()；裸装没有成衣登记的角色退回 roles.js 的整角图。
"""
import argparse
import collections
import hashlib
import io
import json
import math
import os
import re
import shutil
import site
import sys

# Pillow 装在用户目录；-I 模式下要手动加进来（B13 同样做法）。放在模块顶层，多进程子进程也会执行到。
sys.path.append(site.getusersitepackages())
import PIL  # noqa: E402
from PIL import Image, ImageChops, features  # noqa: E402

REPO = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), '..', '..'))
OUT = os.path.join(REPO, 'web', 'Moyu.Web', 'wwwroot', 'img', 'art', 'role')
PARAMS = os.path.join(REPO, 'doc', '策划案', '网页核心循环 v0.1', 'assets', '网页核心循环参数 v0.1.json')
ENCODE = dict(quality=85, alpha_quality=100, method=6)
ENCODE_TEXT = 'webp lossy quality 85, alpha_quality 100 (alpha lossless), method 6; pixel size unchanged; RGBA'
# 公式照抄的运行脚本：清单里记下它们的 SHA-256，换包后哈希变了就要重新核对公式
LOGIC_FILES = ['painted-rig.js', 'role-rig.js', 'roles.js', 'skins-data.js', 'skin-effects.js', 'effects-gold.js',
               'effects-purple.js', 'wardrobe-fit.js', 'round-v8/register.js', 'crane-v9/register.js']

DEC = json.JSONDecoder()


def sha256_bytes(b):
    return hashlib.sha256(b).hexdigest()


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(1 << 20), b''):
            h.update(chunk)
    return h.hexdigest()


def read_text(root, name):
    with open(os.path.join(root, name), encoding='utf-8') as f:
        return f.read()


def literal_after(text, marker, start='{'):
    """取 marker 之后第一个 JSON 字面量（包里这些 .js 的数据部分都是合法 JSON）。"""
    i = text.index(marker) + len(marker)
    j = text.index(start, i)
    value, _ = DEC.raw_decode(text, j)
    return value


def js_number_list(s):
    """把 JS 里 .215 这种写法补成 0.215 再按 JSON 读。"""
    return json.loads(re.sub(r'(?<![\d.])\.(\d)', r'0.\1', s))


def r6(x):
    return round(x, 6)


# ---------------------------------------------------------------- 读包

class Package:
    def __init__(self, root):
        self.root = root
        t = lambda n: read_text(root, n)  # noqa: E731
        self.themes = literal_after(t('skins-data.js'), 'window.wardrobeThemes', '[')
        self.roles = literal_after(t('roles.js'), 'window.wardrobeRoles', '[')
        self.painted = literal_after(t('painted-data.js'), 'window.wardrobePainted')
        self.solos = literal_after(t('painted-solo.js'), 'window.wardrobePaintedSolos')
        self.mixes = literal_after(t('painted-mixes.js'), 'window.wardrobePaintedMixes')
        self.previews = literal_after(t('painted-previews.js'), 'window.wardrobePaintedPreviews')
        self.eyes = literal_after(t('painted-eyes.js'), 'window.wardrobePaintedEyes')
        self.feet = literal_after(t('painted-feet.js'), 'window.wardrobePaintedFeet')
        self.rabbit_v8 = literal_after(t('round-v8/register.js'), 'const art=')
        # round-v8/manifest.json：美术逐张记的校验值和"和其余五只同款中位数"的体量对照（B14-17 用）
        self.rabbit_v8_manifest = {e['file']: e for e in json.loads(t('round-v8/manifest.json'))['entries']}
        crane_text = t('crane-v9/register.js')
        self.crane_v9 = literal_after(crane_text, '})(')
        m = re.search(r"const hat='([\w-]+)'", crane_text)
        self.crane_hat = m.group(1)
        rig = t('painted-rig.js')
        self.pupil_to_grip = {k: float(v) for k, v in re.findall(
            r'(F0\d):\s*([\d.]+)', re.search(r'pupilToGrip\s*=\s*\{(.*?)\}', rig).group(1))}
        acc = re.search(r'const tailHidden = (\[.*?\]);\s*const closedHead = (\[.*?\]);\s*const clearTips = (\[.*?\]);', rig, re.S)
        self.tail_hidden, self.closed_head, self.clear_tips = (json.loads(acc.group(i)) for i in (1, 2, 3))
        self.tail_roles = re.findall(r'role\.id === "(F0\d)"', re.search(r'const tail = (.*?);', rig).group(1))
        dh = re.search(r'Math\.max\((\d+), Math\.min\((\d+), (\d+) \* \(1 \+ ([\d.]+)\*\(ratio-1\)\)\)\)', rig)
        self.dh_min, self.dh_max, self.dh_base, self.dh_gain = (float(dh.group(i)) for i in (1, 2, 3, 4))
        fit = t('wardrobe-fit.js')
        self.fit = {}
        for rid, brim, waist in re.findall(
                r'(F0\d):\s*\{\s*brim:\s*(\[\[.*?\]\]),.*?waist:\s*(\[\[.*?\]\])', fit, re.S):
            self.fit[rid] = {'brim': js_number_list(brim), 'waist': js_number_list(waist)}
        self.logic_sha = {n: sha256_bytes(open(os.path.join(root, n), 'rb').read()) for n in LOGIC_FILES}
        self.theme_ids = [th['id'] for th in self.themes]
        self.theme = {th['id']: th for th in self.themes}
        self.role = {r['id']: r for r in self.roles}
        self.apply_registers()

    def apply_registers(self):
        """按 V11 的加载顺序覆盖：先 round-v8/register.js，再 crane-v9/register.js。逻辑照抄两个 register.js。"""
        P, S, M, V = self.painted, self.solos, self.mixes, self.previews
        self.overrides = {}
        for code, p in self.rabbit_v8.items():
            hat, body = code.split('_')
            if hat == body:
                P.setdefault(hat, {})['F02'] = p
            else:
                seen = False
                for group in (S, M, V):
                    target = group.get(hat, {}).get(body)
                    if target and target.get('F02'):
                        target['F02'] = p
                        seen = True
                if not seen:
                    group = S if (not hat or hat == 'base' or body == 'base') else M
                    group.setdefault(hat, {}).setdefault(body, {})['F02'] = p
            self.overrides[('F02', hat, body)] = 'round-v8/register.js'
        hat = self.crane_hat
        for key, item in self.crane_v9.items():
            role, b = key.split('_')
            if b == hat:
                P[hat][role] = item
            else:
                table = S if b == 'base' else M
                table.setdefault(hat, {}).setdefault(b, {})[role] = item
                for cat in (V, M, S):
                    if cat.get(hat, {}).get(b, {}).get(role):
                        cat[hat][b][role] = item
            if role == 'F02':
                self.rabbit_v8[hat + '_' + b] = item
            self.overrides[(role, hat, b)] = 'crane-v9/register.js'


# ---------------------------------------------------------------- 状态解析（复现 painted-rig.js）

def painted_accents(pkg, role, pivots, hat, body):
    """painted-rig.js paintedAccents()：成衣图没给 accents 时，把 roles.js 的耳尖 / 脚蹼摆动区按眼距和眼到握点的距离换算过来。"""
    rid = role['id']
    if rid == 'F01':
        return [{**foot, 'direction': -1 if i else 1, 'delay': i * 42, 'lift': 1.1, 'catch': 2.4}
                for i, foot in enumerate(pivots['feet'])]
    tail = rid in pkg.tail_roles
    if tail and body in pkg.tail_hidden:
        return []
    if not tail and hat and (hat in pkg.closed_head or (rid != 'F02' and hat not in pkg.clear_tips)):
        return []
    src = role['pivots']
    mid = lambda p, i: (p['eyes'][0][i] + p['eyes'][1][i]) / 2  # noqa: E731
    sx = (pivots['eyes'][1][0] - pivots['eyes'][0][0]) / (src['eyes'][1][0] - src['eyes'][0][0])
    sy = (pivots['grip'][1] - mid(pivots, 1)) / (src['grip'][1] - mid(src, 1))
    out = []
    for a in role['accents']:
        x, y = a['center']
        v = pivots['ground'][1] + (y - src['ground'][1]) * sy if tail else mid(pivots, 1) + (y - mid(src, 1)) * sy
        out.append({**a, 'center': [r6(mid(pivots, 0) + (x - mid(src, 0)) * sx), r6(v)],
                    'radius': [r6(a['radius'][0] * sx), r6(a['radius'][1] * sy)],
                    'lift': r6(a['lift'] * .60), 'catch': r6(a['catch'] * .67)})
    return out


def grip_edge(gx, gy):
    """painted-rig.js：成衣图没描近爪轮廓时，按握点画的默认近爪多边形。"""
    return [[0, gy - .094], [gx - .075, gy - .094], [gx - .029, gy - .052], [gx + .007, gy - .018],
            [gx + .009, gy + .018], [gx - .018, gy + .045], [gx - .075, gy + .080], [0, gy + .080]]


SEAT_FITS = ('seat',)


def resolve(pkg, rid, hat, body):
    """返回 (登记记录 art 或 None, 来源说明)。hat/body 用 '' 表示空位，和 painted-rig 的入参一样。"""
    role = pkg.role[rid]
    bare = not hat and not body
    if bare and rid not in pkg.painted.get('base', {}):
        return None, 'roles.js'
    theme = 'base' if bare else (hat if hat and hat == body else None)
    hk, bk = hat or 'base', body or 'base'
    solo = not hat or not body
    if theme:
        approved, table = pkg.painted.get(theme, {}).get(rid), 'wardrobePainted'
    else:
        approved, table = None, None
        if solo and pkg.solos.get(hk, {}).get(bk, {}).get(rid):
            approved, table = pkg.solos[hk][bk][rid], 'wardrobePaintedSolos'
        elif pkg.mixes.get(hk, {}).get(bk, {}).get(rid):
            approved, table = pkg.mixes[hk][bk][rid], 'wardrobePaintedMixes'
    art = approved
    if not art and not theme and pkg.previews.get(hk, {}).get(bk, {}).get(rid):
        art, table = pkg.previews[hk][bk][rid], 'wardrobePaintedPreviews'
    _ = role
    return art, table


def state_record(pkg, rid, hat, body, image_size):
    """算出一个状态的最终定位数据。image_size(path) -> (w, h) 读真实像素尺寸。"""
    role = pkg.role[rid]
    hk, bk = hat or 'base', body or 'base'
    art, table = resolve(pkg, rid, hat, body)
    kind = 'bare' if not hat and not body else 'outfit' if hat == body else 'hat-only' if not body else \
        'body-only' if not hat else 'mix'
    derived = []
    if art is None and table == 'roles.js':
        # 裸装且没有成衣登记：painted-rig 原样返回 roles.js 的角色（整角图 + 体框裁切，眼睛由程序画）
        path = role['file']
        w, h = image_size(path)
        b = role['body']
        piv = role['pivots']
        rec = {
            'painted': False, 'kind': kind, 'src': path, 'layer': 'actors', 'table': 'roles.js',
            'size': [w, h], 'crop': [b['x'], b['y'], b['width'], b['height']],
            'ground': piv['ground'], 'grip': piv['grip'], 'eyes': piv['eyes'], 'eyePatches': [],
            'nearPaw': piv['nearPaw'], 'feet': piv.get('feet', []), 'accents': role.get('accents', []),
            'displayHeight': role.get('displayHeight', 177), 'widthCap': 246,
        }
        if role.get('eyeStyle'):
            rec['eyeStyle'] = role['eyeStyle']
        if 'displayHeight' not in role:
            derived.append('displayHeight=177(role-rig 缺省)')
        rec['mounted'] = False
        rec['derived'] = derived
        return rec
    if art is None:
        return None
    theme = 'base' if kind == 'bare' else (hat if kind == 'outfit' else None)
    path = art.get('file') or f'painted/{theme}/{rid}.png'
    w, h = image_size(path)
    eye_patches = pkg.eyes.get(path) or art.get('eyePaint') or []
    if pkg.eyes.get(path):
        derived.append('eyePatches←painted-eyes.js')
    if art.get('eyes') and len(art['eyes']) == 2:
        eyes = art['eyes']
    elif eye_patches:
        eyes = [[r6((x + ew / 2) / w), r6((y + eh / 2) / h)] for x, y, ew, eh, *_ in eye_patches]
        derived.append('eyes←eyePatches 中心')
    else:
        eyes = art.get('eyes') or [[.48, .36], [.72, .35]]
        derived.append('eyes←缺省')
    gx, gy = art['grip']
    if art.get('nearPaw') is not None:
        near = art['nearPaw']
    else:
        near = [[r6(x), r6(y)] for x, y in grip_edge(gx, gy)]
        derived.append('nearPaw←gripEdge')
    feet = art.get('feet') or pkg.feet.get(path) or []
    if not art.get('feet') and pkg.feet.get(path):
        derived.append('feet←painted-feet.js')
    pivots = {'ground': art['ground'], 'grip': art['grip'],
              'eyes': [eyes[0], eyes[0]] if len(eyes) == 1 else eyes, 'nearPaw': near, 'feet': feet}
    eye_y = sum(p[1] for p in pivots['eyes']) / len(pivots['eyes'])
    ratio = pkg.pupil_to_grip[rid] / max(.14, gy - eye_y) if eye_patches else 1
    dh = max(pkg.dh_min, min(pkg.dh_max, pkg.dh_base * (1 + pkg.dh_gain * (ratio - 1))))
    if path.startswith('painted-round/'):
        display = min(258, art.get('displayHeight', dh))
    else:
        display = art.get('displayHeight', dh)
    if 'displayHeight' not in art:
        derived.append('displayHeight←眼到握点公式')
    if art.get('accents') is not None:
        accents = art['accents']
    elif eye_patches:
        accents = painted_accents(pkg, role, pivots, hat, body)
        derived.append('accents←paintedAccents')
    else:
        accents = []
    body_fit = pkg.theme[body]['props']['clothes'].get('fit') if body else None
    mounted = body_fit in SEAT_FITS or body == 'purple-firefly' or 'fixedBelow' in art
    rec = {
        'painted': True, 'kind': kind, 'src': path, 'layer': path.split('/')[0], 'table': table,
        'size': [w, h], 'crop': [0, 0, w, h],
        'ground': art['ground'], 'grip': art['grip'], 'eyes': pivots['eyes'], 'eyePatches': eye_patches,
        'nearPaw': near, 'feet': feet, 'accents': accents,
        'displayHeight': r6(display), 'widthCap': 260,
        'mounted': mounted,
    }
    if 'fixedBelow' in art:
        rec['fixedBelow'] = art['fixedBelow']
    if mounted:
        rec['seatLine'] = r6(art['fixedBelow'] if 'fixedBelow' in art else min(.91, gy + .097))
    for k in ('hatAnchor', 'clothesAnchor', 'visualSource'):
        if k in art:
            rec[k] = art[k]
    if art.get('width') and (art['width'], art.get('height')) != (w, h):
        rec['registeredSize'] = [art['width'], art.get('height')]
    peer = pkg.rabbit_v8_manifest.get(path)
    if peer:
        # 美术在四人参考钓位（0.99 倍）量的可见高度、面积，以及和其余五只同款中位数的比
        rec['peer'] = {k: peer[k] for k in ('visibleHeight', 'area', 'heightToPeerMedian', 'areaToPeerMedian', 'groundGap') if k in peer}
    rec['derived'] = derived
    _ = (hk, bk)
    return rec


def all_states(pkg, image_size):
    keys = ['base'] + pkg.theme_ids
    out = {}
    for r in pkg.roles:
        rid = r['id']
        states = {}
        for hk in keys:
            for bk in keys:
                hat = '' if hk == 'base' else hk
                body = '' if bk == 'base' else bk
                states[f'{hk}_{bk}'] = state_record(pkg, rid, hat, body, image_size)
        out[rid] = states
    return out


# ---------------------------------------------------------------- 编码

def encode_one(job):
    """转一张图：有损 WebP q85、透明通道无损、像素尺寸不变。返回编码结果和自检数据。有缓存时直接用缓存。"""
    src, cache = job
    data = open(src, 'rb').read()
    ssha = sha256_bytes(data)
    if cache:
        cpath = os.path.join(cache, ssha + '.webp')
        mpath = os.path.join(cache, ssha + '.json')
        if os.path.exists(cpath) and os.path.exists(mpath):
            meta = json.load(open(mpath, encoding='utf-8'))
            if meta.get('encode') == ENCODE_TEXT:
                meta['src'] = src
                return meta
    im = Image.open(io.BytesIO(data))
    im.load()
    rgba = im.convert('RGBA')
    buf = io.BytesIO()
    rgba.save(buf, 'WEBP', **ENCODE)
    out = buf.getvalue()
    dec = Image.open(io.BytesIO(out))
    dec.load()
    dec = dec.convert('RGBA')
    a0, a1 = rgba.getchannel('A'), dec.getchannel('A')
    alpha_exact = dec.size == rgba.size and ImageChops.difference(a0, a1).getbbox() is None
    mask = a0.point(lambda a: 255 if a > 0 else 0)
    hist = ImageChops.difference(rgba.convert('RGB'), dec.convert('RGB')).histogram(mask=mask)
    n = sum(hist[0:256])
    sse = sum((i % 256) ** 2 * c for i, c in enumerate(hist))
    psnr = 99.0 if sse == 0 or n == 0 else 10 * math.log10(255 ** 2 / (sse / (3 * n)))
    meta = {'srcSha256': ssha, 'srcBytes': len(data), 'srcFormat': im.format, 'srcMode': im.mode,
            'width': rgba.width, 'height': rgba.height, 'sha256': sha256_bytes(out), 'bytes': len(out),
            'alphaExact': alpha_exact, 'rgbPsnrDbAlphaGt0': round(psnr, 2), 'encode': ENCODE_TEXT}
    if cache:
        with open(cpath, 'wb') as f:
            f.write(out)
        with open(mpath, 'w', encoding='utf-8') as f:
            json.dump(meta, f)
    meta['src'] = src
    meta['_data'] = out if not cache else None
    return meta


def encoded_bytes(meta, cache):
    if meta.get('_data') is not None:
        return meta['_data']
    return open(os.path.join(cache, meta['srcSha256'] + '.webp'), 'rb').read()


# ---------------------------------------------------------------- 特效数据（从 skin-effects.js 取数据部分）

def effect_data(pkg):
    t = read_text(pkg.root, 'skin-effects.js')
    palettes = {k: [a, b, c] for k, a, b, c in re.findall(
        r'"([\w-]+)":\["(#\w+)","(#\w+)","(#\w+)"\]', re.search(r'const palettes = \{(.*?)\};', t, re.S).group(1))}
    slot_delay = {k: int(v) for k, v in re.findall(r'(\w+):(\d+)', re.search(r'const slotDelay=\{(.*?)\}', t).group(1))}
    lift_length = int(re.search(r'const liftLength=(\d+)', t).group(1))
    lags = re.search(r'\["hat","hat",(\d+)\],\["clothes","body",(\d+)\],\["rod","rod",(\d+)\]', t)
    idle_lag = {'hat': int(lags.group(1)), 'clothes': int(lags.group(2)), 'rod': int(lags.group(3))}
    sheets = {}
    for m in re.finditer(r'loadSheet\("([\w-]+)","([^"]+)",\[(.*?)\]\s*(?:,(\d+),(\d+))?\)', t, re.S):
        name, names, bounds = m.group(1), m.group(2).split(' '), json.loads('[' + m.group(3) + ']')
        sheets[name] = {'tiles': dict(zip(names, bounds)), 'proofWidth': int(m.group(4) or 800),
                        'alphaFloor': int(m.group(5) or 0), 'src': f'effects-art/{name}.webp'}
    gold_lift = re.search(r'const lift = water \? \(time-(\d+)\)/(\d+) : time/(\d+);', read_text(pkg.root, 'effects-gold.js'))
    return {'palettes': palettes, 'slotDelay': slot_delay, 'liftLength': lift_length, 'idleLag': idle_lag,
            'sheets': sheets,
            'goldLift': {'waterStart': int(gold_lift.group(1)), 'waterSpan': int(gold_lift.group(2)),
                         'tipSpan': int(gold_lift.group(3))}}


def lift_duration(fx, hat, clothes, rod):
    """skin-effects.js duration()：装了竿 = water 延迟 + 2100；只有衣 = body 延迟 + 2100；只有帽 = 2100；都没有 = 0。"""
    d, L = fx['slotDelay'], fx['liftLength']
    return d['water'] + L if rod else d['body'] + L if clothes else L if hat else 0


# 每套特效的逻辑要点和源码位置（行号按 V11 包 2026-12-13 的文件）。给网页子代理移植时对照。
EFFECT_NOTES = {
    'gold-sun': ('effects-gold.js L73-110；skin-effects.js haloParticles L48-76；role-rig.js angelCirclet/flexCirclet L288-340、updateEquipmentMotion L926-951',
                 '帽：实体翼环上金粒子聚散（haloParticles 24 粒，4150ms 一轮），翼片按 5700ms 周期偶尔轻颤（改的是角色贴图本身）；衣：叶片绕根座远近错落；竿：枝叶随翻面明灭；提竿竿尖、浮标落叶'),
    'gold-crane': ('effects-gold.js L111-146', '帽：羽冠受风；衣：圆台两侧放纸鹤；竿尖、浮标花瓣 shower，提竿后一只纸鹤从浮标旁滑过'),
    'gold-whale': ('effects-gold.js L147-201；role-rig.js L927、L1043（竿装鲸背时不画水波）', '蓝鲸在浮舱背面游弋，提竿后从水面跃出；盔边、浮舱、竿身分散冒泡，在各自高度破开（bounce 光斑对 gold-whale 跳过粒子）'),
    'gold-hour': ('effects-gold.js L202-257', '大小齿轮成对转动、沙漏随节拍翻面，常驻时钟 time/5300 统一节拍（帽 +.43、竿 +.56 错拍）；提竿时浮标上方再显一枚沙漏'),
    'gold-wish': ('effects-gold.js L258-289', '花瓣翻飞，暖色柿灯沿衣襟与花枝上飘，各自摇摆幅度不同；提竿另有一段（L272 起）'),
    'gold-koi': ('effects-gold.js L290-327', '小鲤自衣袖游出；提竿后一尾锦鲤沿弧线从浮标上方跃过，鳞片 shower'),
    'purple-kite': ('effects-purple.js kites L66-102、streamers L43-65', '四色拼布纸鸢从背架与竿身升起，转向时两条尾带依次弯曲，水边暖光；风叶散落'),
    'purple-moth': ('effects-purple.js moths L103-163', '杏粉圆翼蝴蝶从衣侧和竿梢先后升起，两翼错时开合（wing/thorax 贴图），拍翅后滑翔；羽毛散落'),
    'purple-ink': ('effects-purple.js steel L164-250', '面罩蓄光，细蓝紫电弧分三跳沿竿递进（逐帧程序画线，不盖竿身），竿尖短分叉与余光，最后浮标回应；bounce 对 purple-ink 跳过粒子'),
    'purple-quartz': ('effects-purple.js prism L251-281、quartz L282-326', '无叶托的双尖紫晶沿竿依次折光（程序画六棱晶体，切面明暗随旋转变），碎晶飘散'),
    'purple-firefly': ('effects-purple.js market L327-389', '衣角与水边萤光缓缓明灭，竿梢升起一盏暖黄提灯（lamp 贴图）'),
    'purple-aurora': ('effects-purple.js northernLights L390-458、flake L459-465、polar L466-490', '青紫光雾在竿梢上方分段浮现、亮处断开、光粒随风散去（逐帧程序画）；冰蓝雪花六枝'),
}


# ---------------------------------------------------------------- build

def build(args):
    pkg = Package(args.src)
    sizes = {}

    def image_size(path):
        if path not in sizes:
            with Image.open(os.path.join(pkg.root, path)) as im:
                sizes[path] = im.size
        return sizes[path]

    states = all_states(pkg, image_size)
    missing = [(rid, k) for rid, st in states.items() for k, v in st.items() if v is None]
    if missing:
        sys.exit(f'有 {len(missing)} 个状态解析不到图：{missing[:10]}')

    params = json.load(open(PARAMS, encoding='utf-8'))
    unlockables = params['skins']['unlockables']
    cat_slot = {'HAT': 'hat', 'CLOTH': 'clothes', 'ROD': 'rod'}
    for u in unlockables:
        th = pkg.theme.get(u['theme_id'])
        if not th or th['tier'] != u['tier'] or u['id'] != f"{u['category']}_{u['theme_id']}":
            sys.exit(f'参数 JSON 和包里的主题对不上：{u}')

    # 要转的源文件
    jobs = sorted({rec['src'] for st in states.values() for rec in st.values()})
    rod_src = {tid: pkg.theme[tid]['props']['rod']['file'] for tid in pkg.theme_ids}
    jobs += sorted(set(rod_src.values()))
    cache = args.cache
    if cache:
        os.makedirs(cache, exist_ok=True)
    print(f'要转 {len(jobs)} 张图（角色 {len(jobs) - len(set(rod_src.values()))}、竿 {len(set(rod_src.values()))}）……', flush=True)
    import multiprocessing
    results = {}
    with multiprocessing.Pool(args.jobs) as pool:
        for i, meta in enumerate(pool.imap_unordered(encode_one, [(os.path.join(pkg.root, j), cache) for j in jobs], chunksize=4)):
            rel = os.path.relpath(meta['src'], pkg.root).replace('\\', '/')
            results[rel] = meta
            if (i + 1) % 250 == 0:
                print(f'  {i + 1}/{len(jobs)}', flush=True)
    bad = [k for k, m in results.items() if not m['alphaExact']]
    if bad:
        sys.exit(f'{len(bad)} 张图透明通道没有原样保留：{bad[:5]}')

    if os.path.exists(OUT):
        shutil.rmtree(OUT)
    os.makedirs(OUT)
    written = {}

    def put(rel, data):
        path = os.path.join(OUT, rel)
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, 'wb') as f:
            f.write(data)
        written[rel] = len(data)

    sources = []
    role_index = []
    for rid, st in states.items():
        role = pkg.role[rid]
        img_bytes = 0
        for key, rec in st.items():
            meta = results[rec['src']]
            name = f"{rid}/{key}.{meta['sha256'][:10]}.webp"
            put(name, encoded_bytes(meta, cache))
            img_bytes += meta['bytes']
            rec['file'] = name
            if [meta['width'], meta['height']] != rec['size']:
                sys.exit(f'尺寸变了：{rec["src"]}')
            sources.append({'file': name, 'bytes': meta['bytes'], 'sha256': meta['sha256'],
                            'rgbPsnrDbAlphaGt0': meta['rgbPsnrDbAlphaGt0'],
                            'src': 'G-wardrobe-v7/' + rec['src'], 'srcBytes': meta['srcBytes'], 'srcSha256': meta['srcSha256']})
        ordered = {}
        for key, rec in st.items():
            ordered[key] = {'file': rec.pop('file'), **rec}
        doc = {'schema': 1, 'role': rid, 'keyFormat': '<hat>_<body>，空位 base；hat/body 是美术主题 ID',
               'states': ordered}
        data = json.dumps(doc, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
        sname = f'states/{rid}.{sha256_bytes(data)[:10]}.json'
        put(sname, data)
        layers = collections.Counter(rec['layer'] for rec in st.values())
        role_index.append({
            'id': rid, 'artName': role['name'], 'species': role['species'], 'states': sname,
            'stateCount': len(st), 'stateBytes': len(data), 'imageBytes': img_bytes, 'layers': dict(layers),
            'fit': pkg.fit[rid], 'pupilToGrip': pkg.pupil_to_grip[rid],
            'rolePivots': role['pivots'], 'roleAccents': role.get('accents', []),
            'eyeStyle': role.get('eyeStyle'),
        })

    rods = {}
    for tid in pkg.theme_ids:
        prop = pkg.theme[tid]['props']['rod']
        meta = results[prop['file']]
        name = f"rod/{tid}.{meta['sha256'][:10]}.webp"
        put(name, encoded_bytes(meta, cache))
        rods[tid] = {'id': f'ROD_{tid}', 'file': name, 'size': [meta['width'], meta['height']],
                     'grip': prop['grip'], 'tip': prop['tip'], 'kind': prop['kind'], 'material': prop.get('material'),
                     'reach': prop.get('reach', 1), 'reachDefault': 'reach' not in prop}
        if (prop['width'], prop['height']) != (meta['width'], meta['height']):
            rods[tid]['registeredSize'] = [prop['width'], prop['height']]
        sources.append({'file': name, 'bytes': meta['bytes'], 'sha256': meta['sha256'],
                        'rgbPsnrDbAlphaGt0': meta['rgbPsnrDbAlphaGt0'],
                        'src': 'G-wardrobe-v7/' + prop['file'], 'srcBytes': meta['srcBytes'], 'srcSha256': meta['srcSha256']})

    fx = effect_data(pkg)
    for name, sheet in fx['sheets'].items():
        data = open(os.path.join(pkg.root, sheet['src']), 'rb').read()
        out = f'fx/{name}.{sha256_bytes(data)[:10]}.webp'
        put(out, data)
        with Image.open(io.BytesIO(data)) as im:
            sheet['size'] = list(im.size)
        sheet['file'] = out
        sources.append({'file': out, 'bytes': len(data), 'sha256': sha256_bytes(data), 'encode': 'copied unchanged',
                        'src': 'G-wardrobe-v7/' + sheet.pop('src'), 'srcBytes': len(data), 'srcSha256': sha256_bytes(data)})
    sets = []
    for tid in pkg.theme_ids:
        th = pkg.theme[tid]
        if not th.get('effect'):
            continue
        gold = th['tier'] == 'gold'
        where, notes = EFFECT_NOTES[tid]
        sets.append({
            'id': tid, 'tier': th['tier'], 'artName': th['name'], 'effectName': th['effect'].get('name'),
            'palette': fx['palettes'][tid],
            'idle': ['hat', 'body', 'rod'] if gold else [],
            'lift': ['tip', 'water'] if gold else ['hat', 'body', 'rod', 'tip', 'water'],
            'liftDurationMs': {'full': lift_duration(fx, 1, 1, 1), 'hatOnly': lift_duration(fx, 1, 0, 0),
                               'clothesOnly': lift_duration(fx, 0, 1, 0), 'rodOnly': lift_duration(fx, 0, 0, 1),
                               'hatAndClothes': lift_duration(fx, 1, 1, 0)},
            'logic': notes, 'source': where,
        })

    items = []
    for u in unlockables:
        slot = cat_slot[u['category']]
        th = pkg.theme[u['theme_id']]
        items.append({'id': u['id'], 'slot': slot, 'theme': u['theme_id'], 'tier': u['tier'],
                      'artName': th['parts'][['hat', 'clothes', 'rod'].index(slot)],
                      'fit': th['props'][slot].get('fit'),
                      'effect': th['effect'].get('name') if th.get('effect') else None})

    rig = read_text(pkg.root, 'role-rig.js')
    clips = {m.group(1): int(m.group(2)) for m in re.finditer(r'(\w+): \{\s*name: "\w+",\s*duration: (\d+)', rig)}
    miss = re.search(r'const missSeat = \{\s*at: (\d+),\s*hold: (\d+)', rig)
    clips['miss'] = 1160 + int(miss.group(2))

    zip_info = None
    if args.zip:
        zip_info = {'name': os.path.basename(args.zip), 'bytes': os.path.getsize(args.zip), 'sha256': sha256_file(args.zip)}
    total_images = sum(v for k, v in written.items() if k.endswith('.webp'))
    manifest = {
        'schema': 1, 'batch': 'B14', 'generated': args.date,
        'source': {
            'package': zip_info, 'root': 'G-wardrobe-v7/',
            'loadOrder': ['painted-data.js', 'painted-mixes.js', 'painted-solo.js', 'painted-previews.js',
                          'painted-eyes.js', 'painted-feet.js', 'round-v8/register.js', 'crane-v9/register.js'],
            'logicFiles': pkg.logic_sha,
            # 不进游戏的目录（旧糯耳、评审页、制作源）只在开发记录里列，清单里不写它们的路径，免得 B14-02 在包里搜到
            'notUsed': '见开发记录 B14 §2',
        },
        'tool': {'script': 'tools/art/b14-roles.py', 'encoder': f"Pillow {PIL.__version__}, libwebp {features.version('webp')}",
                 'encode': ENCODE_TEXT, 'fx': 'effects-art sheets copied unchanged'},
        'paths': '所有 file 相对本清单所在目录 img/art/role/；文件名里的 10 位是内容 SHA-256 前缀',
        'coords': {
            'normalized': 'ground/grip/eyes/nearPaw/feet/accents/hatAnchor/clothesAnchor/seatLine 是 0..1，相对 crop 区域（painted 状态 crop=整张图）',
            'eyePatches': '[x,y,w,h,sx,sy,pad,ink]：原图像素坐标（转换后像素尺寸不变）。x,y,w,h 是瞳孔块，sx,sy 是取毛色盖眼的同尺寸源块，pad 是眼线到块边距，ink 是闭眼线色（role-rig.js paintedExpression L782-825）',
            'scale': 'role-rig.js L852：s=min(widthCap/crop.w, displayHeight/crop.h)，显示宽高=crop×s（设计像素）；脚点 ground 对齐钓位脚点',
            'rodSkin': 'rods[].grip/tip 是竿图像素；把图上 grip→握点、tip→程序算的竿尖（role-rig.js drawRodSkin L525-537、rodGeometry L473-488：竿尖=握点+rodScale×reach×(197 沿竿方向, 42×flex 法向)）',
            'drawOrder': '接触阴影 → 水波 → (无近爪的成衣才先画竿) → 角色 → 竿 → 近爪（按 nearPaw 多边形裁出同一张变形后的角色图盖在竿柄上）→ 钓线 → 浮标/钩（role-rig.js draw L964-1121）',
            'mounted': 'mounted=true 的状态（坐具：衣装 fit=seat 的世界树/鹤庭/鲸背、萤市提灯 purple-firefly、或带 fixedBelow）身体不整体倾斜，seatLine 以下固定不动（role-rig.js L977-988、seatedShape L344-354）',
        },
        'roles': role_index,
        'slots': {'keys': ['base'] + pkg.theme_ids, 'empty': 'base'},
        'items': items,
        'defaults': {
            'BASE_HAT': '帽位空：状态键里 hat=base', 'BASE_CLOTH': '衣位空：状态键里 body=base',
            'BASE_ROD': {'procedural': True, 'note': '没有竿图：role-rig.js drawRod L502-523 程序画的竿（柄 -18..20 宽 11.6/7.2 色 #795c49，绕线轮 point(22,7.6) 半径 5.4 色 #d0a66f，竿身三次贝塞尔 point(14)→point(65)→point(143,-15×flex)→竿尖，宽 6.7/3.35 色 #b8926d，描边 #362b26）'},
            'bareWithoutPaintedBase': '只有 F02 有成衣登记的裸装；其余五只的 base_base 是 roles.js 的整角图（painted=false，按 crop 裁，眼睛按 eyes 程序画，F06 eyeStyle=half-lidded）',
        },
        'rods': rods,
        'motion': {'clipsMs': clips, 'missHoldMs': int(miss.group(2)), 'missSeatAtMs': int(miss.group(1)),
                   'source': 'role-rig.js clips L27-79'},
        'effects': {
            'sheets': fx['sheets'], 'palettes': fx['palettes'], 'slotDelayMs': fx['slotDelay'],
            'liftLengthMs': fx['liftLength'], 'idleLagMs': fx['idleLag'], 'goldLift': fx['goldLift'],
            'anchors': '特效锚点（role-rig.js L989-1016）：hat=hatAnchor（缺省按 fit.brim 中点）、body=clothesAnchor（缺省按衣型）、grip、tip、water、head、hip（fit.waist）；gold-sun 帽另有 haloLeft/Right/Crown/Base',
            'duration': 'skin-effects.js duration L277-279：装了特效竿 = slotDelay.water + liftLength；只有衣 = slotDelay.body + liftLength；只有帽 = liftLength',
            'sets': sets,
            'code': {'skin-effects.js': pkg.logic_sha['skin-effects.js'], 'effects-gold.js': pkg.logic_sha['effects-gold.js'],
                     'effects-purple.js': pkg.logic_sha['effects-purple.js']},
        },
        'totals': {'files': len(written), 'bytes': sum(written.values()), 'imageBytes': total_images,
                   'roleImages': sum(1 for k in written if re.match(r'F0\d/', k)), 'rodImages': len(rods),
                   'fxSheets': len(fx['sheets'])},
    }
    put('sources.json', json.dumps({'schema': 1, 'files': sorted(sources, key=lambda s: s['file'])},
                                   ensure_ascii=False, indent=1).encode('utf-8'))
    manifest['totals']['files'] = len(written) + 1
    data = json.dumps(manifest, ensure_ascii=False, indent=1).encode('utf-8')
    manifest['totals']['bytes'] = sum(written.values()) + len(data)
    data = json.dumps(manifest, ensure_ascii=False, indent=1).encode('utf-8')
    put('manifest.json', data)
    print(f"完成：{len(written)} 个文件，{sum(written.values()) / 1048576:.1f} MB（图 {total_images / 1048576:.1f} MB）")


# ---------------------------------------------------------------- check

def check(args):
    """静态自检：B14-01、02（静态部分）、03（静态部分）、08、S2（静态部分），外加 B14-13 坐具名单、B14-17 显示高度、B14-21 时长。"""
    results = []

    def ok(name, cond, detail=''):
        results.append((name, bool(cond), detail))
        print(('通过 ' if cond else '失败 ') + name + ('：' + detail if detail else ''))

    man = json.load(open(os.path.join(OUT, 'manifest.json'), encoding='utf-8'))
    states = {r['id']: json.load(open(os.path.join(OUT, r['states']), encoding='utf-8'))['states'] for r in man['roles']}
    keys = man['slots']['keys']
    themes = keys[1:]
    pkg = Package(args.src) if args.src else None

    # B14-01
    f02 = states['F02']
    layers = collections.Counter(v['layer'] for v in f02.values())
    kinds = collections.Counter(v['kind'] for v in f02.values())
    crane_keys = {k for k in f02 if k.startswith('gold-crane_')}
    ok('B14-01 F02 恰好 961 个状态、键唯一', len(f02) == 961 and len(set(f02)) == 961 and
       set(f02) == {f'{h}_{b}' for h in keys for b in keys}, f'{len(f02)} 个')
    ok('B14-01 F02 图都来自 round-v8 / crane-v9（羽冠 31 个在 crane-v9）',
       all(v['layer'] == ('crane-v9' if k in crane_keys else 'round-v8') for k, v in f02.items()), str(dict(layers)))
    ok('B14-01 F02 构成 裸装 1、整套 30、单件 60、跨套 870',
       (kinds['bare'], kinds['outfit'], kinds['hat-only'] + kinds['body-only'], kinds['mix']) == (1, 30, 60, 870), str(dict(kinds)))
    f02_src = [v['src'] for v in f02.values()]
    ok('B14-01 F02 961 个源文件互不相同', len(set(f02_src)) == 961)
    if pkg:
        ok('B14-01 F02 每个状态的图等于 register.js 的登记（round-v8 覆盖后再被 crane-v9 覆盖）',
           all(f02[k]['src'] == pkg.rabbit_v8[k]['file'] for k in f02), f'{len(pkg.rabbit_v8)} 条登记')
        man8 = pkg.rabbit_v8_manifest
        bad8 = [f for f, e in man8.items() if sha256_file(os.path.join(args.src, f)) != e['sha256']]
        ok('B14-01 round-v8 的 961 张源图和 round-v8/manifest.json 的 SHA-256 逐张一致', len(man8) == 961 and not bad8,
           f'{len(man8)} 条，不一致 {len(bad8)}')
        ratios = [e['heightToPeerMedian'] for e in man8.values()]
        print(f'  信息：round-v8/manifest.json heightToPeerMedian 范围 {min(ratios):.4f}—{max(ratios):.4f}，'
              f"base_base {man8['round-v8/art/base_base.webp']['heightToPeerMedian']}")

    # B14-08
    crane = [(rid, k, v) for rid, st in states.items() for k, v in st.items() if k.startswith('gold-crane_')]
    ok('B14-08 戴鹤庭羽冠的状态共 186 个且图都在 crane-v9', len(crane) == 186 and all(v['layer'] == 'crane-v9' for *_, v in crane),
       f"{len(crane)} 个，其中 F02 {sum(1 for r, *_ in crane if r == 'F02')} 个")
    if pkg:
        ok('B14-08 和 crane-v9/register.js 逐条一致',
           all(states[r][k]['src'] == pkg.crane_v9[f"{r}_{k.split('_', 1)[1]}"]['file'] for r, k, _ in crane))
    crane_files = [n for n in os.listdir(os.path.join(args.src, 'crane-v9', 'art'))] if args.src else []
    if crane_files:
        ok('B14-08 crane-v9/art 的 186 张图全部用上', {f'crane-v9/art/{n}' for n in crane_files} == {v['src'] for *_, v in crane},
           f'{len(crane_files)} 张')

    # B14-03 静态部分
    total = sum(len(st) for st in states.values())
    exists = all(os.path.exists(os.path.join(OUT, v['file'])) for st in states.values() for v in st.values())
    ok('B14-03 6 角色 × 961 = 5,766 个状态都对上存在的文件', total == 5766 and exists and all(len(st) == 961 for st in states.values()), f'{total} 个')

    def four(v):
        return (len(v['eyes']) == 2 and all(len(p) == 2 for p in v['eyes']) and len(v['grip']) == 2 and
                len(v['ground']) == 2 and len(v['nearPaw']) >= 3 and isinstance(v['displayHeight'], (int, float)))
    lack = [(r, k) for r, st in states.items() for k, v in st.items() if not four(v)]
    ok('B14-03 每个状态带齐眼位、握点、脚位（落地点）、近爪轮廓，且有显示高度', not lack, f'缺 {len(lack)} 个 {lack[:5]}')
    no_patch = collections.Counter(r for r, st in states.items() for v in st.values() if v['painted'] and not v['eyePatches'])
    ok('B14-03 成衣图状态都带眼部修补区域（眨眼用）', not no_patch, str(dict(no_patch)))
    no_feet = collections.Counter(r for r, st in states.items() for v in st.values() if not v['feet'])
    print('  信息：feet（脚趾翘起用的脚掌椭圆）为空的状态数（不影响落地点）：', dict(no_feet))
    derived = collections.Counter(d.split('←')[0] for st in states.values() for v in st.values() for d in v['derived'])
    print('  信息：脚本按包里公式算出（不是登记值）的字段次数：', dict(derived))
    # 解码抽查 / 全量：尺寸不变
    sample = [v for st in states.values() for v in st.values()]
    if not args.alpha_all:
        sample = sample[::23]
    bad = []
    for v in sample:
        with Image.open(os.path.join(OUT, v['file'])) as im:
            if list(im.size) != v['size'] or im.format != 'WEBP':
                bad.append(v['file'])
    ok(f'B14-03 解码 {len(sample)} 张：都是 WebP 且像素尺寸等于清单（= 源图）', not bad, str(bad[:3]))

    # B14-02 / S2 静态部分：输出里没有旧兔子、painted-round、评审页和制作源
    hits = []
    for dirpath, _, files in os.walk(OUT):
        for n in files:
            p = os.path.join(dirpath, n)
            rel = os.path.relpath(p, OUT).replace('\\', '/')
            if n.endswith('.html') or n.endswith('.js') or 'art-direction' in rel:
                hits.append(rel)
            if n.endswith('.json'):
                text = open(p, encoding='utf-8').read()
                for needle in ('actors/F02-rabbit', 'painted-round/', 'rabbit-review', 'art-direction/', 'mix-repairs/',
                               'mix-checks/', 'motion-checks/', 'sheets-current/'):
                    if needle in text:
                        hits.append(f'{rel}: {needle}')
    ok('B14-02 / B14-S2 输出里 0 处 actors/F02-rabbit、painted-round/、评审页、制作源', not hits, str(hits[:5]))
    size = sum(os.path.getsize(os.path.join(d, n)) for d, _, fs in os.walk(OUT) for n in fs)
    nfiles = sum(len(fs) for _, _, fs in os.walk(OUT))
    ok('B14-S2 记下大小', True, f'{nfiles} 个文件，{size} 字节（{size / 1048576:.1f} MB）')

    # V7 对照：非 F02、非羽冠的状态应和 V7 outfits.json 的文件一致
    if args.v7:
        outfits = json.load(open(os.path.join(args.v7, 'outfits.json'), encoding='utf-8'))
        diff = []
        for o in outfits:
            if o['role'] == 'F02' or o['hat'] == 'gold-crane':
                continue
            v = states[o['role']][f"{o['hat']}_{o['clothes']}"]
            if v['src'] != o['file']:
                diff.append((o['role'], o['hat'], o['clothes'], o['file'], v['src']))
        ok('对照 V7 outfits.json：其余 4,620 个状态的取图一致', not diff and len(outfits) == 5766, f'不一致 {len(diff)} {diff[:3]}')

    # B14-17：裸装显示高度
    bare = {r: st['base_base'] for r, st in states.items()}
    shown = {}
    for r, v in bare.items():
        cw, chh = v['crop'][2], v['crop'][3]
        s = min(v['widthCap'] / cw, v['displayHeight'] / chh)
        with Image.open(os.path.join(OUT, v['file'])) as im:
            a = im.convert('RGBA').getchannel('A').crop((v['crop'][0], v['crop'][1], v['crop'][0] + cw, v['crop'][1] + chh))
            box = a.point(lambda x: 255 if x > 100 else 0).getbbox()
        shown[r] = {'displayHeight': v['displayHeight'], 'shownHeight': round(chh * s, 2),
                    'visibleHeight': round((box[3] - box[1]) * s, 2), 'scale': round(s, 5)}
    others = sorted(shown[r]['visibleHeight'] for r in shown if r != 'F02')
    med = others[len(others) // 2]
    ratio = shown['F02']['visibleHeight'] / med
    print('  B14-17 裸装：', json.dumps(shown, ensure_ascii=False))
    ok('B14-17 糯耳裸装可见高度 / 其余五只中位数 在 round-v8 说明的 93.8%—106.9% 内', .938 <= ratio <= 1.069,
       f'{ratio:.3f}（糯耳 {shown["F02"]["visibleHeight"]}，五只 {others}）')

    # B14-13 坐具名单
    mounted = collections.defaultdict(collections.Counter)
    for r, st in states.items():
        for k, v in st.items():
            if v['mounted']:
                h, b = k.split('_')
                why = 'seat' if b in ('gold-sun', 'gold-crane', 'gold-whale') else 'firefly' if b == 'purple-firefly' else 'fixedBelow'
                mounted[why][b] += 1
    print('  B14-13 坐具（mounted）按衣装：', json.dumps({k: dict(v) for k, v in mounted.items()}, ensure_ascii=False))

    # B14-21 时长
    for s in man['effects']['sets']:
        print(f"  B14-21 {s['id']}：{s['liftDurationMs']}")
    json.dump({'results': results, 'bareHeights': shown, 'mounted': {k: dict(v) for k, v in mounted.items()}},
              open(args.report, 'w', encoding='utf-8'), ensure_ascii=False, indent=1) if args.report else None
    failed = [r for r in results if not r[1]]
    print(f'{len(results) - len(failed)}/{len(results)} 通过')
    return 1 if failed else 0


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest='cmd', required=True)
    b = sub.add_parser('build')
    b.add_argument('--src', required=True, help='V11 包解压后的 G-wardrobe-v7 目录')
    b.add_argument('--zip', help='V11 包 zip（记录大小和 SHA-256）')
    b.add_argument('--cache', help='编码缓存目录（按源图 SHA-256 存，重跑时省时间）')
    b.add_argument('--jobs', type=int, default=max(1, (os.cpu_count() or 2) - 2))
    b.add_argument('--date', default='2026-12-18')
    c = sub.add_parser('check')
    c.add_argument('--src', help='V11 包解压后的 G-wardrobe-v7 目录（和登记逐条对照）')
    c.add_argument('--v7', help='V7 包解压后的 G-wardrobe-v7 目录（和 outfits.json 对照）')
    c.add_argument('--alpha-all', action='store_true', help='解码全部 5,766 张（默认每 23 张抽 1 张）')
    c.add_argument('--report', help='把结果另存成 JSON')
    args = ap.parse_args()
    if args.cmd == 'build':
        build(args)
    else:
        sys.exit(check(args))


if __name__ == '__main__':
    main()
