# -*- coding: utf-8 -*-
"""CNB 看板 MCP server（stdio）— DSH 工具直调层。

复用 FastAPI app.py 的同源逻辑（读本地快照，零网络/零 CLI），通过
MCP 2024-11-05 协议暴露为 DSH 模型工具：cnb_board_status 等。
启动：python -m cnb_board_api.mcp_server（或 python mcp_server.py）
"""
from __future__ import annotations

import json
import sys
from pathlib import Path
from typing import Any, Callable

import app as board_app  # 同目录复用：_board/_load/REPO 快照

class CnbBoardMcp:
    def __init__(self) -> None:
        self._handlers: dict[str, Callable[[dict[str, Any]], Any]] = {
            "cnb_board": self._board,
            "cnb_board_repo": self._repo,
            "cnb_board_ci": self._ci,
            "cnb_board_issues": self._issues,
            "cnb_board_prs": self._prs,
            "cnb_board_deps": self._deps,
        }

    @staticmethod
    def _ok(value: Any) -> dict[str, Any]:
        return {"content": [{"type": "text", "text": json.dumps(value, ensure_ascii=False, sort_keys=True)}], "structuredContent": value}

    @staticmethod
    def _error(msg: str) -> dict[str, Any]:
        return {"content": [{"type": "text", "text": msg}], "isError": True}

    def _board(self, args: dict[str, Any]) -> Any:
        b = board_app._board()
        # 决策摘要精简：分类计数 + 未就绪 + CI 红
        return {"summary": {
            "total": b["meta"]["total"],
            "categories": [(c["id"], c["count"]) for c in b["categories"]],
            "ready_count": sum(1 for c in b["categories"] for r in c["repos"] if r.get("ready")),
            "not_ready": [r["name"] for c in b["categories"] for r in c["repos"] if not r.get("ready")],
            "ci_red": [r["name"] for c in b["categories"] for r in c["repos"] if r.get("ci") and r["ci"].get("status") != "success"],
        }, "full": b}

    def _repo(self, args: dict[str, Any]) -> Any:
        name = str(args.get("name", ""))
        if not name:
            return self._error("缺少 name")
        b = board_app._board()
        for c in b["categories"]:
            for r in c["repos"]:
                if r["name"] == name:
                    return r
        return self._error(f"仓库 {name} 不存在")

    def _ci(self, args: dict[str, Any]) -> Any:
        return board_app.ci()

    def _issues(self, args: dict[str, Any]) -> Any:
        return board_app.issues()

    def _prs(self, args: dict[str, Any]) -> Any:
        return board_app.prs()

    def _deps(self, args: dict[str, Any]) -> Any:
        return board_app.deps()

    def list_tools(self) -> list[dict[str, Any]]:
        schema = lambda props, req=[]: {"type": "object", "properties": props, "required": req, "additionalProperties": False}
        return [
            {"name": "cnb_board", "description": "CNB 28 仓库看板总览：分类计数/就绪统计/未就绪清单/CI 红灯。决策前先看全局，避免脱节判断。", "inputSchema": schema({})},
            {"name": "cnb_board_repo", "description": "单仓详情：活动/依赖/CI/卡点/就绪度/Issue/PR 列表。", "inputSchema": schema({"name": {"type": "string", "description": "仓库名"}}, ["name"])},
            {"name": "cnb_board_ci", "description": "CI 聚合：绿/红计数 + 每仓最近构建（status/event/分支/时长/日志 URL）。", "inputSchema": schema({})},
            {"name": "cnb_board_issues", "description": "全部 open Issue（含仓名/优先级/更新时间）。", "inputSchema": schema({})},
            {"name": "cnb_board_prs", "description": "全部 open PR（含卡点 mergeable_state/blocked_on/base/head）。", "inputSchema": schema({})},
            {"name": "cnb_board_deps", "description": "依赖图谱（edges + 分组），跨仓开发顺序依据。", "inputSchema": schema({})},
        ]

    def call_tool(self, name: str, arguments: dict[str, Any]) -> dict[str, Any]:
        handler = self._handlers.get(name)
        if handler is None:
            return self._error(f"unknown tool: {name}")
        try:
            return self._ok(handler(arguments))
        except (KeyError, TypeError, ValueError, Exception) as exc:  # noqa: BLE001
            return self._error(str(exc))

    def handle(self, request: dict[str, Any]) -> dict[str, Any] | None:
        rid = request.get("id")
        method = request.get("method")
        if method == "notifications/initialized":
            return None
        if method == "initialize":
            return {"jsonrpc": "2.0", "id": rid, "result": {"protocolVersion": "2024-11-05", "capabilities": {"tools": {"listChanged": False}}, "serverInfo": {"name": "cnb-board-mcp", "version": "1.0.0"}}}
        if method == "tools/list":
            return {"jsonrpc": "2.0", "id": rid, "result": {"tools": self.list_tools()}}
        if method == "tools/call":
            params = request.get("params", {})
            return {"jsonrpc": "2.0", "id": rid, "result": self.call_tool(params.get("name", ""), params.get("arguments", {}))}
        return {"jsonrpc": "2.0", "id": rid, "error": {"code": -32601, "message": f"method not found: {method}"}}


def serve_stdio() -> None:
    server = CnbBoardMcp()
    for line in sys.stdin:
        try:
            request = json.loads(line)
            response = server.handle(request)
            if response is not None:
                print(json.dumps(response, ensure_ascii=False), flush=True)
        except (json.JSONDecodeError, TypeError) as exc:
            print(json.dumps({"jsonrpc": "2.0", "id": None, "error": {"code": -32700, "message": str(exc)}}, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    serve_stdio()
