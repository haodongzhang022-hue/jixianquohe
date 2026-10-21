# -*- coding: utf-8 -*-
"""CNB 28 仓库看板 API — FastAPI 服务（AI 高效直连层）。

设计：读本地守护快照（零 CNB CLI 调用、零网络延迟），一次 GET 全量——
让任何 AI（本地/云端）决策前先看全局，杜绝「瞎眼决策者」脱节判断。

端点：
  GET  /api/board            全量看板（分类/依赖拓扑/Issue/PR 卡点/CI 状态/活跃度）
  GET  /api/board/{name}     单仓详情
  GET  /api/ci               CI 聚合快照（绿/红/无记录）
  GET  /api/issues           Issue 汇总（按仓）
  GET  /api/prs              PR 卡点汇总（mergeable_state/blocked_on）
  GET  /api/deps             依赖图谱
  GET  /health               健康检查
启动：python app.py（默认 8031）
"""
from __future__ import annotations

import json
import re
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from fastapi import FastAPI, HTTPException
from fastapi.responses import JSONResponse

ROOT = Path(__file__).resolve().parents[2]   # 仓根（按本文件位置推导，不写死绝对路径）
REG = ROOT / "registry" / "cnb-repos.json"
DEPS = ROOT / "registry" / "deps.json"
STATE = ROOT / ".cloud-sync" / "issue-state.json"
CI = ROOT / ".cloud-sync" / "ci-state.json"

app = FastAPI(title="CNB Board API", version="1.0.0", description="28 仓库状态看板（本地快照直读）")


def _load(p: Path) -> Any:
    try:
        return json.loads(p.read_text(encoding="utf-8").lstrip("\ufeff"))
    except Exception:
        return None


def _activity_of(repo: dict, state: dict) -> dict:
    issues = state.get(repo["name"]) or {}
    prs = state.get(repo["name"] + ":pr") or {}
    has = bool(issues) or bool(prs)
    last = (repo.get("state") or {}).get("last_commit")
    days = -1
    if last:
        try:
            days = int((datetime.now(timezone.utc).timestamp() - datetime.fromisoformat(last.replace("Z", "+00:00")).timestamp()) // 86400)
        except Exception:
            days = -1
    recent = 0 <= days <= 30
    if has:
        return {"active": True, "reason": "有在职 Issue/PR"}
    if recent:
        return {"active": True, "reason": f"{days} 天内有提交"}
    return {"active": False, "reason": f"{days} 天无动静" if days >= 0 else "无提交记录"}


def _pr_row(v: str) -> dict:
    p = str(v).split("|")
    return {"updated_at": p[0] if len(p) > 0 else "", "state": p[1] if len(p) > 1 else "",
            "mergeable_state": p[2] if len(p) > 2 else "", "blocked_on": p[3] if len(p) > 3 else "",
            "base": p[4] if len(p) > 4 else "", "head": p[5] if len(p) > 5 else "",
            "comments": int(p[6]) if len(p) > 6 and p[6].isdigit() else 0}


def _issue_row(k: str, v: str) -> dict:
    m = re.match(r"^#(\d+)(?::(.*))?$", k)
    parts = str(v).split("|")
    return {"number": m.group(1) if m else k, "title": m.group(2) if m and m.group(2) else "",
            "updated_at": parts[0] if parts else "", "priority": parts[2] if len(parts) > 2 else "",
            "comments": int(parts[3]) if len(parts) > 3 and parts[3].isdigit() else 0}


def _board() -> dict:
    reg = _load(REG)
    deps = _load(DEPS)
    state = _load(STATE) or {}
    ci = _load(CI) or {}
    if not reg or not reg.get("repos"):
        raise HTTPException(500, "registry 缺失")
    edges: list[dict] = deps.get("edges", []) if deps else []
    dep_map: dict[str, list[str]] = {}
    dep_by: dict[str, list[str]] = {}
    for e in edges:
        f, t = str(e.get("from", "")), str(e.get("to", ""))
        if f and t:
            dep_map.setdefault(f, []).append(t)
            dep_by.setdefault(t, []).append(f)
    repos = []
    for r in reg["repos"]:
        name = r["name"]
        ci_latest = (ci.get(name) or {}).get("latest")
        issues = [_issue_row(k, v) for k, v in (state.get(name) or {}).items()]
        prs_raw = state.get(name + ":pr") or {}
        prs = []
        for k, v in prs_raw.items():
            m = re.match(r"^PR#(\d+)(?::(.*))?$", k)
            row = {"number": m.group(1) if m else k, "title": m.group(2) if m and m.group(2) else ""}
            row.update(_pr_row(str(v)))
            prs.append(row)
        # 依赖就绪度：依赖仓有未合并 PR 或 CI 非绿 → 标记「先依赖」
        blocked_by = []
        for dep in (dep_map.get(name) or []):
            dep_prs = state.get(dep + ":pr") or {}
            if dep_prs:
                blocked_by.append({"dep": dep, "why": "依赖仓有在职 PR"})
            dep_ci = (ci.get(dep) or {}).get("latest")
            if dep_ci and dep_ci.get("status") != "success":
                blocked_by.append({"dep": dep, "why": "依赖仓 CI 非绿"})
        repos.append({
            "name": name, "path": r.get("path"), "web_url": r.get("web_url"),
            "category": r.get("category"), "parent": r.get("parent"),
            "flags": r.get("flags"), "lang": r.get("lang"), "desc": r.get("desc"),
            "depends_on": dep_map.get(name, []), "dependents": dep_by.get(name, []),
            "activity": _activity_of(r, state),
            "last_commit": (r.get("state") or {}).get("last_commit"),
            "open_issue_count": len(issues), "open_pr_count": len(prs),
            # 口径：ahead/behind 取自 align-audit 正本（ahead=本地领先 / behind=本地落后）。
            # **缺键一律 null（未知），不用 0 兜底** —— 判不出来显示成 0 就是假绿（唯一事实纪律 §2）。
            # align_state 一起透出，调用方据此区分 unknown / aligned / empty_cloud。
            "branch": (r.get("state") or {}).get("branch"), "ahead": (r.get("state") or {}).get("ahead"),
            "behind": (r.get("state") or {}).get("behind"),
            "align_state": (r.get("state") or {}).get("align_state"),
            "ci": ci_latest,
            "blocked_by_deps": blocked_by,
            "ready": not blocked_by,
            "issues": issues, "prs": prs,
        })
    by_cat: dict[str, list[dict]] = {}
    for r in repos:
        by_cat.setdefault(r["category"], []).append(r)
    # 拓扑排序（被依赖者在前）
    def topo(lst: list[dict]) -> list[dict]:
        done: set[str] = set()
        out: list[dict] = []
        def dfs(name: str, stack: set[str]) -> None:
            if name in done or name in stack:
                return
            repo = next((x for x in lst if x["name"] == name), None)
            if not repo:
                return
            stack.add(name)
            for d in repo["depends_on"]:
                dfs(d, stack)
            done.add(name)
            out.append(repo)
            stack.discard(name)
        for r in lst:
            dfs(r["name"], set())
        return out
    cats = []
    for cid in ("self-enhance", "project", "undecided"):
        lst = by_cat.get(cid, [])
        if lst:
            label = {"self-enhance": "自增强", "project": "普通项目", "undecided": "待确认"}[cid]
            cats.append({"id": cid, "label": label, "count": len(lst), "repos": topo(lst)})
    return {
        "ok": True, "generated_at": datetime.now(timezone.utc).isoformat(),
        "meta": {"total": len(repos), "source": "本地快照（守护维护）"},
        "categories": cats, "deps": edges, "groups": (deps or {}).get("groups", {}),
    }


@app.get("/api/board")
def board() -> dict:
    return _board()


@app.get("/api/board/{name}")
def board_one(name: str) -> dict:
    b = _board()
    for c in b["categories"]:
        for r in c["repos"]:
            if r["name"] == name:
                return r
    raise HTTPException(404, f"仓库 {name} 不存在")


@app.get("/api/ci")
def ci() -> dict:
    ci_data = _load(CI) or {}
    green = sum(1 for v in ci_data.values() if (v.get("latest") or {}).get("status") == "success")
    red = sum(1 for v in ci_data.values() if v.get("latest") and (v.get("latest") or {}).get("status") != "success")
    rows = []
    for name, v in sorted(ci_data.items()):
        latest = v.get("latest")
        if latest:
            rows.append({"repo": name, "status": latest.get("status"), "event": latest.get("event"),
                         "source": latest.get("sourceRef"), "target": latest.get("targetRef"),
                         "duration_s": round(latest.get("duration", 0) / 1000, 1),
                         "create_time": latest.get("createTime"), "url": latest.get("url")})
    return {"ok": True, "generated_at": datetime.now(timezone.utc).isoformat(), "green": green, "red": red, "total": len(ci_data), "rows": rows}


@app.get("/api/issues")
def issues() -> dict:
    b = _board()
    out = []
    for c in b["categories"]:
        for r in c["repos"]:
            for i in r["issues"]:
                out.append({"repo": r["name"], **i})
    return {"ok": True, "total": len(out), "items": out}


@app.get("/api/prs")
def prs() -> dict:
    b = _board()
    out = []
    for c in b["categories"]:
        for r in c["repos"]:
            for p in r["prs"]:
                out.append({"repo": r["name"], "web_url": r["web_url"], **p})
    return {"ok": True, "total": len(out), "items": out}


@app.get("/api/deps")
def deps() -> dict:
    d = _load(DEPS) or {}
    return {"ok": True, "edges": d.get("edges", []), "groups": d.get("groups", {})}



def _append_relay_card(task_brief: str, assignee_role: str = "架构·开发", industry: str = "software", priority: str = "P2", note_extra: str = "") -> dict:
    """原子写接力卡（seq+1 → push → tmp+rename）。"""
    rel = ROOT.parent / "dsh-home" / "data" / "relay-cards" / "relay-cards.json"
    if not rel.exists():
        rel = Path("E:/1shuju/dsh-home/data/relay-cards/relay-cards.json")
    j = json.loads(rel.read_text(encoding="utf-8").lstrip("\ufeff"))
    now = datetime.now(timezone.utc).isoformat()
    seq = int(j.get("seq", 0)) + 1
    gid = f"RL-{seq:06d}"
    card = {
        "gid": gid, "task_brief": task_brief, "input_context": {}, "current_progress": "看板派活：待接手",
        "next_step": "按接力卡五要素补齐后执行", "assignee_role": assignee_role, "output_contract": {},
        "industry": industry, "architect_type": "generic", "capabilities_required": [],
        "priority": priority, "note": f"由 CNB 看板 FastAPI 派活创建{note_extra}",
        "status": "open", "createdAt": now, "updatedAt": now,
        "history": [{"at": now, "action": "create", "fields": ["全部"], "to": "open"}],
    }
    j.setdefault("cards", []).append(card)
    j["seq"] = seq
    tmp = str(rel) + ".tmp"
    rel.parent.mkdir(parents=True, exist_ok=True)
    rel.write_text(json.dumps(j, ensure_ascii=False, indent=2), encoding="utf-8")
    rel.with_name(rel.name + ".tmp").write_text(json.dumps(j, ensure_ascii=False, indent=2), encoding="utf-8")
    Path(tmp).unlink(missing_ok=True)
    return {"ok": True, "gid": gid}


from pydantic import BaseModel

class DispatchBody(BaseModel):
    repo: str
    task: str
    assignee_role: str = "架构·开发"
    industry: str = "software"
    priority: str = "P2"
    force: bool = False


@app.post("/api/dispatch")
def dispatch(body: DispatchBody) -> Any:
    """按就绪度派活：依赖未就绪 → 拒绝（force=True 可强制，卡 note 标注）。"""
    board = _board()
    repo = None
    for c in board["categories"]:
        for r in c["repos"]:
            if r["name"] == body.repo:
                repo = r
                break
    if repo is None:
        raise HTTPException(404, f"仓库 {body.repo} 不存在")
    if not repo["ready"] and not body.force:
        return JSONResponse(status_code=422, content={
            "ok": False, "error": "依赖未就绪，先解决依赖再派活（或加 force=true 强制）",
            "blocked_by_deps": repo["blocked_by_deps"], "repo": repo["name"],
        })
    brief = f"[{body.repo}] {body.task}（看板派活）"
    note_extra = "；⚠️ 未就绪强制派活" if (not repo["ready"] and body.force) else ""
    result = _append_relay_card(brief, body.assignee_role, body.industry, body.priority, note_extra)
    if result.get("ok"):
        return JSONResponse(status_code=201, content={**result, "force": not repo["ready"] and body.force})
    raise HTTPException(500, result.get("error", "写卡失败"))


@app.get("/health")
def health() -> dict:
    return {"ok": True, "service": "cnb-board-api", "time": datetime.now(timezone.utc).isoformat()}


if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="127.0.0.1", port=8031, log_level="info")
