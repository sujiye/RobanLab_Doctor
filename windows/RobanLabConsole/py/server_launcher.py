# -*- coding: utf-8 -*-
"""本地 Node 服务启动、停止与仓库路径探测（对应 SwiftUI 版 ServerProcess.swift）。"""
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path
from urllib.parse import urlparse

import requests

APP_NAME = "RobanLab Console"
DATA_APP_NAME = "RobanLab Doctor"  # 与 Electron 版共用报告/知识库工作区


def appdata_dir():
    base = os.environ.get("APPDATA") or os.path.expanduser("~")
    return Path(base) / APP_NAME


def settings_file():
    return appdata_dir() / "settings.json"


def workspace_dir():
    override = os.environ.get("ROBAN_NATIVE_WORKSPACE")
    if override:
        return Path(override)
    base = os.environ.get("APPDATA") or os.path.expanduser("~")
    return Path(base) / DATA_APP_NAME / "workspace"


def _is_repo(path):
    try:
        return path is not None and (Path(path) / "client" / "server.js").is_file()
    except Exception:
        return False


def bundled_backend():
    candidates = []
    meipass = getattr(sys, "_MEIPASS", None)
    if meipass:
        candidates.append(Path(meipass) / "backend")
        candidates.append(Path(meipass).parent / "backend")
    exe_dir = Path(sys.executable).resolve().parent
    candidates.append(exe_dir / "backend")
    candidates.append(exe_dir / "_internal" / "backend")
    candidates.append(exe_dir.parent / "backend")
    here = Path(__file__).resolve()
    candidates.append(here.parents[1] / "backend")
    for c in candidates:
        if _is_repo(c):
            return c
    return None


def resolve_repo_path(configured=""):
    candidates = []
    if configured:
        candidates.append(Path(configured))
    env_repo = os.environ.get("ROBANLAB_REPO")
    if env_repo:
        candidates.append(Path(env_repo))
    bundled = bundled_backend()
    if bundled:
        candidates.append(bundled)
    for base in (Path(sys.executable).resolve(), Path(__file__).resolve(), Path.cwd().resolve()):
        p = base if base.is_dir() else base.parent
        for _ in range(9):
            candidates.append(p)
            if p.parent == p:
                break
            p = p.parent
    for c in candidates:
        if _is_repo(c):
            return str(Path(c).resolve())
    return None


def find_node():
    env_node = os.environ.get("ROBAN_NODE")
    if env_node and Path(env_node).is_file():
        return str(env_node)
    candidates = []
    exe_dir = Path(sys.executable).resolve().parent
    meipass = getattr(sys, "_MEIPASS", None)
    bases = [exe_dir, exe_dir / "runtime"]
    if meipass:
        bases.extend([Path(meipass), Path(meipass) / "runtime"])
    for b in bases:
        candidates.append(b / "node.exe")
    # 打包版优先使用随程序分发的 node.exe，其次才是系统 PATH
    for c in candidates:
        if c.is_file():
            return str(c)
    which = shutil.which("node")
    if which:
        return which
    for base in (
        os.environ.get("ProgramFiles") and Path(os.environ["ProgramFiles"]) / "nodejs",
        os.environ.get("ProgramFiles(x86)") and Path(os.environ["ProgramFiles(x86)"]) / "nodejs",
        os.environ.get("LOCALAPPDATA") and Path(os.environ["LOCALAPPDATA"]) / "Programs" / "nodejs",
        Path("E:/node"),
    ):
        if base:
            candidates.append(base / "node.exe")
    for c in candidates:
        if c.is_file():
            return str(c)
    return None


def find_git_ssh():
    if os.environ.get("ROBAN_SSH_BIN"):
        return os.environ["ROBAN_SSH_BIN"]
    if os.name != "nt":
        return None
    bases = [
        os.environ.get("ProgramFiles") and Path(os.environ["ProgramFiles"]) / "Git",
        os.environ.get("ProgramFiles(x86)") and Path(os.environ["ProgramFiles(x86)"]) / "Git",
        os.environ.get("LOCALAPPDATA") and Path(os.environ["LOCALAPPDATA"]) / "Programs" / "Git",
    ]
    for b in bases:
        if b:
            cand = b / "usr" / "bin" / "ssh.exe"
            if cand.is_file():
                return str(cand)
    return None


def _copy_tree_missing(src, dst):
    if not src.is_dir():
        return
    dst.mkdir(parents=True, exist_ok=True)
    for root, dirs, files in os.walk(src):
        rel = Path(root).relative_to(src)
        target_dir = dst / rel
        target_dir.mkdir(parents=True, exist_ok=True)
        for f in files:
            s = Path(root) / f
            d = target_dir / f
            if not d.exists():
                try:
                    shutil.copy2(s, d)
                except Exception:
                    pass


def seed_workspace(repo, workspace=None):
    ws = Path(workspace) if workspace else workspace_dir()
    ws.mkdir(parents=True, exist_ok=True)
    for name in ("reports", "calibration", "diagnosis", "kb"):
        _copy_tree_missing(Path(repo) / name, ws / name)
    return ws


class ServerLauncher:
    def __init__(self, log=None):
        self.process = None
        self.log = log or (lambda *a, **k: None)
        self.repo = None
        self.node = None

    def launch(self, repo_path, server_url="http://127.0.0.1:8790"):
        repo = Path(repo_path)
        server_js = repo / "client" / "server.js"
        if not server_js.is_file():
            raise RuntimeError(f"仓库路径下没有 client/server.js：{server_js}")
        node = find_node()
        if not node:
            raise RuntimeError("未找到 node.exe。请安装 Node.js，或设置 ROBAN_NODE 指向 node.exe。")
        parsed = urlparse(server_url)
        port = parsed.port or (443 if parsed.scheme == "https" else 80) or 8790
        env = os.environ.copy()
        env["CLIENT_PORT"] = str(port)
        env["CLIENT_HOST"] = "127.0.0.1"
        ws = seed_workspace(repo)
        env["ROBAN_DATA_DIR"] = str(ws)
        env["ROBAN_KB_DIR"] = str(ws / "kb")
        env["ROBAN_REPORT_DIR"] = str(ws / "reports")
        env["ROBAN_CALIBRATION_DIR"] = str(ws / "calibration")
        env["ROBAN_DIAGNOSIS_DIR"] = str(ws / "diagnosis")
        git_ssh = find_git_ssh()
        if git_ssh:
            env["ROBAN_SSH_BIN"] = git_ssh
        flags = 0
        if os.name == "nt":
            flags = getattr(subprocess, "CREATE_NO_WINDOW", 0)
        self.process = subprocess.Popen(
            [node, "client/server.js"],
            cwd=str(repo),
            env=env,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            creationflags=flags,
        )
        self.repo = str(repo)
        self.node = node
        self.log(f"server launched: node={node} repo={repo} port={port}")
        return self.process

    def stop(self):
        proc = self.process
        self.process = None
        if not proc:
            return
        try:
            if proc.poll() is None:
                proc.terminate()
                try:
                    proc.wait(timeout=2.5)
                except Exception:
                    proc.kill()
        except Exception:
            pass

    @staticmethod
    def ping(base_url, timeout=2):
        try:
            r = requests.get(base_url.rstrip("/") + "/api/status", timeout=timeout)
            return r.status_code == 200
        except Exception:
            return False

    @staticmethod
    def wait_ready(base_url, attempts=40, interval=0.25):
        for _ in range(attempts):
            time.sleep(interval)
            if ServerLauncher.ping(base_url):
                return True
        return False
