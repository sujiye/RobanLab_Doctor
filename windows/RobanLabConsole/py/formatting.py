# -*- coding: utf-8 -*-
"""格式化工具：与 SwiftUI 版 Formatters.swift 保持一致。"""
import os
import re
from datetime import datetime, timezone

from PySide6.QtCore import QObject, Slot


def parse_iso_ms(value):
    if not value:
        return None
    text = str(value).strip()
    if not text:
        return None
    try:
        iso = text.replace("Z", "+00:00")
        dt = datetime.fromisoformat(iso)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return int(dt.timestamp() * 1000)
    except Exception:
        return None


def now_ms():
    return int(datetime.now().timestamp() * 1000)


def _dt(ms):
    if ms is None:
        return None
    try:
        v = float(ms)
    except Exception:
        return None
    if v <= 0:
        return None
    if v > 1e12:  # epoch milliseconds
        return datetime.fromtimestamp(v / 1000.0)
    return datetime.fromtimestamp(v)


class Fmt(QObject):
    @Slot('qint64', result=str)
    def clock(self, ms):
        dt = _dt(ms)
        return dt.strftime("%H:%M") if dt else ""

    @Slot('qint64', result=str)
    def dateString(self, ms):
        dt = _dt(ms)
        return dt.strftime("%Y/%m/%d") if dt else ""

    @Slot('qint64', result=str)
    def dateTime(self, ms):
        dt = _dt(ms)
        return dt.strftime("%Y/%m/%d %H:%M") if dt else ""

    @Slot(str, result=str)
    def dateTimeIso(self, iso):
        ms = parse_iso_ms(iso)
        return self.dateTime(ms) if ms is not None else (iso or "")

    @Slot('qint64', result=str)
    def relative(self, ms):
        dt = _dt(ms)
        if not dt:
            return ""
        diff = max(0.0, (datetime.now() - dt).total_seconds())
        minutes = int(diff / 60)
        if minutes < 1:
            return "刚刚"
        if minutes < 60:
            return f"{minutes} 分钟前"
        hours = minutes // 60
        if hours < 24:
            return f"{hours} 小时前"
        days = hours // 24
        if days == 1:
            return "昨天"
        if days < 7:
            return f"{days} 天前"
        return self.dateString(ms)

    @Slot(str, result=str)
    def relativeIso(self, iso):
        ms = parse_iso_ms(iso)
        return self.relative(ms) if ms is not None else ""

    @Slot('qint64', result=str)
    def relativeMsOrIso(self, ms):
        return self.relative(ms)

    @Slot('qint64', result=str)
    def duration(self, ms):
        if ms is None:
            return ""
        try:
            value = float(ms)
        except Exception:
            return ""
        if value < 0:
            return ""
        if value < 1000:
            return f"{int(round(value))} ms"
        if value < 60000:
            seconds = value / 1000.0
            return f"{seconds:.1f} s" if seconds < 10 else f"{seconds:.0f} s"
        minutes = int(value / 60000)
        seconds = int((value % 60000) / 1000)
        return f"{minutes}m {seconds}s"

    @Slot('qint64', result=str)
    def elapsedSince(self, started_ms):
        if not started_ms:
            return ""
        return self.duration(max(0, now_ms() - int(started_ms)))

    @Slot('QVariant', result=str)
    def bytes(self, value):
        if value is None:
            return "0 B"
        try:
            v = float(value)
        except Exception:
            return "0 B"
        if v <= 0:
            return "0 B"
        if v < 1024:
            return f"{int(v)} B"
        if v < 1024 * 1024:
            return f"{v / 1024:.1f} KB"
        return f"{v / 1024 / 1024:.1f} MB"

    @Slot('QVariant', 'qint64', result=str)
    def number(self, value, digits=0):
        if value is None:
            return "—"
        try:
            v = float(value)
        except Exception:
            return "—"
        if v != v or v in (float("inf"), float("-inf")):
            return "—"
        return f"{v:.{int(digits)}f}"

    @Slot('QVariant', 'qint64', result=str)
    def signedNumber(self, value, digits=2):
        if value is None:
            return "—"
        try:
            v = float(value)
        except Exception:
            return "—"
        if v != v:
            return "—"
        text = f"{v:.{int(digits)}f}"
        return ("+" + text) if v > 0 else text

    @Slot(str, result=str)
    def fileName(self, path):
        if not path:
            return ""
        return re.split(r"[\\/]", str(path))[-1]

    @Slot(str, 'qint64', result=str)
    def truncate(self, text, max_len):
        text = "" if text is None else str(text)
        n = int(max_len)
        if len(text) <= n:
            return text
        return text[: max(0, n - 1)] + "…"

    @Slot('qint64', result=str)
    def planAgeMinutes(self, at_ms):
        if not at_ms:
            return "—"
        return str(max(0, int((now_ms() - int(at_ms)) / 60000)))

    @Slot('qint64', result=bool)
    def planFresh(self, at_ms):
        if not at_ms:
            return False
        return (now_ms() - int(at_ms)) < 20 * 60 * 1000

    @Slot('qint64', result=str)
    def clockNow(self):
        return datetime.now().strftime("%H:%M")
