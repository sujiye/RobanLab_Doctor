#!/usr/bin/env python3
"""在官方手册 Markdown 与源码摘要里搜索关键词，返回按相关性排序的「文档 · 页码 · 片段」。

数据源：
  - `knowledge/manuals/text/*.md`（由 `tools/extract_manuals.py` 从 PDF 转换，带 `<!-- page N -->` 标记）
  - `knowledge/source-digests/*.md`（本地备份源码与课程排障摘要）
  - `knowledge/manuals/pages.json`（页级元数据与图示路径）

用法:
  python3 tools/manual_search.py "零点 备份"
  python3 tools/manual_search.py "下巴相机 黑屏"
  python3 tools/manual_search.py "offset.yaml" --doc 教员 --context 3
  python3 tools/manual_search.py "check" --pages-only
  python3 tools/manual_search.py --list            # 列出所有文档
  python3 tools/manual_search.py --stats           # 覆盖率统计
"""

import argparse
import json
import math
import re
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
TEXT_DIR = ROOT / "knowledge" / "manuals" / "text"
DIGEST_DIR = ROOT / "knowledge" / "source-digests"
PAGES = ROOT / "knowledge" / "manuals" / "pages.json"

PAGE_RE = re.compile(r"^<!--\s*page\s+(\d+)\s*-->$")
HEADING_RE = re.compile(r"^(#{1,6})\s+(.+)$")
ASCII_TOK_RE = re.compile(r"[a-z0-9_./:-]{2,}", re.I)
ZH_CHUNK_RE = re.compile(r"[\u4e00-\u9fff]{2,}")
PROJECT_HINT_RE = re.compile(r"robanlab|产品设计|技术调研|研发计划|热力图|架构|方案", re.I)

ZH_STOPWORDS = {
    "怎么", "什么", "为什么", "如何", "请问", "一下", "这个", "那个", "可以", "是否",
    "哪些", "怎样", "哪里", "时候", "出现", "怎么办", "需要", "应该", "关于",
}

DOMAIN_ZH_TERMS = [
    "下巴相机", "下巴摄像头", "深度相机", "摄像头", "相机",
    "颜色识别", "人脸识别", "手势识别", "视觉伺服", "红球", "踢球", "黑屏", "无画面",
    "零点调试", "零位标定", "零点备份", "零点", "零位", "标定", "偏移", "备份",
    "舵机温度", "舵机扫描", "舵机总线", "舵机", "关节", "手臂", "双爪", "头部", "腿部", "脚底压感", "压感",
    "状态机", "控制权", "占用", "缓存角", "编码器", "力矩", "卸力", "加锁", "解锁", "断电", "急停", "红色按键",
    "自动登录", "开机自启", "开机", "关机", "重启", "镜像刷新", "离线镜像", "镜像", "刷新", "再生龙", "拆机",
    "自检手册", "自检程序", "自检", "版本查询", "版本", "电池", "电压", "供电", "线缆",
    "麦克风阵列", "麦克风", "语音唤醒", "语音", "唤醒", "陀螺仪", "步态", "行走", "楼梯", "仿真",
    "话题", "服务", "节点", "拼写", "语法", "依赖", "脚本", "代码", "红字", "报错",
]


def load_pages() -> list[dict] | None:
    if not PAGES.exists():
        return None
    try:
        data = json.loads(PAGES.read_text(encoding="utf-8"))
        return data if isinstance(data, list) else None
    except (json.JSONDecodeError, OSError):
        return None


def build_fig_index(pages: list[dict] | None) -> dict[tuple[str, int], str]:
    """(slug, page) -> 图片相对路径；兼容旧 schema（只有 figure 字段）。"""
    idx: dict[tuple[str, int], str] = {}
    for p in pages or []:
        fig = p.get("figure")
        if fig:
            idx[(p.get("slug", ""), p.get("page"))] = fig
    return idx


def strip_md(line: str) -> str:
    """去掉 Markdown 标记，只留可读文本，避免片段里全是语法符号。"""
    s = re.sub(r"^#{1,6}\s*", "", line)
    s = re.sub(r"^>\s*", "", s)
    s = re.sub(r"^[-*]\s+", "", s)
    s = re.sub(r"!\[[^\]]*\]\([^)]*\)", "[图]", s)
    s = re.sub(r"\*\*([^*]+)\*\*", r"\1", s)
    s = re.sub(r"`([^`]*)`", r"\1", s)
    s = re.sub(r"^\d+\.\s+", "", s)
    return s.strip()


def tokenize_query(query: str) -> tuple[str, list[str], list[str]]:
    raw = query.strip()
    norm = raw.lower()
    if not norm:
        return "", [], []

    primary: list[str] = []
    secondary: list[str] = []
    seen_p: set[str] = set()
    seen_s: set[str] = set()

    def add_p(t: str) -> None:
        if t and t not in seen_p:
            seen_p.add(t)
            primary.append(t)

    def add_s(t: str) -> None:
        if t and t not in seen_p and t not in seen_s:
            seen_s.add(t)
            secondary.append(t)

    for m in ASCII_TOK_RE.findall(norm):
        cleaned = m.strip(":./-")
        if len(cleaned) < 2:
            continue
        add_p(cleaned)
        parts = [p for p in re.split(r"[/_.:-]+", cleaned) if len(p) >= 2]
        if len(parts) > 1:
            for p in parts:
                add_s(p)

    for term in DOMAIN_ZH_TERMS:
        if term in norm:
            add_p(term)

    for chunk in ZH_CHUNK_RE.findall(norm):
        if chunk in ZH_STOPWORDS:
            continue
        if len(chunk) <= 6:
            add_p(chunk)
        else:
            add_s(chunk)
        if len(chunk) >= 3:
            for i in range(len(chunk) - 1):
                bg = chunk[i : i + 2]
                if bg not in ZH_STOPWORDS:
                    add_s(bg)

    if not primary and not secondary:
        add_p(norm)

    secondary = [s for s in secondary if s not in seen_p]
    return norm, primary, secondary


def _iter_source_files(include_digests: bool) -> list[tuple[Path, str]]:
    files: list[tuple[Path, str]] = []
    if TEXT_DIR.exists():
        for f in sorted(TEXT_DIR.glob("*.md")):
            kind = "project_design" if f.stem.startswith("RobanLab_Doctor_") else "official_manual"
            files.append((f, kind))
    if include_digests:
        if DIGEST_DIR.exists():
            for f in sorted(DIGEST_DIR.glob("*.md")):
                files.append((f, "source_digest"))
        for quick in ("INDEX.md", "CHECKMAP.md", "CHEATSHEET.md"):
            qf = ROOT / "knowledge" / quick
            if qf.exists():
                files.append((qf, "official_index"))
    return files


def _chunk_file(path: Path, source_kind: str) -> list[dict]:
    lines = path.read_text(encoding="utf-8").splitlines()
    has_pages = any(PAGE_RE.match(l.strip()) for l in lines)
    chunks: list[dict] = []
    cur: dict | None = None
    in_fence = False
    active_heading = path.stem

    def flush() -> None:
        nonlocal cur
        if not cur:
            return
        body = "\n".join(cur["body"]).strip()
        code = "\n".join(cur["code"]).strip()
        if body or code:
            chunks.append({
                "doc": path.stem,
                "sourceKind": source_kind,
                "page": cur["page"],
                "section": cur["section"],
                "bodyLower": body.lower(),
                "codeLower": code.lower(),
                "titleLower": path.stem.lower(),
                "headingLower": cur["section"].lower(),
                "lines": cur["lines"],
            })
        cur = None

    def open_chunk(page: int | None, section: str) -> None:
        nonlocal cur
        flush()
        cur = {"page": page, "section": section, "body": [], "code": [], "lines": []}

    for i, line in enumerate(lines):
        raw = line.strip()
        pm = PAGE_RE.match(raw)
        if pm:
            in_fence = False
            open_chunk(int(pm.group(1)), active_heading)
            continue
        if raw.startswith("```"):
            in_fence = not in_fence
            continue
        hm = None if in_fence else HEADING_RE.match(raw)
        if hm:
            active_heading = hm.group(2).strip()
            if not has_pages and len(hm.group(1)) <= 2:
                open_chunk(None, active_heading)
            elif cur is None:
                open_chunk(None, active_heading)
        if cur is None:
            open_chunk(None, active_heading)
        cleaned = raw if in_fence else strip_md(line)
        if cleaned and cleaned != "---" and not cleaned.startswith("<!--"):
            if in_fence:
                cur["code"].append(cleaned)
            else:
                cur["body"].append(cleaned)
            cur["lines"].append((i + 1, cleaned))
    flush()
    return chunks


def search(
    query: str,
    doc_filter: str | None,
    context: int,
    include_digests: bool = True,
) -> list[dict]:
    norm, primary, secondary = tokenize_query(query)
    if not norm:
        return []

    wants_project = bool(PROJECT_HINT_RE.search(query)) or bool(
        doc_filter and "robanlab" in doc_filter.lower()
    )

    chunks: list[dict] = []
    for f, kind in _iter_source_files(include_digests):
        if doc_filter and doc_filter.lower() not in f.stem.lower():
            continue
        chunks.extend(_chunk_file(f, kind))

    if not chunks:
        return []

    all_terms = primary + secondary
    n_docs = len(chunks)
    df: dict[str, int] = {}
    for t in all_terms:
        df[t] = sum(
            1
            for c in chunks
            if (t in c["titleLower"] or t in c["headingLower"] or t in c["bodyLower"] or t in c["codeLower"])
        )

    scored: list[tuple[float, dict, list[str]]] = []
    for c in chunks:
        score = 0.0
        mp: list[str] = []
        ms: list[str] = []
        if len(norm) >= 2:
            if norm in c["titleLower"]:
                score += 10.0
            if norm in c["headingLower"]:
                score += 8.0
            if norm in c["bodyLower"]:
                score += 12.0
            if norm in c["codeLower"]:
                score += 9.0

        for t in primary:
            idf = math.log(1.0 + (n_docs - df[t] + 0.5) / (df[t] + 0.5))
            tf = (
                c["titleLower"].count(t) * 3.2
                + c["headingLower"].count(t) * 2.4
                + c["bodyLower"].count(t) * 1.6
                + c["codeLower"].count(t) * 1.25
            )
            if tf > 0:
                mp.append(t)
                score += ((tf * 2.2) / (tf + 1.2)) * (1.0 + idf) * 3.0

        for t in secondary:
            idf = math.log(1.0 + (n_docs - df[t] + 0.5) / (df[t] + 0.5))
            tf = (
                c["titleLower"].count(t) * 1.5
                + c["headingLower"].count(t) * 1.2
                + c["bodyLower"].count(t) * 0.9
                + c["codeLower"].count(t) * 0.7
            )
            if tf > 0:
                ms.append(t)
                score += ((tf * 2.0) / (tf + 1.4)) * (1.0 + idf) * 0.9

        if score <= 0:
            continue
        if primary and not mp and len(ms) < 2:
            continue
        if len(primary) >= 2:
            cov = len(mp) / len(primary)
            score *= 0.65 + 0.85 * cov
            if len(mp) == len(primary):
                score += 6.0
        if c["sourceKind"] == "project_design" and not wants_project:
            score *= 0.42
        elif c["sourceKind"] == "official_index":
            score *= 0.88
        scored.append((round(score, 3), c, mp + ms))

    scored.sort(
        key=lambda x: (
            -x[0],
            1 if x[1]["sourceKind"] == "project_design" else 0,
            x[1]["doc"],
            x[1]["page"] or 0,
        )
    )

    hits: list[dict] = []
    seen: set[tuple[str, int | str | None]] = set()
    ctx = max(0, int(context))
    for sc, c, terms in scored:
        key = (c["doc"], c["page"] if c["page"] is not None else c["section"])
        if key in seen:
            continue
        seen.add(key)

        lines = c["lines"]
        best_idx = 0
        best_s = -1.0
        for idx, (_lno, text) in enumerate(lines):
            low = text.lower()
            ls = float(10 if len(norm) >= 2 and norm in low else 0)
            ls += sum(3 for t in primary if t in low)
            ls += sum(1 for t in secondary if t in low)
            if ls > 0 and idx > 0:
                ls += 1.5
            if ls > best_s:
                best_s = ls
                best_idx = idx

        lo = max(0, best_idx - ctx)
        hi = min(len(lines), best_idx + ctx + 2)
        snippet = " ".join(t for _lno, t in lines[lo:hi])[:400]
        hits.append({
            "doc": c["doc"],
            "sourceKind": c["sourceKind"],
            "page": c["page"],
            "section": c["section"],
            "line": lines[best_idx][0] if lines else 1,
            "score": sc,
            "matchedTerms": terms[:8],
            "snippet": snippet,
        })
    return hits


def cmd_list(pages: list[dict] | None) -> int:
    if pages:
        docs: dict[str, dict] = {}
        for p in pages:
            d = docs.setdefault(p["doc"], {
                "slug": p.get("slug", ""),
                "pages": 0,
                "needsLook": 0,
                "figures": 0,
            })
            d["pages"] += 1
            if p.get("needsLook"):
                d["needsLook"] += 1
            if p.get("figure"):
                d["figures"] += 1
        for doc, d in sorted(docs.items()):
            md = TEXT_DIR / f"{d['slug']}.md"
            mark = "" if md.exists() else "  ⚠ 缺 md"
            print(f"{doc}\n    {d['pages']} 页 · 需看图 {d['needsLook']} 页 · "
                  f"已渲染 {d['figures']} 张{mark}")
    else:
        for f in sorted(TEXT_DIR.glob("*.md")):
            n = sum(1 for l in f.read_text(encoding="utf-8").splitlines()
                    if PAGE_RE.match(l.strip()))
            print(f"{f.stem}  {n} 页")

    if DIGEST_DIR.exists():
        digests = sorted(DIGEST_DIR.glob("*.md"))
        if digests:
            print("\n[源码与课程排障摘要 knowledge/source-digests/]")
            for f in digests:
                print(f"  - {f.stem}")
    return 0


def cmd_stats(pages: list[dict] | None) -> int:
    mds = sorted(TEXT_DIR.glob("*.md"))
    digests = sorted(DIGEST_DIR.glob("*.md")) if DIGEST_DIR.exists() else []
    missing = []
    if pages:
        for p in pages:
            if p.get("needsLook") and not p.get("figure"):
                missing.append(f"{p['doc']} p.{p['page']}")
        for p in pages:
            if p.get("figure") and not (ROOT / p["figure"]).exists():
                missing.append(f"{p['doc']} p.{p['page']} (PNG 不存在)")
    total = len(pages) if pages else 0
    print(f"Markdown 文档: {len(mds)}")
    print(f"源码摘要文档: {len(digests)}")
    print(f"总页数: {total}")
    if pages:
        need = sum(1 for p in pages if p.get("needsLook"))
        fig = sum(1 for p in pages if p.get("figure"))
        print(f"需看图页: {need} · 已渲染 PNG: {fig}")
    if missing:
        print("⚠ 问题:")
        for m in missing:
            print("  -", m)
        return 1
    print("✓ 覆盖一致：所有需看图页都有 PNG，所有 PNG 都存在")
    return 0


def main() -> int:
    ap = argparse.ArgumentParser(description="搜索 Roban 官方手册与源码摘要（Markdown，多词打分排序）")
    ap.add_argument("query", nargs="?", help="关键词（支持中英文多词组合）")
    ap.add_argument("--doc", help="只搜索某个文档（文件名片段）")
    ap.add_argument("--context", type=int, default=1, help="片段上下行数（默认 1）")
    ap.add_argument("--limit", type=int, default=20)
    ap.add_argument("--manuals-only", action="store_true", help="只搜 manuals/text，不含源码摘要")
    ap.add_argument("--json", action="store_true")
    ap.add_argument("--pages-only", action="store_true", help="只输出文档与页码")
    ap.add_argument("--list", action="store_true", help="列出所有文档及其页数")
    ap.add_argument("--stats", action="store_true", help="检查 md/图片覆盖率")
    args = ap.parse_args()

    pages = load_pages()
    if args.list:
        return cmd_list(pages)
    if args.stats:
        return cmd_stats(pages)

    if not args.query:
        ap.error("需要 query，或用 --list / --stats")
    if args.limit < 1:
        ap.error("--limit 必须为正整数（>= 1）")
    if args.context < 0:
        ap.error("--context 不能为负数")

    hits = search(args.query, args.doc, args.context, include_digests=not args.manuals_only)
    if args.json:
        print(json.dumps(hits[: args.limit], ensure_ascii=False, indent=2))
        return 0
    if not hits:
        print(f"未找到「{args.query}」；试试 --list 看有哪些文档。")
        return 1

    figs = build_fig_index(pages)
    if args.pages_only:
        seen = []
        for h in hits:
            key = (h["doc"], h["page"])
            if key not in seen:
                seen.append(key)
        for doc, page in seen[: args.limit]:
            loc = f"p.{page}" if page is not None else "摘要"
            print(f"《{doc}》 {loc}")
        return 0

    for h in hits[: args.limit]:
        fig = figs.get((h["doc"], h["page"])) if h["page"] is not None else None
        tag = f"  [图: {fig}]" if fig else ""
        loc = f"p.{h['page']}" if h["page"] is not None else f"§{h.get('section') or '摘要'}"
        print(f"《{h['doc']}》 {loc} (score={h['score']}): {h['snippet']}{tag}")
    if len(hits) > args.limit:
        print(f"… 共 {len(hits)} 处命中，已显示前 {args.limit} 条")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
