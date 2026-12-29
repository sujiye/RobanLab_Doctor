# -*- coding: utf-8 -*-
"""与 client/server.js 通信的 API 客户端（JSON + SSE）。"""
import json
import threading
from urllib.parse import urlencode, urlparse, urlunparse

import requests


class APIError(Exception):
    def __init__(self, message, status=None, code=None, data=None):
        super().__init__(message)
        self.message = message
        self.status = status
        self.code = code
        self.data = data or {}


def _normalize_base(url):
    text = (url or "http://127.0.0.1:8790").strip()
    if not text.startswith("http://") and not text.startswith("https://"):
        text = "http://" + text
    return text.rstrip("/")


class APIClient:
    def __init__(self, base_url="http://127.0.0.1:8790"):
        self.base_url = _normalize_base(base_url)
        self._http = requests.Session()
        self._http.headers.update({"Accept": "application/json"})

    def update_base_url(self, url):
        self.base_url = _normalize_base(url)

    def make_url(self, path, query=None):
        base = self.base_url + path
        if query:
            q = urlencode({k: v for k, v in query.items() if v is not None})
            if q:
                base += ("&" if "?" in base else "?") + q
        return base

    def image_url(self, path):
        return self.make_url("/api/image", {"path": path})

    @staticmethod
    def _parse_error(data, status):
        message = f"请求失败（HTTP {status or 0}）"
        code = None
        obj = None
        if isinstance(data, (dict, list)):
            obj = data
        elif isinstance(data, (bytes, bytearray)):
            try:
                obj = json.loads(data.decode("utf-8", "replace"))
            except Exception:
                obj = None
        elif isinstance(data, str):
            try:
                obj = json.loads(data)
            except Exception:
                obj = None
        if isinstance(obj, dict):
            message = obj.get("error") or message
            code = obj.get("code")
        return APIError(message, status=status, code=code, data=obj if isinstance(obj, dict) else {})

    def _request(self, method, path, query=None, body=None, timeout=30):
        url = self.make_url(path, query)
        try:
            if body is None:
                resp = self._http.request(method, url, timeout=timeout)
            else:
                resp = self._http.request(method, url, json=body, timeout=timeout)
        except requests.Timeout:
            raise APIError("请求超时：本地服务可能仍在执行，请稍后刷新确认，不要重复提交", code="CLIENT_TIMEOUT")
        except requests.RequestException:
            raise APIError("无法连接本地客户端服务，请确认 node client/server.js 仍在运行")
        data = None
        if resp.content:
            try:
                data = resp.json()
            except Exception:
                data = resp.text
        if resp.status_code < 200 or resp.status_code >= 300:
            raise self._parse_error(data, resp.status_code)
        if isinstance(data, dict) and data.get("ok") is False:
            raise self._parse_error(data, resp.status_code)
        return data if data is not None else {}

    def get(self, path, query=None, timeout=30):
        return self._request("GET", path, query=query, timeout=timeout)

    def post(self, path, body=None, timeout=30):
        return self._request("POST", path, body=body if body is not None else {}, timeout=timeout)

    def delete(self, path, query=None, timeout=30):
        return self._request("DELETE", path, query=query, timeout=timeout)

    @staticmethod
    def _iter_sse(resp):
        """按字节切行、空行分帧，只取 data: 行。"""
        buffer = b""
        data_lines = []
        for chunk in resp.iter_content(chunk_size=1024):
            if not chunk:
                continue
            buffer += chunk
            while b"\n" in buffer:
                raw, buffer = buffer.split(b"\n", 1)
                line = raw.rstrip(b"\r").decode("utf-8", "replace").strip()
                if not line:
                    if data_lines:
                        yield "\n".join(data_lines)
                        data_lines = []
                    continue
                if line.startswith(":"):
                    continue
                if line.startswith("data:"):
                    value = line[5:]
                    if value.startswith(" "):
                        value = value[1:]
                    data_lines.append(value)
        if buffer:
            line = buffer.rstrip(b"\r").decode("utf-8", "replace").strip()
            if line.startswith("data:"):
                value = line[5:]
                if value.startswith(" "):
                    value = value[1:]
                data_lines.append(value)
        if data_lines:
            yield "\n".join(data_lines)

    def _stream_request(self, method, path, body=None, cancel_event=None, holder=None):
        url = self.make_url(path)
        try:
            if body is None:
                resp = self._http.request(method, url, stream=True, timeout=(10, 3600))
            else:
                resp = self._http.request(method, url, json=body, stream=True, timeout=(10, 3600))
        except requests.RequestException:
            raise APIError("无法连接本地客户端服务，请确认 node client/server.js 仍在运行")
        if holder is not None:
            holder["resp"] = resp
        if resp.status_code < 200 or resp.status_code >= 300:
            try:
                raw = resp.content
            except Exception:
                raw = b""
            resp.close()
            raise self._parse_error(raw, resp.status_code)
        try:
            for payload in self._iter_sse(resp):
                if cancel_event is not None and cancel_event.is_set():
                    break
                try:
                    yield json.loads(payload)
                except Exception:
                    continue
        finally:
            try:
                resp.close()
            except Exception:
                pass
            if holder is not None:
                holder.pop("resp", None)

    def run_events(self, run_id, cancel_event=None):
        return self._stream_request("GET", f"/api/runs/{run_id}/events", cancel_event=cancel_event)

    def chat(self, body, cancel_event=None, holder=None):
        return self._stream_request("POST", "/api/chat", body=body, cancel_event=cancel_event, holder=holder)
