# -*- coding: utf-8 -*-
"""极简 Markdown 块级解析器：移植自 SwiftUI 版 Markdown.swift。"""
import re


def _is_table_separator(line):
    return re.match(r"^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$", line) is not None


def _is_block_start(line, next_line=None):
    trimmed = line.strip()
    if not trimmed:
        return True
    if re.match(r"^#{1,4}\s+", line):
        return True
    if re.match(r"^\s*([-*_])\1{2,}\s*$", line):
        return True
    if re.match(r"^(?:>|&gt;)\s?", line):
        return True
    if re.match(r"^\s*[-*+]\s+", line):
        return True
    if re.match(r"^\s*\d+[.)]\s+", line):
        return True
    if "\x00BLOCK" in line:
        return True
    if "|" in line and next_line is not None and _is_table_separator(next_line):
        return True
    return False


def _split_row(line):
    text = line.strip()
    if text.startswith("|"):
        text = text[1:]
    if text.endswith("|"):
        text = text[:-1]
    text = text.replace("\\|", "\x01")
    cells = text.split("|")
    return [c.strip().replace("\x01", "|") for c in cells]


def parse_markdown(source):
    normalized = (source or "").replace("\r\n", "\n").replace("\r", "\n")
    code_blocks = []
    text_lines = []
    buffer = []
    in_code = False
    for line in normalized.split("\n"):
        if line.startswith("```"):
            if in_code:
                code_blocks.append("\n".join(buffer))
                buffer = []
                in_code = False
                text_lines.append(f"\x00BLOCK{len(code_blocks) - 1}\x00")
            else:
                in_code = True
            continue
        if in_code:
            buffer.append(line)
        else:
            text_lines.append(line)
    if in_code and buffer:
        code_blocks.append("\n".join(buffer))
        text_lines.append(f"\x00BLOCK{len(code_blocks) - 1}\x00")

    lines = text_lines
    blocks = []
    index = 0
    list_type = None

    def close_list():
        nonlocal list_type
        list_type = None

    while index < len(lines):
        line = lines[index]
        trimmed = line.strip()

        m = re.match(r"^\x00BLOCK(\d+)\x00$", trimmed)
        if m:
            n = int(m.group(1))
            if n < len(code_blocks):
                blocks.append({"type": "code", "lang": "text", "code": code_blocks[n]})
            close_list()
            index += 1
            continue

        if not trimmed:
            close_list()
            index += 1
            continue

        m = re.match(r"^(#{1,4})\s+(.*)$", line)
        if m:
            blocks.append({"type": "heading", "level": len(m.group(1)), "text": m.group(2).strip()})
            close_list()
            index += 1
            continue

        if re.match(r"^\s*([-*_])\1{2,}\s*$", line):
            blocks.append({"type": "rule"})
            close_list()
            index += 1
            continue

        if "|" in line and index + 1 < len(lines) and _is_table_separator(lines[index + 1]):
            header = _split_row(line)
            index += 2
            rows = []
            while index < len(lines) and "|" in lines[index] and lines[index].strip():
                rows.append(_split_row(lines[index]))
                index += 1
            blocks.append({"type": "table", "header": header, "rows": rows})
            close_list()
            continue

        if re.match(r"^(?:>|&gt;)\s?", line):
            quote = []
            while index < len(lines) and re.match(r"^(?:>|&gt;)\s?", lines[index]):
                quote.append(re.sub(r"^(?:>|&gt;)\s?", "", lines[index]))
                index += 1
            blocks.append({"type": "quote", "lines": quote})
            close_list()
            continue

        m = re.match(r"^\s*[-*+]\s+(.*)$", line)
        if m:
            item = m.group(1)
            if list_type is False and blocks and blocks[-1].get("type") == "list" and not blocks[-1].get("ordered"):
                blocks[-1]["items"].append(item)
            else:
                blocks.append({"type": "list", "items": [item], "ordered": False})
            list_type = False
            index += 1
            continue

        m = re.match(r"^\s*\d+[.)]\s+(.*)$", line)
        if m:
            item = m.group(1)
            if list_type is True and blocks and blocks[-1].get("type") == "list" and blocks[-1].get("ordered"):
                blocks[-1]["items"].append(item)
            else:
                blocks.append({"type": "list", "items": [item], "ordered": True})
            list_type = True
            index += 1
            continue

        paragraph = [line]
        index += 1
        while index < len(lines):
            nxt = lines[index]
            if not nxt.strip():
                break
            if _is_block_start(nxt, lines[index + 1] if index + 1 < len(lines) else None):
                break
            paragraph.append(nxt)
            index += 1
        blocks.append({"type": "paragraph", "text": "\n".join(paragraph)})
    return blocks
