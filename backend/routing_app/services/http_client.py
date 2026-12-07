"""Shared thread-safe HTTP session utilities for external geospatial & weather providers."""
from __future__ import annotations

import threading

import requests
from django.conf import settings
from requests.adapters import HTTPAdapter
from urllib3.util.retry import Retry

_thread_local = threading.local()


def get_http_session() -> requests.Session:
    """Return a per-thread pooled requests.Session with keep-alive, gzip, and transient retries."""
    session = getattr(_thread_local, "session", None)
    if session is None:
        session = requests.Session()
        retry = Retry(
            total=1,
            connect=1,
            read=0,
            backoff_factor=0.25,
            status_forcelist=(502, 503, 504),
            allowed_methods=frozenset({"GET", "POST"}),
        )
        adapter = HTTPAdapter(pool_connections=8, pool_maxsize=8, max_retries=retry)
        session.mount("https://", adapter)
        session.mount("http://", adapter)
        session.headers.update(
            {
                "User-Agent": settings.APP_USER_AGENT,
                "Accept-Encoding": "gzip, deflate",
            }
        )
        _thread_local.session = session
    return session
