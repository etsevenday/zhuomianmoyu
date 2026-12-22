"""/git-watch 的预检：没有要处理的新提交时，不必让模型加载技能、逐条跑 git。

2026-12-21 从《适者生存》的同名脚本搬来，逻辑不变（文中 11 月的日期是那边定规则的时间）。

用法：
  python tools/git-watch-precheck.py          # 打印一段结论，首行以 IDLE / WORK / ERROR 开头
  python tools/git-watch-precheck.py --hook   # 作 UserPromptSubmit hook：只管带 [git-watch-scheduled] 的提示词

检查顺序与 git-watch 技能 §1 一致（只读，不加锁、不改状态文件）：
  1. 状态文件 .git/claude-git-watch.json 里 runningSince 非空、且心跳（heartbeat，缺省用 runningSince）
     不到 1.5 小时 → IDLE（上一轮还在跑；技能每进一个阶段就刷新心跳）；
     但锁里记了 sessionId、而那个会话的记录文件（主会话和子代理的 jsonl）已 45 分钟没写入，
     就当上一轮已卡住（撞用量上限等），不等心跳过期（2026-11-11 起：后台心跳脚本会在会话停住后照样续锁）
  2. git fetch origin；origin/main 等于 notifiedHead → IDLE（已通知过用户，等处理）
  3. lastSeen..origin/main 里作者不是 etsevenday 的提交为空，且队列（queue.batches）里没有可开工的 pending 批次 → IDLE；
     waiting 批次（开工前问题已发给策划）只挡排在它后面的 pending 批次；pending 批次写了 dependsOn 的，
     只看它列出的批次做完没有（2026-11-11 起；此前是有 waiting 批次就整个队列暂停）；
     blocksQueue 为 false 的 waiting 批次（只答了一部分的 A 批）不挡 pending 批次；
     minor 批次（次要问题攒批）满足开批条件时算 pending（技能 §2.3 第 8 条）；
     锁已失效却还有 running 批次（上一轮中途停下）也算 WORK，交技能接手
  4. 否则 WORK，附新提交列表、队列剩余批次与本地未推送/未提交情况，交给技能继续处理
fetch 失败等异常一律 ERROR，hook 模式下不拦截，照常交给模型处理。

hook 模式：IDLE 时输出 {"decision":"block"} 拦下提示词，模型不启动；WORK 时把结论作为附加上下文
交给模型，技能第 1 节的检测就不用再跑一遍。每次结论追加到 .git/claude-git-watch.log（留最近 200 行）。
"""

import json
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
STATE = ROOT / ".git" / "claude-git-watch.json"
LOG = ROOT / ".git" / "claude-git-watch.log"
MARKER = "[git-watch-scheduled]"
OWN_AUTHOR = "etsevenday"
LOCK_HOURS = 1.5  # 心跳超过这么久没刷新，才当上一轮已经死掉（2026-11-11 由 4 改，B40 那轮卡住白等 3 小时）
TRANSCRIPT_IDLE_MINUTES = 45  # 上一轮会话记录这么久没写入，就当它已卡住（心跳脚本照样续锁也不算数）
PROJECTS = Path.home() / ".claude" / "projects"
MINOR_COUNT = 8  # 次要攒批：已答满这么多条就开批
MINOR_DAYS = 2   # 或最早一条答复等了这么多天


def git(*args, timeout=60):
    r = subprocess.run(["git", *args], cwd=ROOT, capture_output=True, text=True,
                       encoding="utf-8", errors="replace", timeout=timeout)
    if r.returncode != 0:
        raise RuntimeError(f"git {' '.join(args)} 失败：{r.stderr.strip()}")
    return r.stdout


def hours_since(stamp):
    t = datetime.fromisoformat(stamp.replace("Z", "+00:00"))
    if t.tzinfo is None:
        t = t.astimezone()
    return (datetime.now(timezone.utc) - t).total_seconds() / 3600


def transcript_idle_minutes(session_id):
    """会话记录（主会话 jsonl 及其目录下子代理记录等）最后一次写入距今多少分钟；找不到返回 None。"""
    if not session_id:
        return None
    files = []
    for main in PROJECTS.glob(f"*/{session_id}.jsonl"):
        files.append(main)
        sub = main.with_suffix("")
        if sub.is_dir():
            files += [f for f in sub.rglob("*") if f.is_file()]
    if not files:
        return None
    latest = max(f.stat().st_mtime for f in files)
    return (datetime.now().timestamp() - latest) / 60


def minor_ready(batch, idle):
    """次要攒批是否该开批，返回原因或空串（技能 §2.3 第 8 条）。"""
    answered = batch.get("answered") or {}
    if not answered:
        return ""
    if len(answered) >= MINOR_COUNT:
        return f"已答 {len(answered)} 条"
    if idle:
        return "队列已空"
    try:
        oldest = min(datetime.fromisoformat(d).replace(tzinfo=None) for d in answered.values())
    except ValueError:
        return "答复日期写坏了，交技能核对"
    if (datetime.now() - oldest).days >= MINOR_DAYS:
        return f"最早答复 {oldest:%m-%d} 已满 {MINOR_DAYS} 天"
    return ""


def can_start(batch, index, batches):
    """pending 批次现在能不能开工（技能 §0 dependsOn）。

    没写 dependsOn：排在它前面的批次里有挡队列的 waiting 就不能开（保守，等同"依赖前面所有批次"）。
    写了 dependsOn（可为空数组）：只要列出的批次都已完成（done 的批次已移出状态文件）就能开。
    """
    deps = batch.get("dependsOn")
    if deps is None:
        return not any(b.get("status") == "waiting" and b.get("blocksQueue", True)
                       for b in batches[:index])
    return not any(b.get("id") in deps and b.get("status") != "done" for b in batches)


def check():
    """返回 (状态, 说明)，状态为 IDLE / WORK / ERROR。"""
    try:
        state = json.loads(STATE.read_text(encoding="utf-8")) if STATE.exists() else {}
    except (OSError, ValueError) as e:
        return "ERROR", f"状态文件读不了：{e}"

    notes = []
    since = state.get("runningSince")
    if since:
        beat = state.get("heartbeat") or since
        try:
            alive = hours_since(beat) < LOCK_HOURS
        except ValueError:
            alive = False  # 时间写坏了按无锁处理，交给技能
        idle = transcript_idle_minutes(state.get("sessionId"))
        if alive and idle is not None and idle >= TRANSCRIPT_IDLE_MINUTES:
            alive = False
            notes.append(f"上一轮 {state.get('runId')} 心跳 {beat} 还新，但会话 {state.get('sessionId')} "
                         f"的记录已 {idle:.0f} 分钟没写入，当作已卡住，本轮接手（技能 §1 换自己的 runId 占锁）。")
        if alive:
            return "IDLE", f"上一轮还在跑（runId {state.get('runId')}，心跳 {beat}）"

    batches = (state.get("queue") or {}).get("batches") or []
    pending = [b for b in batches if b.get("status") == "pending"]
    blocked = [b for b in batches if b.get("status") == "blocked"]
    waiting = [b for b in batches if b.get("status") == "waiting"]
    # blocksQueue: false = 只答了一部分的 A 批，自己等答完，不挡别的批次（技能 §2.3 第 6 条）
    blocking = [b for b in waiting if b.get("blocksQueue", True)]
    running = [b for b in batches if b.get("status") == "running"]
    # 等待中的批次只挡排在它后面的批次；写了 dependsOn 的批次只看它列出的批次（技能 §0）
    ready = [b for i, b in enumerate(batches) if b.get("status") == "pending" and can_start(b, i, batches)]
    stuck = [b for b in pending if b not in ready]
    for b in batches:
        if b.get("status") != "minor":
            continue
        why = minor_ready(b, idle=not (pending or running or blocking))
        if why and not blocking:  # 攒批不写依赖，有挡队列的等待批次就不开
            ready.insert(0, {**b, "title": f"{b.get('title', '')}（攒批开批：{why}，改 pending 排最前）"})

    try:
        git("fetch", "origin", "--quiet", timeout=90)
        head = git("rev-parse", "origin/main").strip()
        if state.get("notifiedHead") and head.startswith(state["notifiedHead"]):
            return "IDLE", f"origin/main {head[:7]} 已通知过用户，等用户处理或策划再推"

        last = state.get("lastSeen")
        if not last:
            return "WORK", "状态文件没有 lastSeen，需按技能确定从哪开始"
        log = git("log", "--format=%h\x1f%an\x1f%ad\x1f%s", "--date=format:%m-%d %H:%M",
                  f"{last}..origin/main")
        new = [l.split("\x1f") for l in log.splitlines() if l]
        theirs = [c for c in new if c[1] != OWN_AUTHOR]
        if not theirs and blocking and not ready and not running:
            ids = "；".join(f"{b.get('id', '?')} {'、'.join(b.get('questions') or [])}" for b in blocking)
            return "IDLE", f"等策划答复（{ids}），开发暂停（origin/main {head[:7]}）"
        if not theirs and not ready and not running:
            if stuck:
                ids = "、".join(b.get("id", "?") for b in stuck)
                return "IDLE", f"无新提交，{ids} 在等它依赖的批次（origin/main {head[:7]}）"
            if blocked:
                ids = "、".join(b.get("id", "?") for b in blocked)
                return "IDLE", f"无新提交，队列里 {ids} 受阻，等用户处理（origin/main {head[:7]}）"
            return "IDLE", f"无新提交（origin/main {head[:7]}，lastSeen {last[:7]}）"

        unpushed = git("log", "--oneline", "origin/main..HEAD").strip()
        dirty = [l for l in git("status", "--porcelain").splitlines()
                 if l and not l.startswith("??")]
    except (RuntimeError, subprocess.TimeoutExpired, OSError) as e:
        return "ERROR", str(e)

    lines = notes[:]
    if running:
        lines.append("上一轮中途停下的批次（按技能 §1 第 2 步看 commits 判断做到哪）："
                     + "、".join(b.get("id", "?") for b in running))
    if ready:
        lines.append(f"队列还有 {len(ready)} 批可开工（本轮只做第一批）：")
        lines += [f"  {b.get('id', '?')} {b.get('title', '')}" for b in ready]
    if stuck:
        lines.append("还不能开工的 pending 批次（前面有等答复的批次，或依赖的批次没做完）："
                     + "、".join(b.get("id", "?") for b in stuck))
    if theirs:
        lines.append(f"origin/main {head[:7]}，lastSeen {last[:7]}，策划等人的新提交 {len(theirs)} 个"
                     + ("（要并入队列重排）：" if batches else "："))
        lines += [f"  {h} {a} {d} {s}" for h, a, d, s in theirs]
    if waiting:
        lines.append("等策划答复的批次（看新提交答了没有，按技能 §2.3 第 6 条处理）："
                     + "；".join(f"{b.get('id', '?')} {'、'.join(b.get('questions') or [])}" for b in waiting))
    if blocked:
        lines.append("队列里受阻的批次：" + "、".join(b.get("id", "?") for b in blocked))
    if unpushed:
        lines.append("本地有未推送提交：\n  " + unpushed.replace("\n", "\n  "))
    if dirty:
        lines.append("本地有已跟踪文件被改：\n  " + "\n  ".join(dirty))
    if not unpushed and not dirty:
        lines.append("本地干净，可以按技能继续（加锁、拆分/取批、处理）。")
    return "WORK", "\n".join(lines)


def log_result(status, text):
    try:
        old = LOG.read_text(encoding="utf-8").splitlines() if LOG.exists() else []
        stamp = datetime.now().strftime("%Y-%m-%d %H:%M:%S")
        old.append(f"{stamp} {status} {text.splitlines()[0]}")
        LOG.write_text("\n".join(old[-200:]) + "\n", encoding="utf-8")
    except OSError:
        pass


def main():
    if "--hook" not in sys.argv:
        status, text = check()
        sys.stdout.reconfigure(encoding="utf-8")
        print(f"{status} {text}")
        return

    try:
        prompt = json.loads(sys.stdin.buffer.read().decode("utf-8", "replace")).get("prompt", "")
    except ValueError:
        return
    if MARKER not in prompt:
        return

    status, text = check()
    log_result(status, text)
    if status == "IDLE":
        out = {"decision": "block", "reason": f"git-watch 预检：{text}，本轮不启动。"}
    else:
        out = {"hookSpecificOutput": {
            "hookEventName": "UserPromptSubmit",
            "additionalContext": f"git-watch 预检结果（tools/git-watch-precheck.py，刚跑过）：\n{status} {text}",
        }}
    print(json.dumps(out, ensure_ascii=True))


if __name__ == "__main__":
    main()
