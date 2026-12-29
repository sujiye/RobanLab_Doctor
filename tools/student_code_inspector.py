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


def _eval_num_detail(node, env):
    """返回 (kind, value): kind in ('num', 'invalid', 'dynamic')."""
    if isinstance(node, ast.Name):
        if node.id in env:
            bound = env[node.id]
            if isinstance(bound, dict) and bound.get("kind") in ("num", "invalid"):
                return bound["kind"], bound.get("value")
            if isinstance(bound, dict) and bound.get("kind") == "dynamic":
                return "dynamic", None
            return "invalid", None
        if node.id in ("None", "True", "False"):
            return "invalid", None
        return "dynamic", None
    if isinstance(node, ast.UnaryOp) and isinstance(node.op, (ast.UAdd, ast.USub)):
        k, val = _eval_num_detail(node.operand, env)
        if k != "num":
            return k, None
        return "num", (-val if isinstance(node.op, ast.USub) else val)
    if isinstance(node, ast.Call) and _call_name(node) == "float" and len(node.args) == 1:
        arg0 = node.args[0]
        sval = None
        if hasattr(ast, "Constant") and isinstance(arg0, ast.Constant) and isinstance(arg0.value, (str, bytes)):
            sval = to_text(arg0.value).strip().lower()
        elif hasattr(ast, "Str") and isinstance(arg0, ast.Str):
            sval = to_text(arg0.s).strip().lower()
        if sval in ("nan", "inf", "+inf", "-inf", "infinity", "+infinity", "-infinity"):
            return "invalid", None
    if hasattr(ast, "Constant") and isinstance(node, ast.Constant):
        if isinstance(node.value, bool) or node.value is None or isinstance(node.value, (str, bytes)):
            return "invalid", None
        if isinstance(node.value, (int, float)):
            fval = float(node.value)
            if fval != fval or fval == float("inf") or fval == float("-inf"):
                return "invalid", None
            return "num", fval
        return "invalid", None
    if hasattr(ast, "Num") and isinstance(node, ast.Num):
        if isinstance(node.n, bool):
            return "invalid", None
        fval = float(node.n)
        if fval != fval or fval == float("inf") or fval == float("-inf"):
            return "invalid", None
        return "num", fval
    if hasattr(ast, "NameConstant") and isinstance(node, ast.NameConstant):
        return "invalid", None
    if hasattr(ast, "Str") and isinstance(node, ast.Str):
        return "invalid", None
    return "dynamic", None


def _clone_snapshot(snap, memo=None):
    if not isinstance(snap, dict):
        return snap
    if memo is not None and id(snap) in memo:
        return memo[id(snap)]
    kind = snap.get("kind")
    if kind == "num_list":
        res = {
            "kind": "num_list",
            "values": list(snap.get("values") or []),
            "invalidIndices": list(snap.get("invalidIndices") or []),
            "hasDynamic": bool(snap.get("hasDynamic")),
        }
        if memo is not None:
            memo[id(snap)] = res
        return res
    if kind == "frame":
        f = dict(snap.get("frame") or {})
        if isinstance(f.get("angles"), list):
            f["angles"] = list(f["angles"])
        if isinstance(f.get("invalidAngleIndices"), list):
            f["invalidAngleIndices"] = list(f["invalidAngleIndices"])
        if memo is not None and isinstance(f.get("_anglesRef"), dict):
            f["_anglesRef"] = _clone_snapshot(f["_anglesRef"], memo)
        res = {"kind": "frame", "frame": f}
        if memo is not None:
            memo[id(snap)] = res
        return res
    if kind == "frames":
        frames_copy = []
        for item in snap.get("frames") or []:
            fc = dict(item)
            if isinstance(fc.get("angles"), list):
                fc["angles"] = list(fc["angles"])
            if isinstance(fc.get("invalidAngleIndices"), list):
                fc["invalidAngleIndices"] = list(fc["invalidAngleIndices"])
            if memo is not None and isinstance(fc.get("_anglesRef"), dict):
                fc["_anglesRef"] = _clone_snapshot(fc["_anglesRef"], memo)
            frames_copy.append(fc)
        res = {
            "kind": "frames",
            "dynamic": bool(snap.get("dynamic")),
            "emptyFrames": bool(snap.get("emptyFrames")),
            "frames": frames_copy,
        }
        if memo is not None:
            memo[id(snap)] = res
        return res
    res = dict(snap)
    if memo is not None:
        memo[id(snap)] = res
    return res


def _clone_env(outer_env):
    """深拷贝环境映射同时保留同一作用域内的共享对象引用，防止未调用函数/分支内的原地修改污染外层环境。"""
    memo = {}
    out = {}
    for k, v in outer_env.items():
        out[k] = _clone_snapshot(v, memo)
    return out


def _eval_num_list_snapshot(node, env):
    """返回可变 num_list 快照对象；普通变量引用直接共享同一对象以对齐 Python 列表引用语义，切片 a[:] 返回拷贝。"""
    if isinstance(node, ast.Name):
        bound = env.get(node.id)
        if isinstance(bound, dict) and bound.get("kind") == "num_list":
            return bound
        return None
    if isinstance(node, ast.Subscript) and isinstance(node.slice, ast.Slice):
        if node.slice.lower is None and node.slice.upper is None and node.slice.step is None:
            inner = _eval_num_list_snapshot(node.value, env)
            return _clone_snapshot(inner) if inner is not None else None
    if not isinstance(node, (ast.List, ast.Tuple)):
        return None
    values = []
    invalid_indices = []
    has_dynamic = False
    for idx, elt in enumerate(node.elts):
        kind, val = _eval_num_detail(elt, env)
        if kind == "num":
            values.append(val)
        elif kind == "invalid":
            invalid_indices.append(idx)
            values.append(None)
        else:
            has_dynamic = True
            values.append(None)
    return {
        "kind": "num_list",
        "values": values,
        "invalidIndices": invalid_indices,
        "hasDynamic": has_dynamic,
    }


def _materialize_frame(frame_obj):
    out = dict(frame_obj)
    angles_ref = out.pop("_anglesRef", None)
    if isinstance(angles_ref, dict) and angles_ref.get("kind") == "num_list":
        out["angles"] = list(angles_ref["values"])
        out["angleCount"] = len(angles_ref["values"])
        out["invalidAngleIndices"] = list(angles_ref["invalidIndices"])
        if angles_ref.get("hasDynamic"):
            out["dynamic"] = True
    return out


def _eval_frame_snapshot(frame_node, env, fallback_line):
    if isinstance(frame_node, ast.Name):
        bound = env.get(frame_node.id)
        if isinstance(bound, dict) and bound.get("kind") == "frame":
            snap = dict(bound["frame"])
            snap["line"] = getattr(frame_node, "lineno", fallback_line)
            return snap
        return {
            "line": getattr(frame_node, "lineno", fallback_line),
            "dynamic": True,
            "invalidStructure": False,
            "elementCount": None,
            "angles": None,
            "angleCount": None,
            "invalidAngleIndices": [],
            "durationKind": "dynamic",
            "durationMs": None,
            "delayKind": "dynamic",
            "delayMs": None,
        }
    line = getattr(frame_node, "lineno", fallback_line)
    if not isinstance(frame_node, (ast.Tuple, ast.List)):
        return {
            "line": line,
            "dynamic": True,
            "invalidStructure": False,
            "elementCount": None,
            "angles": None,
            "angleCount": None,
            "invalidAngleIndices": [],
            "durationKind": "dynamic",
            "durationMs": None,
            "delayKind": "dynamic",
            "delayMs": None,
        }
    # 实际课程库 bezier.py:36 直接读取 (angles, duration_ms, delay_ms) 三个元素，缺第三个元素会运行报错
    if len(frame_node.elts) != 3:
        return {
            "line": line,
            "dynamic": False,
            "invalidStructure": True,
            "elementCount": len(frame_node.elts),
            "angles": None,
            "angleCount": None,
            "invalidAngleIndices": [],
            "durationKind": "invalid",
            "durationMs": None,
            "delayKind": "invalid",
            "delayMs": None,
        }
    ang_ref = _eval_num_list_snapshot(frame_node.elts[0], env)
    dur_kind, dur_val = _eval_num_detail(frame_node.elts[1], env)
    delay_kind, delay_val = _eval_num_detail(frame_node.elts[2], env)
    angles_dynamic = ang_ref is None or ang_ref["hasDynamic"]
    return {
        "line": line,
        "dynamic": bool(angles_dynamic or dur_kind == "dynamic" or delay_kind == "dynamic"),
        "invalidStructure": False,
        "elementCount": len(frame_node.elts),
        "_anglesRef": ang_ref,
        "angles": list(ang_ref["values"]) if ang_ref is not None else None,
        "angleCount": len(ang_ref["values"]) if ang_ref is not None else None,
        "invalidAngleIndices": list(ang_ref["invalidIndices"]) if ang_ref is not None else [],
        "durationKind": dur_kind,
        "durationMs": dur_val,
        "delayKind": delay_kind,
        "delayMs": delay_val,
    }


def _eval_frames_list_snapshot(node, env, materialize=True):
    if isinstance(node, ast.Name):
        bound = env.get(node.id)
        if isinstance(bound, dict) and bound.get("kind") == "frames":
            frames_out = [_materialize_frame(f) for f in bound["frames"]] if materialize else list(bound["frames"])
            return {
                "dynamic": bool(bound["dynamic"]) or any(bool(f.get("dynamic")) for f in frames_out),
                "emptyFrames": bool(bound["emptyFrames"]) and len(frames_out) == 0,
                "frames": frames_out,
            }
        return {"dynamic": True, "emptyFrames": False, "frames": []}
    if isinstance(node, ast.Subscript) and isinstance(node.slice, ast.Slice):
        if node.slice.lower is None and node.slice.upper is None and node.slice.step is None:
            return _eval_frames_list_snapshot(node.value, env, materialize=materialize)
    if not isinstance(node, (ast.List, ast.Tuple)):
        return {"dynamic": True, "emptyFrames": False, "frames": []}
    if len(node.elts) == 0:
        return {"dynamic": False, "emptyFrames": True, "frames": []}
    frames = []
    dynamic = False
    fallback_line = getattr(node, "lineno", None)
    for idx, elt in enumerate(node.elts):
        snap = _eval_frame_snapshot(elt, env, fallback_line)
        snap["frameIndex"] = idx
        if materialize:
            snap = _materialize_frame(snap)
        if snap["dynamic"]:
            dynamic = True
        frames.append(snap)
    return {"dynamic": dynamic, "emptyFrames": False, "frames": frames}


def _looks_like_single_frame(expr, env):
    if not isinstance(expr, (ast.Tuple, ast.List)):
        return False
    n = len(expr.elts)
    if n < 1 or n > 3:
        return False
    # 任意元素已绑定为 frame，或后续元素本身是元组/列表 → 这是帧列表（如 [(a, 1000, 0), f]），不是单帧
    for elt in expr.elts:
        if isinstance(elt, ast.Name) and isinstance(env.get(elt.id), dict) and env[elt.id].get("kind") == "frame":
            return False
    for rest_elt in expr.elts[1:]:
        if isinstance(rest_elt, (ast.Tuple, ast.List)):
            return False
    first = expr.elts[0]
    if isinstance(first, (ast.List, ast.Tuple)):
        # 若首元素本身像单帧（如 [(a, 1000, 0), other_var]），则外层是帧列表而非单帧
        if _looks_like_single_frame(first, env):
            return False
        if any(isinstance(sub, (ast.List, ast.Tuple)) for sub in first.elts):
            return False
        # 长度为 2/3 且首元素是角度列表字面量时识别为单帧
        if n == 3:
            return True
        if n == 2:
            dur_k, _ = _eval_num_detail(expr.elts[1], env)
            return dur_k in ("num", "invalid") and len(first.elts) >= 2
        return False
    if _eval_num_list_snapshot(first, env) is not None:
        if n == 3:
            return True
        if n == 2:
            dur_k, _ = _eval_num_detail(expr.elts[1], env)
            return dur_k in ("num", "invalid")
        if n == 1:
            return isinstance(expr, ast.Tuple)
    # 首元素为函数形参/动态变量/调用（非标量数字、非 frames）：(a, 1000) 或 (a, 1000, 0) 识别为单帧
    if isinstance(first, (ast.Name, ast.Call)):
        fk, _ = _eval_num_detail(first, env)
        if fk in ("num", "invalid"):
            return False
        if isinstance(first, ast.Name) and isinstance(env.get(first.id), dict) and env[first.id].get("kind") == "frames":
            return False
        if n == 3:
            dur_k, _ = _eval_num_detail(expr.elts[1], env)
            del_k, _ = _eval_num_detail(expr.elts[2], env)
            if dur_k in ("num", "invalid") or del_k in ("num", "invalid"):
                return True
        elif n == 2 and isinstance(expr, ast.Tuple):
            dur_k, _ = _eval_num_detail(expr.elts[1], env)
            if dur_k in ("num", "invalid"):
                return True
    return False


def _snapshot_binding(expr, env):
    """在赋值点构造变量绑定：普通变量别名共享可变列表对象，切片拷贝，重新赋值绑定新对象（兼容 Python 2.7）。"""
    if isinstance(expr, ast.Name) and expr.id in env:
        return env[expr.id]
    if isinstance(expr, ast.Subscript) and isinstance(expr.slice, ast.Slice):
        if expr.slice.lower is None and expr.slice.upper is None and expr.slice.step is None:
            if isinstance(expr.value, ast.Name) and expr.value.id in env:
                return _clone_snapshot(env[expr.value.id])
    k, v = _eval_num_detail(expr, env)
    if k in ("num", "invalid"):
        return {"kind": k, "value": v}
    if isinstance(expr, (ast.List, ast.Tuple)):
        if len(expr.elts) == 0:
            return {"kind": "frames", "dynamic": False, "emptyFrames": True, "frames": []}
        if _looks_like_single_frame(expr, env):
            return {
                "kind": "frame",
                "frame": _eval_frame_snapshot(expr, env, getattr(expr, "lineno", None)),
            }
        has_frame_like = False
        for elt in expr.elts:
            if isinstance(elt, (ast.Tuple, ast.List)):
                has_frame_like = True
                break
            if isinstance(elt, ast.Name) and isinstance(env.get(elt.id), dict) and env[elt.id].get("kind") == "frame":
                has_frame_like = True
                break
        if has_frame_like:
            fs = _eval_frames_list_snapshot(expr, env, materialize=False)
            return {
                "kind": "frames",
                "dynamic": fs["dynamic"],
                "emptyFrames": fs["emptyFrames"],
                "frames": fs["frames"],
            }
        nl = _eval_num_list_snapshot(expr, env)
        if nl is not None:
            return nl
    return {"kind": "dynamic"}


def _eval_index_node(slice_node, env):
    # Python 3.8 以下为 ast.Index(value=...)，3.9+ 直接是表达式节点
    target = slice_node.value if hasattr(ast, "Index") and isinstance(slice_node, ast.Index) else slice_node
    k, val = _eval_num_detail(target, env)
    if k == "num" and val == int(val):
        return int(val)
    return None


def _apply_subscript_assign(sub_node, value_node, env):
    """原地修改可变列表对象（对齐 Python 列表共享引用语义：b = a; b[20] = 95 会同步反映到 a 与引用 a 的帧）。"""
    if not isinstance(sub_node.value, ast.Name):
        return
    var_name = sub_node.value.id
    bound = env.get(var_name)
    if not isinstance(bound, dict):
        return
    idx = _eval_index_node(sub_node.slice, env)
    if idx is None:
        return
    kind = bound.get("kind")
    if kind == "num_list":
        vals = bound["values"]
        if -len(vals) <= idx < len(vals):
            pos = idx if idx >= 0 else len(vals) + idx
            vk, vv = _eval_num_detail(value_node, env)
            inv = set(bound["invalidIndices"])
            if vk == "num":
                vals[pos] = vv
                inv.discard(pos)
            elif vk == "invalid":
                vals[pos] = None
                inv.add(pos)
            else:
                vals[pos] = None
                inv.discard(pos)
                bound["hasDynamic"] = True
            bound["invalidIndices"] = sorted(inv)
    elif kind == "frames":
        frames = bound["frames"]
        if -len(frames) <= idx < len(frames):
            pos = idx if idx >= 0 else len(frames) + idx
            snap = _eval_frame_snapshot(value_node, env, getattr(value_node, "lineno", None))
            snap["frameIndex"] = pos
            frames[pos] = snap
            bound["dynamic"] = any(bool(f.get("dynamic")) for f in frames)


def _apply_list_mutation_call(call_node, env):
    """处理 frames 与 num_list 的原地列表变更（append/extend/insert/pop/clear），准确同步帧数与角度长度。"""
    if not isinstance(call_node, ast.Call):
        return
    fn = call_node.func
    if not (isinstance(fn, ast.Attribute) and isinstance(fn.value, ast.Name)):
        return
    bound = env.get(fn.value.id)
    if not isinstance(bound, dict):
        return
    kind = bound.get("kind")
    method = fn.attr
    if kind == "frames":
        if method == "append" and len(call_node.args) == 1:
            snap = _eval_frame_snapshot(call_node.args[0], env, getattr(call_node, "lineno", None))
            snap["frameIndex"] = len(bound["frames"])
            bound["frames"].append(snap)
            bound["emptyFrames"] = False
            if snap.get("dynamic"):
                bound["dynamic"] = True
        elif method == "extend" and len(call_node.args) == 1:
            ext = _eval_frames_list_snapshot(call_node.args[0], env, materialize=False)
            if ext["frames"]:
                for item in ext["frames"]:
                    item = dict(item)
                    item["frameIndex"] = len(bound["frames"])
                    bound["frames"].append(item)
                bound["emptyFrames"] = False
                if ext["dynamic"]:
                    bound["dynamic"] = True
            elif ext["dynamic"]:
                bound["emptyFrames"] = False
                bound["dynamic"] = True
        elif method == "clear":
            bound["frames"] = []
            bound["emptyFrames"] = True
            bound["dynamic"] = False
        elif method == "insert":
            bound["emptyFrames"] = False
            bound["dynamic"] = True
    elif kind == "num_list":
        vals = bound["values"]
        inv = set(bound["invalidIndices"])
        if method == "clear":
            bound["values"] = []
            bound["invalidIndices"] = []
            bound["hasDynamic"] = False
        elif method == "append" and len(call_node.args) == 1:
            pos = len(vals)
            vk, vv = _eval_num_detail(call_node.args[0], env)
            if vk == "num":
                vals.append(vv)
            elif vk == "invalid":
                vals.append(None)
                inv.add(pos)
            else:
                vals.append(None)
                bound["hasDynamic"] = True
            bound["invalidIndices"] = sorted(inv)
        elif method == "extend" and len(call_node.args) == 1:
            ext = _eval_num_list_snapshot(call_node.args[0], env)
            if ext is not None:
                base = len(vals)
                vals.extend(ext["values"])
                for idx in ext["invalidIndices"]:
                    inv.add(base + idx)
                if ext["hasDynamic"]:
                    bound["hasDynamic"] = True
                bound["invalidIndices"] = sorted(inv)
            else:
                bound["hasDynamic"] = True
        elif method == "pop":
            if len(vals) > 0:
                if len(call_node.args) == 0:
                    pos = len(vals) - 1
                else:
                    pk, pv = _eval_num_detail(call_node.args[0], env)
                    if pk == "num" and pv == int(pv):
                        raw_idx = int(pv)
                        pos = raw_idx if raw_idx >= 0 else len(vals) + raw_idx
                    else:
                        pos = None
                if pos is not None and 0 <= pos < len(vals):
                    vals.pop(pos)
                    bound["invalidIndices"] = sorted(
                        (i if i < pos else i - 1) for i in inv if i != pos
                    )
        elif method == "insert" and len(call_node.args) == 2:
            ik, iv = _eval_num_detail(call_node.args[0], env)
            if ik == "num" and iv == int(iv):
                raw_idx = int(iv)
                if raw_idx < 0:
                    pos = max(0, len(vals) + raw_idx)
                else:
                    pos = min(len(vals), raw_idx)
                vk, vv = _eval_num_detail(call_node.args[1], env)
                shifted = set((i if i < pos else i + 1) for i in inv)
                if vk == "num":
                    vals.insert(pos, vv)
                elif vk == "invalid":
                    vals.insert(pos, None)
                    shifted.add(pos)
                else:
                    vals.insert(pos, None)
                    bound["hasDynamic"] = True
                bound["invalidIndices"] = sorted(shifted)


def _call_name(node):
    if not isinstance(node, ast.Call):
        return ""
    fn = node.func
    if isinstance(fn, ast.Attribute) and isinstance(fn.value, ast.Name):
        return fn.value.id + "." + fn.attr
    if isinstance(fn, ast.Attribute):
        return fn.attr
    if isinstance(fn, ast.Name):
        return fn.id
    return ""


ACTION_CALLEES = set(["client_action.action", "action_client.action"])


def _extract_action_arg(call_node):
    if call_node.args:
        return call_node.args[0]
    for kw in call_node.keywords or []:
        if kw.arg in ("act_frames", "frames", "action_frames"):
            return kw.value
    return None


def _scan_expr_for_actions(expr, env, action_calls):
    if expr is None:
        return
    stack = [expr]
    while stack:
        cur = stack.pop()
        if isinstance(cur, ast.Call):
            cname = _call_name(cur)
            if cname in ACTION_CALLEES:
                arg0 = _extract_action_arg(cur)
                if arg0 is not None:
                    extracted = _eval_frames_list_snapshot(arg0, env)
                    action_calls.append({
                        "callee": cname,
                        "line": getattr(cur, "lineno", None),
                        "dynamic": extracted["dynamic"],
                        "emptyFrames": extracted["emptyFrames"],
                        "frames": extracted["frames"],
                    })
        for child in ast.iter_child_nodes(cur):
            if not isinstance(child, (ast.FunctionDef, ast.ClassDef, ast.Lambda)):
                stack.append(child)


def _func_param_names(func_node):
    names = []
    args = getattr(func_node, "args", None)
    if args is None:
        return names
    for a in (
        list(getattr(args, "posonlyargs", []) or [])
        + list(getattr(args, "args", []) or [])
        + list(getattr(args, "kwonlyargs", []) or [])
    ):
        if hasattr(a, "arg"):
            names.append(a.arg)
        elif isinstance(a, ast.Name):
            names.append(a.id)
    for extra in (getattr(args, "vararg", None), getattr(args, "kwarg", None)):
        if isinstance(extra, str):
            names.append(extra)
        elif hasattr(extra, "arg"):
            names.append(extra.arg)
    return names


def _extract_action_and_lifecycle(tree):
    action_calls = []
    lifecycle_notes = []

    def walk_block(stmts, outer_env):
        env = _clone_env(outer_env)
        for idx, stmt in enumerate(stmts):
            if isinstance(stmt, ast.Assign):
                _scan_expr_for_actions(stmt.value, env, action_calls)
                snap = _snapshot_binding(stmt.value, env)
                for target in stmt.targets:
                    if isinstance(target, ast.Name):
                        env[target.id] = snap
                    elif isinstance(target, ast.Subscript):
                        _apply_subscript_assign(target, stmt.value, env)
                continue
            if isinstance(stmt, ast.AugAssign):
                _scan_expr_for_actions(stmt.value, env, action_calls)
                if isinstance(stmt.target, ast.Name):
                    env.pop(stmt.target.id, None)
                continue

            # 检测同一语句块内 rospy.signal_shutdown(...) 紧接 rospy.spin()
            if isinstance(stmt, ast.Expr) and _call_name(stmt.value) == "rospy.signal_shutdown":
                if idx + 1 < len(stmts):
                    nxt = stmts[idx + 1]
                    if isinstance(nxt, ast.Expr) and _call_name(nxt.value) == "rospy.spin":
                        lifecycle_notes.append({
                            "kind": "shutdown_before_spin",
                            "shutdownLine": getattr(stmt, "lineno", None),
                            "spinLine": getattr(nxt, "lineno", None),
                        })

            if isinstance(stmt, ast.FunctionDef):
                fn_env = _clone_env(env)
                for pname in _func_param_names(stmt):
                    fn_env[pname] = {"kind": "dynamic"}
                walk_block(stmt.body, fn_env)
            elif isinstance(stmt, ast.ClassDef):
                walk_block(stmt.body, env)
            elif isinstance(stmt, ast.If):
                _scan_expr_for_actions(stmt.test, env, action_calls)
                walk_block(stmt.body, env)
                if stmt.orelse:
                    walk_block(stmt.orelse, env)
            elif isinstance(stmt, ast.For):
                _scan_expr_for_actions(stmt.iter, env, action_calls)
                walk_block(stmt.body, env)
                if stmt.orelse:
                    walk_block(stmt.orelse, env)
            elif isinstance(stmt, ast.While):
                _scan_expr_for_actions(stmt.test, env, action_calls)
                walk_block(stmt.body, env)
                if stmt.orelse:
                    walk_block(stmt.orelse, env)
            elif isinstance(stmt, ast.With):
                if hasattr(stmt, "items"):
                    for item in stmt.items:
                        _scan_expr_for_actions(item.context_expr, env, action_calls)
                elif hasattr(stmt, "context_expr"):
                    _scan_expr_for_actions(stmt.context_expr, env, action_calls)
                walk_block(stmt.body, env)
            elif hasattr(ast, "Try") and isinstance(stmt, ast.Try):
                walk_block(stmt.body, env)
                for h in stmt.handlers:
                    walk_block(h.body, env)
                if stmt.orelse:
                    walk_block(stmt.orelse, env)
                if stmt.finalbody:
                    walk_block(stmt.finalbody, env)
            elif hasattr(ast, "TryExcept") and isinstance(stmt, ast.TryExcept):
                walk_block(stmt.body, env)
                for h in stmt.handlers:
                    walk_block(h.body, env)
                if stmt.orelse:
                    walk_block(stmt.orelse, env)
            elif hasattr(ast, "TryFinally") and isinstance(stmt, ast.TryFinally):
                walk_block(stmt.body, env)
                walk_block(stmt.finalbody, env)
            else:
                # 简单语句（Expr / Return / Raise 等）：处理列表原地 append/extend 并扫描其表达式子树
                if isinstance(stmt, ast.Expr) and isinstance(stmt.value, ast.Call):
                    _apply_list_mutation_call(stmt.value, env)
                for child in ast.iter_child_nodes(stmt):
                    _scan_expr_for_actions(child, env, action_calls)

    walk_block(tree.body, {})
    return action_calls, lifecycle_notes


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
        "actionCalls": [],
        "lifecycleNotes": [],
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
    action_calls, lifecycle_notes = _extract_action_and_lifecycle(tree)
    result["actionCalls"] = action_calls
    result["lifecycleNotes"] = lifecycle_notes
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
