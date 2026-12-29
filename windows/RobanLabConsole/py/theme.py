# -*- coding: utf-8 -*-
"""QML 调色板：与 SwiftUI 版 Theme.swift 的浅色/深色调色板一致。"""
from PySide6.QtCore import QObject, Property, Signal
from PySide6.QtGui import QColor

LIGHT = {
    "bg": "#F3F3EA", "panel": "#FBFBF4", "panelAlt": "#EEEEE2",
    "text": "#15180F", "muted": "#5D6350", "faint": "#8A8F7B",
    "line": "#D5D6C6", "lineStrong": "#B9BBA7",
    "accent": "#C5E801", "accentFg": "#4C7A1E", "accentInk": "#101400",
    "orange": "#FF5C00", "red": "#C93A2B", "amber": "#B97E00",
    "blue": "#2F5C9E", "violet": "#6A4FA3",
    "ok": "#4C7A1E", "warn": "#B97E00", "unknown": "#2F5C9E",
    "terminalBg": "#15180F", "terminalText": "#DCE3C8",
}

DARK = {
    "bg": "#0D0F0B", "panel": "#15180F", "panelAlt": "#1B1F15",
    "text": "#ECEEDF", "muted": "#9DA38D", "faint": "#6E7462",
    "line": "#2B3020", "lineStrong": "#3D432F",
    "accent": "#C5E801", "accentFg": "#C5E801", "accentInk": "#101400",
    "orange": "#FF5C00", "red": "#E05A4C", "amber": "#D9A62E",
    "blue": "#7EA3D8", "violet": "#A88BD4",
    "ok": "#9DBE5A", "warn": "#D9A62E", "unknown": "#7EA3D8",
    "terminalBg": "#0A0C08", "terminalText": "#DCE3C8",
}


class Palette(QObject):
    changed = Signal()

    def __init__(self, theme="light", parent=None):
        super().__init__(parent)
        self._theme = "dark" if theme == "dark" else "light"
        self._colors = {k: QColor(v) for k, v in (DARK if self._theme == "dark" else LIGHT).items()}

    @Property(str, notify=changed)
    def mode(self):
        return self._theme

    def set_theme(self, theme):
        theme = "dark" if theme == "dark" else "light"
        if theme == self._theme:
            return
        self._theme = theme
        src = DARK if theme == "dark" else LIGHT
        self._colors = {k: QColor(v) for k, v in src.items()}
        self.changed.emit()

    @Property(QColor, notify=changed)
    def bg(self): return self._colors["bg"]
    @Property(QColor, notify=changed)
    def panel(self): return self._colors["panel"]
    @Property(QColor, notify=changed)
    def panelAlt(self): return self._colors["panelAlt"]
    @Property(QColor, notify=changed)
    def text(self): return self._colors["text"]
    @Property(QColor, notify=changed)
    def muted(self): return self._colors["muted"]
    @Property(QColor, notify=changed)
    def faint(self): return self._colors["faint"]
    @Property(QColor, notify=changed)
    def line(self): return self._colors["line"]
    @Property(QColor, notify=changed)
    def lineStrong(self): return self._colors["lineStrong"]
    @Property(QColor, notify=changed)
    def accent(self): return self._colors["accent"]
    @Property(QColor, notify=changed)
    def accentFg(self): return self._colors["accentFg"]
    @Property(QColor, notify=changed)
    def accentInk(self): return self._colors["accentInk"]
    @Property(QColor, notify=changed)
    def orange(self): return self._colors["orange"]
    @Property(QColor, notify=changed)
    def red(self): return self._colors["red"]
    @Property(QColor, notify=changed)
    def amber(self): return self._colors["amber"]
    @Property(QColor, notify=changed)
    def blue(self): return self._colors["blue"]
    @Property(QColor, notify=changed)
    def violet(self): return self._colors["violet"]
    @Property(QColor, notify=changed)
    def ok(self): return self._colors["ok"]
    @Property(QColor, notify=changed)
    def warn(self): return self._colors["warn"]
    @Property(QColor, notify=changed)
    def unknown(self): return self._colors["unknown"]
    @Property(QColor, notify=changed)
    def terminalBg(self): return self._colors["terminalBg"]
    @Property(QColor, notify=changed)
    def terminalText(self): return self._colors["terminalText"]
