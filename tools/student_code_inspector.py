#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""RobanLab Doctor —— 学生实验脚本静态检查与受控补丁 Python 执行器（零第三方依赖）。

兼容 Python 2.7（Roban 1.0 / Ubuntu 16.04 / ROS Kinetic）与 Python 3.x。
所有检查均为纯内存 AST 解析与模块可发现性查询，绝不执行学生脚本顶层代码、不生成 .pyc。

支持子命令（也可通过 SSH stdin 由 Node 后端直接传给远端执行）：
  - analyze [--file <path>]             从 stdin 或文件读取源码，输出语法与 import JSON
  - inspect                             读取环境变量 TARGET_PATH 等，校验白名单后输出文件内容与静态分析 JSON
  - apply                               校验白名单与 EXPECTED_HASH，备份并原子写入 NEW_CONTENT_B64
  - rollback                            校验白名单，从 BACKUP_PATH 原子恢复目标文件
"""

import ast
import base64
import hashlib
import json
import os
import shutil
import stat
import subprocess
import sys
import tempfile


def to_text(raw):
    if sys.version_info[0] >= 3:
        if isinstance(raw, bytes):
            return raw.decode("utf-8", "replace")
        return raw
    if isinstance(raw, unicode):  # noqa: F821
        return raw
    try:
        return raw.decode("utf-8", "replace")
    except Exception:
        return raw


def emit(payload):
    text = json.dumps(payload, ensure_ascii=False)
    if sys.version_info[0] >= 3:
        raw = text.encode("utf-8")
        if hasattr(sys.stdout, "buffer") and sys.stdout.buffer is not None:
            sys.stdout.buffer.write(raw)
            sys.stdout.buffer.flush()
            return
        sys.stdout.write(text)
    else:
        sys.stdout.write(text.encode("utf-8"))
    sys.stdout.flush()


def fail(code, message):
    emit({"ok": False, "code": code, "error": to_text(message)})
    sys.exit(0)


def check_module_resolvable(root_name, script_dir):
    if not root_name:
        return "unknown"
    if root_name in sys.builtin_module_names:
        return "available"
    if script_dir:
        cand_py = os.path.join(script_dir, root_name + ".py")
        cand_pkg = os.path.join(script_dir, root_name, "__init__.py")
        if os.path.isfile(cand_py) or os.path.isfile(cand_pkg):
            return "local_sibling"
    try:
        if sys.version_info[0] >= 3:
            import importlib.util

            spec = importlib.util.find_spec(root_name)
            return "available" if spec is not None else "missing"
        import pkgutil

        loader = pkgutil.find_loader(root_name)
        return "available" if loader is not None else "missing"
    except Exception:
        return "unknown"


def analyze_source(source_text, script_path="<script>"):
    script_dir = (
        os.path.dirname(os.path.abspath(script_path))
        if script_path and script_path != "<script>"
        else ""
    )
    result = {
        "available": True,
        "pythonVersion": sys.version.split()[0],
        "executable": sys.executable,
        "rosDistro": os.environ.get("ROS_DISTRO") or None,
        "syntax": {
            "ok": True,
            "errorType": None,
            "line": None,
            "offset": None,
            "message": None,
            "text": None,
        },
        "imports": [],
    }

    try:
        parse_input = source_text
        if sys.version_info[0] < 3 and isinstance(source_text, unicode):  # noqa: F821
            # Python 2.7 的 ast.parse 不允许 unicode 字符串带 # -*- coding: utf-8 -*- 声明
            parse_input = source_text.encode("utf-8")
        tree = ast.parse(parse_input, filename=script_path)
    except SyntaxError as exc:
        result["syntax"] = {
            "ok": False,
            "errorType": type(exc).__name__,
            "line": exc.lineno,
            "offset": exc.offset,
            "message": to_text(exc.msg),
            "text": to_text(exc.text).rstrip("\r\n") if exc.text else None,
        }
        return result

    seen = {}
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            for alias in node.names:
                root = alias.name.split(".")[0]
                if root not in seen:
                    seen[root] = {
                        "module": alias.name,
                        "root": root,
                        "line": getattr(node, "lineno", None),
                        "relative": False,
                    }
        elif isinstance(node, ast.ImportFrom):
            level = getattr(node, "level", 0) or 0
            if level > 0:
                mod = ("." * level) + (node.module or "")
                key = "rel:" + mod
                if key not in seen:
                    seen[key] = {
                        "module": mod,
                        "root": None,
                        "line": getattr(node, "lineno", None),
                        "relative": True,
                    }
            elif node.module:
                root = node.module.split(".")[0]
                if root not in seen:
                    seen[root] = {
                        "module": node.module,
                        "root": root,
                        "line": getattr(node, "lineno", None),
                        "relative": False,
                    }

    items = sorted(seen.values(), key=lambda x: (x["line"] or 0, x["module"]))
    for item in items:
        item["status"] = (
            "relative"
            if item["relative"]
            else check_module_resolvable(item["root"], script_dir)
        )
        result["imports"].append(item)
    return result


def within_allowed_roots(real_target, allowed_roots):
    if not allowed_roots:
        return True
    real_roots = [os.path.realpath(r) for r in allowed_roots]
    return any(
        real_target == r or real_target.startswith(r.rstrip(os.sep) + os.sep)
        for r in real_roots
    )


def cmd_analyze(args):
    file_arg = None
    if "--file" in args:
        idx = args.index("--file")
        if idx + 1 < len(args):
            file_arg = args[idx + 1]
    script_path = file_arg or os.environ.get("ROBAN_SCRIPT_PATH", "<script>")
    if file_arg:
        if not os.path.isfile(file_arg):
            fail("FILE_NOT_FOUND", "文件不存在: " + file_arg)
        with open(file_arg, "rb") as fh:
            raw = fh.read()
        source_text = to_text(raw)
    elif os.environ.get("SRC_B64"):
        raw = base64.b64decode(os.environ["SRC_B64"])
        source_text = to_text(raw)
    else:
        raw = sys.stdin.read()
        source_text = to_text(raw)
    emit(analyze_source(source_text, script_path))


def cmd_inspect():
    target = os.environ.get("TARGET_PATH", "")
    log_path = os.environ.get("LOG_PATH", "")
    raw_max = os.environ.get("MAX_BYTES", "262144")
    try:
        max_bytes = int(raw_max)
        if max_bytes <= 0:
            raise ValueError("must be positive")
    except Exception:
        fail("INVALID_MAX_BYTES", "MAX_BYTES 必须是正整数: " + str(raw_max))
    try:
        allowed_roots = json.loads(os.environ.get("ALLOWED_ROOTS_JSON", "[]"))
    except Exception as exc:
        fail("INVALID_ALLOWED_ROOTS", "ALLOWED_ROOTS_JSON 解析失败: " + str(exc))

    if not target or not os.path.exists(target):
        fail("FILE_NOT_FOUND", "目标文件不存在: " + target)
    if not os.path.isfile(target):
        fail("NOT_A_FILE", "目标路径不是普通文件: " + target)

    real_target = os.path.realpath(target)
    if not within_allowed_roots(real_target, allowed_roots):
        fail("SYMLINK_ESCAPE", "解析真实路径后超出允许白名单目录: " + real_target)

    size = os.path.getsize(real_target)
    if size > max_bytes:
        fail("FILE_TOO_LARGE", "文件体积超过上限 (" + str(max_bytes) + " bytes)")

    with open(real_target, "rb") as fh:
        raw = fh.read()
    sha = hashlib.sha256(raw).hexdigest()

    log_b64 = None
    log_err = None
    if log_path:
        real_log = os.path.realpath(log_path)
        allowed_log = (
            within_allowed_roots(real_log, allowed_roots)
            or real_log == "/tmp"
            or real_log.startswith("/tmp/")
        )
        if os.path.islink(log_path):
            log_err = "日志文件是符号链接，拒绝读取: " + log_path
        elif not allowed_log:
            log_err = "日志文件真实路径超出允许目录: " + real_log
        elif os.path.isfile(real_log):
            try:
                with open(real_log, "rb") as lf:
                    log_raw = lf.read(131072)
                log_b64 = base64.b64encode(log_raw).decode("ascii")
            except Exception as exc:
                log_err = str(exc)
        else:
            log_err = "日志文件不存在: " + log_path

    analysis = None
    if real_target.endswith(".py"):
        analysis = analyze_source(to_text(raw), real_target)

    emit(
        {
            "ok": True,
            "realPath": real_target,
            "sizeBytes": size,
            "baseHash": sha,
            "contentB64": base64.b64encode(raw).decode("ascii"),
            "pythonVersion": sys.version.split()[0],
            "executable": sys.executable,
            "rosDistro": os.environ.get("ROS_DISTRO") or None,
            "analysis": analysis,
            "logB64": log_b64,
            "logError": log_err,
        }
    )


def cmd_apply():
    target = os.environ.get("TARGET_PATH", "")
    backup = os.environ.get("BACKUP_PATH", "")
    expected = os.environ.get("EXPECTED_HASH", "")
    allowed_roots = json.loads(os.environ.get("ALLOWED_ROOTS_JSON", "[]"))
    new_bytes = base64.b64decode(os.environ.get("NEW_CONTENT_B64", ""))

    if not target or not os.path.isfile(target):
        fail("FILE_NOT_FOUND", "目标文件不存在: " + target)
    if os.path.islink(target):
        fail("SYMLINK_TARGET", "目标文件是符号链接，拒绝写入: " + target)
    if os.path.islink(backup):
        fail("INVALID_BACKUP_PATH", "备份路径是符号链接，拒绝使用: " + backup)
    real_target = os.path.realpath(target)
    if not within_allowed_roots(real_target, allowed_roots):
        fail("SYMLINK_ESCAPE", "目标文件真实路径超出允许目录: " + real_target)

    with open(real_target, "rb") as fh:
        old_bytes = fh.read()
    curr_hash = hashlib.sha256(old_bytes).hexdigest()
    if curr_hash != expected:
        fail("HASH_MISMATCH", "目标文件在预演后已被修改，请重新检查后再应用补丁")

    backup_dir = os.path.dirname(backup)
    if backup_dir and not os.path.isdir(backup_dir):
        os.makedirs(backup_dir)
    shutil.copy2(real_target, backup)

    mode = stat.S_IMODE(os.stat(real_target).st_mode)
    fd, tmp_path = tempfile.mkstemp(prefix=".roban_patch_", dir=os.path.dirname(real_target))
    try:
        with os.fdopen(fd, "wb") as tf:
            tf.write(new_bytes)
        os.chmod(tmp_path, mode)
        os.rename(tmp_path, real_target)
    except Exception as exc:
        try:
            if os.path.exists(tmp_path):
                os.unlink(tmp_path)
        except Exception:
            pass
        fail("WRITE_FAILED", str(exc))

    emit(
        {
            "ok": True,
            "backupPath": backup,
            "newHash": hashlib.sha256(new_bytes).hexdigest(),
        }
    )


def cmd_rollback():
    target = os.environ.get("TARGET_PATH", "")
    backup = os.environ.get("BACKUP_PATH", "")
    allowed_roots = json.loads(os.environ.get("ALLOWED_ROOTS_JSON", "[]"))

    if not backup or not os.path.isfile(backup):
        fail("BACKUP_NOT_FOUND", "备份文件不存在: " + backup)
    if os.path.islink(backup):
        fail("INVALID_BACKUP_PATH", "备份路径是符号链接，拒绝使用: " + backup)
    if target and os.path.islink(target):
        fail("SYMLINK_TARGET", "目标路径是符号链接，拒绝回滚: " + target)
    real_target = os.path.realpath(target) if os.path.exists(target) else target
    if not within_allowed_roots(real_target, allowed_roots):
        fail("SYMLINK_ESCAPE", "目标路径超出允许目录: " + real_target)

    with open(backup, "rb") as bf:
        raw = bf.read()
    mode = stat.S_IMODE(os.stat(backup).st_mode)
    fd, tmp_path = tempfile.mkstemp(prefix=".roban_rollback_", dir=os.path.dirname(real_target))
    try:
        with os.fdopen(fd, "wb") as tf:
            tf.write(raw)
        os.chmod(tmp_path, mode)
        os.rename(tmp_path, real_target)
    except Exception as exc:
        try:
            if os.path.exists(tmp_path):
                os.unlink(tmp_path)
        except Exception:
            pass
        fail("ROLLBACK_FAILED", str(exc))

    emit({"ok": True, "restoredHash": hashlib.sha256(raw).hexdigest()})


def main():
    args = sys.argv[1:]
    cmd = args[0] if args else os.environ.get("ROBAN_INSPECTOR_CMD", "analyze")
    if cmd == "analyze":
        cmd_analyze(args[1:])
    elif cmd == "inspect":
        cmd_inspect()
    elif cmd == "apply":
        cmd_apply()
    elif cmd == "rollback":
        cmd_rollback()
    else:
        fail("UNKNOWN_CMD", "未知子命令: " + str(cmd))


if __name__ == "__main__":
    main()
