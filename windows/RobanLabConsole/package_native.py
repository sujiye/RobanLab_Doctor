# -*- coding: utf-8 -*-
"""打包脚本：PyInstaller 生成 onedir 版 Windows 原生客户端，并附带后端与 node.exe。"""
import os
import shutil
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
REPO = ROOT.parent.parent
BUILD = ROOT / "build"
STAGE = BUILD / "stage"
DIST = BUILD / "dist"
APP_NAME = "RobanLab Console"
DELIVER = REPO.parent / "RobanLab_Console_Native"


def copy_tree(src, dst):
    if not src.is_dir():
        print("skip missing", src)
        return
    shutil.copytree(src, dst, dirs_exist_ok=True)


def stage_backend():
    if STAGE.exists():
        shutil.rmtree(STAGE)
    backend = STAGE / "backend"
    backend.mkdir(parents=True, exist_ok=True)
    (backend / "client").mkdir(exist_ok=True)
    for f in ("server.js", "model.js"):
        shutil.copy2(REPO / "client" / f, backend / "client" / f)
    for directory in ("server", "model"):
        shutil.copytree(REPO / "client" / directory, backend / "client" / directory)
    for d in ("workflow", "skills", "templates", "motion", "ATTENTION", "kb", "calibration", "diagnosis", "reports"):
        shutil.copytree(
            REPO / d,
            backend / d,
            dirs_exist_ok=True,
            ignore=shutil.ignore_patterns("*.test.js", "__pycache__", "*.pyc", "motion-debug", "fleet"),
        )
    # knowledge: 带运行时需要的文件与手册 PDF 原件（figures 页面截图仍不随客户端分发，保留轻量 text Markdown、K1/K2 档案与源码摘要）
    (backend / "knowledge" / "manuals").mkdir(parents=True, exist_ok=True)
    for f in (
        "official-baseline.json",
        "robot-profiles.json",
        "experiment-profiles.json",
        "CHEATSHEET.md",
        "CHECKMAP.md",
        "INDEX.md",
        "README.md",
    ):
        p = REPO / "knowledge" / f
        if p.is_file():
            shutil.copy2(p, backend / "knowledge" / f)
    for mf in ("topics-services.json", "manifest.json", "pages.json"):
        p = REPO / "knowledge" / "manuals" / mf
        if p.is_file():
            shutil.copy2(p, backend / "knowledge" / "manuals" / mf)
    mt = REPO / "knowledge" / "manuals" / "text"
    if mt.is_dir():
        shutil.copytree(mt, backend / "knowledge" / "manuals" / "text", dirs_exist_ok=True)
    mp = REPO / "knowledge" / "manuals" / "pdf"
    if mp.is_dir():
        shutil.copytree(mp, backend / "knowledge" / "manuals" / "pdf", dirs_exist_ok=True)
    sd = REPO / "knowledge" / "source-digests"
    if sd.is_dir():
        shutil.copytree(sd, backend / "knowledge" / "source-digests", dirs_exist_ok=True)
    # tools/phone-camera 让手机测量页可用
    pc = REPO / "tools"
    if pc.is_dir():
        shutil.copytree(pc, backend / "tools", dirs_exist_ok=True)
    # node.exe：优先 ROBAN_NODE → 系统 PATH → 标准安装目录
    runtime = STAGE / "runtime"
    runtime.mkdir(parents=True, exist_ok=True)
    node = _find_node()
    if not node or not node.is_file():
        raise SystemExit("未找到 node.exe，请安装 Node.js 或设置环境变量 ROBAN_NODE 指向 node.exe")
    shutil.copy2(node, runtime / "node.exe")
    print("staged backend ->", backend)


def _find_node():
    env_node = os.environ.get("ROBAN_NODE", "").strip()
    if env_node:
        p = Path(env_node)
        if p.is_file():
            return p
    found = shutil.which("node")
    if found:
        return Path(found)
    for base in (
        os.environ.get("ProgramFiles") and Path(os.environ["ProgramFiles"]) / "nodejs",
        os.environ.get("ProgramFiles(x86)") and Path(os.environ["ProgramFiles(x86)"]) / "nodejs",
        os.environ.get("LOCALAPPDATA") and Path(os.environ["LOCALAPPDATA"]) / "Programs" / "nodejs",
    ):
        if base:
            cand = base / "node.exe"
            if cand.is_file():
                return cand
    return None


def run_pyinstaller():
    for d in (BUILD / "work", DIST):
        if d.exists():
            shutil.rmtree(d)
    args = [
        sys.executable, "-m", "PyInstaller",
        "--noconfirm", "--clean", "--windowed",
        "--name", APP_NAME,
        "--icon", str(ROOT / "assets" / "icon.ico"),
        "--add-data", f"{ROOT / 'qml'};qml",
        "--add-data", f"{ROOT / 'assets'};assets",
        "--paths", str(ROOT / "py"),
        "--hidden-import", "PySide6.QtQuick",
        "--hidden-import", "PySide6.QtQml",
        "--hidden-import", "PySide6.QtQuickControls2",
        "--hidden-import", "PySide6.QtQuickWidgets",
        "--hidden-import", "PySide6.QtQuickEffects",
        "--distpath", str(DIST),
        "--workpath", str(BUILD / "work"),
        "--specpath", str(BUILD),
        str(ROOT / "py" / "main.py"),
    ]
    print("running", " ".join(args))
    subprocess.check_call(args, cwd=str(ROOT))


def trim_unused(app_dir):
    """去掉 PySide6 全量 hook 带入但客户端未使用的 WebEngine（约 200MB）。"""
    base = app_dir / "_internal" / "PySide6"
    for rel in (
        "Qt6WebEngineCore.dll",
        "Qt6WebEngineQuick.dll",
        "Qt6WebEngineQuickDelegatesQml.dll",
        "qml/QtWebEngine",
    ):
        target = base / rel
        try:
            if target.is_dir():
                shutil.rmtree(target)
                print("trimmed", target)
            elif target.is_file():
                target.unlink()
                print("trimmed", target)
        except Exception as e:
            print("trim skip", target, e)


def post_build():
    app_dir = DIST / APP_NAME
    if not app_dir.is_dir():
        raise SystemExit(f"PyInstaller 输出不存在: {app_dir}")
    trim_unused(app_dir)
    copy_tree(STAGE / "backend", app_dir / "backend")
    copy_tree(STAGE / "runtime", app_dir / "runtime")
    # 交付目录
    if DELIVER.exists():
        shutil.rmtree(DELIVER)
    shutil.copytree(app_dir, DELIVER)
    print("delivered ->", DELIVER)


if __name__ == "__main__":
    stage_backend()
    run_pyinstaller()
    post_build()
