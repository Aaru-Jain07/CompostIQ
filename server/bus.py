"""Tiny in-process pub/sub for Server-Sent Events (live dashboards, toasts, field activity)."""
import json
import queue
import threading

_subs = []
_lock = threading.Lock()


def subscribe():
    qu = queue.Queue(maxsize=200)
    with _lock:
        _subs.append(qu)
    return qu


def unsubscribe(qu):
    with _lock:
        if qu in _subs:
            _subs.remove(qu)


def publish(kind, data=None):
    msg = json.dumps({"kind": kind, "data": data or {}}, ensure_ascii=False, default=str)
    with _lock:
        for qu in list(_subs):
            try:
                qu.put_nowait(msg)
            except queue.Full:
                pass
