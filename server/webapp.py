"""WatchParty Web App (PWA) static host, Safari session persistence, plugin fetch relay & HLS/MP4 stream proxy.

Standard library only, designed for the low-RAM UpCloud VPS (MemoryMax=64M):
- Serves static PWA files from <BASE>/web under /web/ with SPA fallback and safe cache rules.
- Persists GoTrue refresh tokens in an HttpOnly SameSite=Lax cookie (/v1/web/session) so iOS Safari's
  7-day storage eviction never logs Home Screen PWA users out.
- Authenticated /v1/web/fetch relay lets the browser Web Worker execute German Providers plugins and
  query addons/metadata/EPG without CORS or ISP DNS blocks, with strict SSRF checks on every hop.
- Opaque per-session stream tickets (/v1/web/stream-ticket -> /v1/web/s/<ticket>/...) proxy HLS
  playlists (rewriting variant, segment, #EXT-X-MEDIA audio, #EXT-X-MAP init, and #EXT-X-KEY URIs)
  and MP4 byte-ranges (206 Partial Content + HEAD + optional attachment download) in 64 KB chunks so
  Safari iOS <video>, AirPlay, and Picture-in-Picture work without needing Authorization headers.
"""

from collections import OrderedDict
import base64
import gzip
import ipaddress
import json
import mimetypes
import re
import secrets
import socket
import ssl
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import zlib
from pathlib import Path

DEFAULT_UA = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 "
    "(KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36"
)

ALLOWED_PORTS = {None, 80, 443, 8080, 8443, 8880}
ALLOWED_PORT_RANGE = range(2052, 2097)
ALLOWED_PORT_RANGE_2 = range(8000, 9000)

ALLOWED_REQ_HEADERS = {
    "user-agent",
    "referer",
    "origin",
    "accept",
    "accept-language",
    "cookie",
    "range",
    "content-type",
    "x-requested-with",
    "x-client-id",
    "authorization",
}

MAX_FETCH_BYTES = 3 * 1024 * 1024
MAX_LARGE_FETCH_BYTES = 8 * 1024 * 1024
MAX_PLAYLIST_BYTES = 2 * 1024 * 1024
STREAM_CHUNK = 64 * 1024
TICKET_TTL = 6 * 3600
MAX_TICKETS = 300
MAX_REDIRECTS = 6
FETCH_LIMIT_PER_MIN = 360
SESSION_COOKIE = "wp_web_rt"
SESSION_COOKIE_TTL = 180 * 24 * 3600

_URI_ATTR_RE = re.compile(r'URI="([^"]+)"')
_SAFE_FILENAME_RE = re.compile(r"[^A-Za-z0-9._ -]+")

MIME_OVERRIDES = {
    ".html": "text/html; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".mjs": "application/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".webmanifest": "application/manifest+json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".ico": "image/x-icon",
    ".woff2": "font/woff2",
    ".txt": "text/plain; charset=utf-8",
}


class WebError(Exception):
    def __init__(self, status: int, code: str, detail: str = ""):
        super().__init__(detail or code)
        self.status = status
        self.code = code
        self.detail = detail


def _port_allowed(port) -> bool:
    return port in ALLOWED_PORTS or (port in ALLOWED_PORT_RANGE) or (port in ALLOWED_PORT_RANGE_2)


def _ip_is_public(addr: str) -> bool:
    try:
        ip = ipaddress.ip_address(addr.split("%", 1)[0])
    except ValueError:
        return False
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None:
        ip = ip.ipv4_mapped
    return bool(
        ip.is_global
        and not ip.is_private
        and not ip.is_loopback
        and not ip.is_link_local
        and not ip.is_multicast
        and not ip.is_reserved
        and not ip.is_unspecified
    )


def validate_url(raw_url: str, *, allow_private: bool = False) -> str:
    """Validates an external HTTP(S) URL and blocks private/loopback/link-local destinations."""
    if not isinstance(raw_url, str):
        raise WebError(400, "invalid_url")
    url = raw_url.strip()
    if not url or len(url) > 4096 or any(c in url for c in ("\r", "\n", "\x00")):
        raise WebError(400, "invalid_url")
    parsed = urllib.parse.urlsplit(url)
    if parsed.scheme.lower() not in ("http", "https"):
        raise WebError(400, "unsupported_scheme")
    host = (parsed.hostname or "").strip().lower()
    if not host:
        raise WebError(400, "invalid_host")
    if not allow_private:
        if host == "localhost" or host.endswith((".localhost", ".local", ".internal")):
            raise WebError(403, "blocked_host")
        if not _port_allowed(parsed.port):
            raise WebError(403, "blocked_port")
        try:
            infos = socket.getaddrinfo(host, parsed.port or (443 if parsed.scheme == "https" else 80), type=socket.SOCK_STREAM)
        except OSError:
            raise WebError(502, "dns_failed")
        if not infos:
            raise WebError(502, "dns_failed")
        for info in infos:
            if not _ip_is_public(info[4][0]):
                raise WebError(403, "blocked_ip")
    return url


def sanitize_headers(raw_headers, *, default_ua: bool = True) -> dict:
    out = {}
    if isinstance(raw_headers, dict):
        for k, v in raw_headers.items():
            if not isinstance(k, str) or v is None:
                continue
            lk = k.strip().lower()
            if lk not in ALLOWED_REQ_HEADERS:
                continue
            sv = str(v).replace("\r", "").replace("\n", "").strip()
            if sv:
                out[k.strip()] = sv[:2048]
    if default_ua and not any(k.lower() == "user-agent" for k in out):
        out["User-Agent"] = DEFAULT_UA
    return out


def b64u_encode(text: str) -> str:
    return base64.urlsafe_b64encode(text.encode("utf-8")).decode("ascii").rstrip("=")


def b64u_decode(token: str) -> str:
    pad = "=" * (-len(token) % 4)
    return base64.urlsafe_b64decode(token + pad).decode("utf-8")


def rewrite_hls_playlist(text: str, base_url: str, ticket: str) -> str:
    """Rewrites every segment, nested playlist, audio track (#EXT-X-MEDIA), init (#EXT-X-MAP) and key URI."""

    def proxy_uri(raw: str) -> str:
        abs_url = urllib.parse.urljoin(base_url, raw.strip())
        return f"/v1/web/s/{ticket}/r/{b64u_encode(abs_url)}"

    out_lines = []
    for raw_line in text.replace("\r\n", "\n").replace("\r", "\n").split("\n"):
        stripped = raw_line.strip()
        if not stripped:
            out_lines.append("")
            continue
        if stripped.startswith("#"):
            if 'URI="' in raw_line:
                raw_line = _URI_ATTR_RE.sub(lambda m: f'URI="{proxy_uri(m.group(1))}"', raw_line)
            out_lines.append(raw_line)
        else:
            out_lines.append(proxy_uri(stripped))
    return "\n".join(out_lines)


def sanitize_filename(name: str, fallback: str = "WatchParty.mp4") -> str:
    cleaned = _SAFE_FILENAME_RE.sub("", str(name or "")).strip(" ._-")
    if not cleaned:
        return fallback
    if not cleaned.lower().endswith((".mp4", ".m4v", ".mkv", ".webm")):
        cleaned += ".mp4"
    return cleaned[:140]


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _open_checked(
    url: str,
    *,
    method: str = "GET",
    headers: dict = None,
    body: bytes = None,
    timeout: float = 15.0,
    follow_redirects: bool = True,
    allow_private: bool = False,
):
    """Performs an HTTP(S) request while validating every redirect hop against SSRF rules."""
    current_url = validate_url(url, allow_private=allow_private)
    req_headers = dict(headers or {})
    if not any(k.lower() == "accept-encoding" for k in req_headers):
        req_headers["Accept-Encoding"] = "gzip, deflate"

    ctx = ssl.create_default_context()
    opener = urllib.request.build_opener(
        _NoRedirect(),
        urllib.request.HTTPSHandler(context=ctx),
    )

    cur_method = method.upper()
    cur_body = body

    for _ in range(MAX_REDIRECTS + 1):
        req = urllib.request.Request(current_url, data=cur_body, headers=req_headers, method=cur_method)
        try:
            resp = opener.open(req, timeout=timeout)
            return resp, current_url
        except urllib.error.HTTPError as err:
            if follow_redirects and err.code in (301, 302, 303, 307, 308):
                loc = err.headers.get("Location")
                err.close()
                if not loc:
                    return err, current_url
                next_url = urllib.parse.urljoin(current_url, loc)
                current_url = validate_url(next_url, allow_private=allow_private)
                if err.code == 303 or (err.code in (301, 302) and cur_method == "POST"):
                    cur_method = "GET"
                    cur_body = None
                continue
            return err, current_url
        except urllib.error.URLError as err:
            raise WebError(502, "upstream_failed", str(err.reason)[:160])
        except TimeoutError:
            raise WebError(504, "upstream_timeout")
        except OSError as err:
            raise WebError(502, "upstream_error", str(err)[:160])

    raise WebError(502, "too_many_redirects")


def _decode_body(raw: bytes, encoding: str) -> bytes:
    enc = (encoding or "").lower().strip()
    if not raw:
        return raw
    try:
        if enc == "gzip":
            return gzip.decompress(raw)
        if enc == "deflate":
            try:
                return zlib.decompress(raw)
            except zlib.error:
                return zlib.decompress(raw, -zlib.MAX_WBITS)
    except OSError:
        return raw
    return raw


def _looks_like_hls(url: str, content_type: str, head: bytes = b"") -> bool:
    ct = (content_type or "").lower()
    if "mpegurl" in ct or "vnd.apple.mpegurl" in ct:
        return True
    if head.lstrip().startswith(b"#EXTM3U"):
        return True
    path = urllib.parse.urlsplit(url).path.lower()
    return path.endswith(".m3u8") or path.endswith(".m3u")


def _guess_media_ctype(url: str, upstream_ct: str) -> str:
    ct = (upstream_ct or "").split(";", 1)[0].strip().lower()
    path = urllib.parse.urlsplit(url).path.lower()
    if ct and ct not in ("application/octet-stream", "binary/octet-stream", "text/plain"):
        return upstream_ct
    if path.endswith(".m3u8"):
        return "application/vnd.apple.mpegurl; charset=utf-8"
    if path.endswith(".mp4") or path.endswith(".m4v"):
        return "video/mp4"
    if path.endswith(".m4s"):
        return "video/iso.segment"
    if path.endswith(".m4a"):
        return "audio/mp4"
    if path.endswith(".ts"):
        return "video/mp2t"
    if path.endswith(".aac"):
        return "audio/aac"
    if path.endswith(".vtt"):
        return "text/vtt; charset=utf-8"
    if path.endswith(".webm"):
        return "video/webm"
    return upstream_ct or "application/octet-stream"


class WebApp:
    """Stateful helper mounted inside server.py for /web/*, /v1/web/*, and /party/*."""

    def __init__(self, base: Path, public_url: str, *, allow_private: bool = False):
        self.base = Path(base)
        self.web_dir = (self.base / "web").resolve()
        self.public_url = public_url.rstrip("/")
        self.allow_private = allow_private
        self._lock = threading.Lock()
        self._tickets: OrderedDict = OrderedDict()
        self._rates: dict = {}

    def _rate_ok(self, key: str, limit: int, window: int = 60) -> bool:
        now = time.time()
        with self._lock:
            stamps = [t for t in self._rates.get(key, []) if t > now - window]
            if len(stamps) >= limit:
                self._rates[key] = stamps
                return False
            stamps.append(now)
            self._rates[key] = stamps
            return True

    # ---- static PWA files (/web and /web/*) ---------------------------------

    def serve_static(self, handler, path: str, head_only: bool = False) -> None:
        if path == "/web":
            handler.send_response(302)
            handler.send_header("Location", "/web/")
            handler.send_header("Content-Length", "0")
            handler.end_headers()
            return
        rel = path[len("/web/"):].lstrip("/") if path.startswith("/web/") else ""
        if not rel:
            rel = "index.html"
        if not self.web_dir.is_dir():
            return handler.send_json(503, {"error": "web_not_installed"})

        candidate = (self.web_dir / rel).resolve()
        try:
            candidate.relative_to(self.web_dir)
        except ValueError:
            return handler.send_json(404, {"error": "not_found"})

        if not candidate.is_file():
            # SPA fallback for client routes like /web/title/..., /web/party/..., /web/friends
            if "." not in Path(rel).name:
                candidate = (self.web_dir / "index.html").resolve()
            if not candidate.is_file():
                return handler.send_json(404, {"error": "not_found"})

        suffix = candidate.suffix.lower()
        ctype = MIME_OVERRIDES.get(suffix) or mimetypes.guess_type(candidate.name)[0] or "application/octet-stream"
        is_immutable = "assets" in candidate.relative_to(self.web_dir).parts
        cache = "public, max-age=31536000, immutable" if is_immutable else "no-cache"
        data = candidate.read_bytes()

        handler.send_response(200)
        handler.send_header("Content-Type", ctype)
        handler.send_header("Content-Length", str(len(data)))
        handler.send_header("Cache-Control", cache)
        handler.send_header("X-Content-Type-Options", "nosniff")
        handler.send_header("Referrer-Policy", "no-referrer")
        if candidate.name == "sw.js":
            handler.send_header("Service-Worker-Allowed", "/web/")
        if suffix == ".html":
            handler.send_header("X-Frame-Options", "SAMEORIGIN")
            handler.send_header(
                "Content-Security-Policy",
                "default-src 'self'; "
                "script-src 'self' 'unsafe-eval' blob:; "
                "worker-src 'self' blob:; "
                "style-src 'self' 'unsafe-inline'; "
                "img-src 'self' https: data: blob:; "
                "media-src 'self' https: blob:; "
                "connect-src 'self' https: wss: ws: blob:; "
                "frame-src 'self' https://www.youtube.com https://www.youtube-nocookie.com; "
                "font-src 'self' data:; "
                "base-uri 'self'",
            )
        handler.end_headers()
        if not head_only:
            handler.wfile.write(data)

    # ---- Safari 180-day HttpOnly session persistence (/v1/web/session) ------

    def _cookie_flags(self, handler) -> str:
        proto = (handler.headers.get("X-Forwarded-Proto") or "").lower()
        secure = "; Secure" if (proto == "https" or self.public_url.startswith("https://")) else ""
        host = (handler.headers.get("Host") or "").lower()
        if host.startswith(("127.0.0.1", "localhost")):
            secure = ""
        return f"Path=/; HttpOnly; SameSite=Lax{secure}"

    def _read_cookie(self, handler) -> str:
        raw = handler.headers.get("Cookie", "")
        m = re.search(rf"(?:^|;\s*){SESSION_COOKIE}=([A-Za-z0-9._~-]+)", raw)
        return m.group(1) if m else ""

    def handle_session(self, handler, method: str, compat) -> None:
        if method == "POST":
            claims = compat.current_claims(handler.headers)
            if claims is None:
                return handler.send_json(401, {"error": "unauthorized"})
            body = handler.read_json()
            rt = str(body.get("refresh_token") or "").strip()
            if not rt or len(rt) > 256 or any(c in rt for c in (";", "\r", "\n", " ")):
                return handler.send_json(400, {"error": "invalid_refresh_token"})
            raw = json.dumps({"ok": True}, separators=(",", ":")).encode("utf-8")
            handler.send_response(200)
            handler.send_header("Content-Type", "application/json")
            handler.send_header("Content-Length", str(len(raw)))
            handler.send_header("Cache-Control", "no-store")
            handler.send_header("Set-Cookie", f"{SESSION_COOKIE}={rt}; Max-Age={SESSION_COOKIE_TTL}; {self._cookie_flags(handler)}")
            handler.end_headers()
            handler.wfile.write(raw)
            return

        if method == "DELETE":
            raw = json.dumps({"ok": True}, separators=(",", ":")).encode("utf-8")
            handler.send_response(200)
            handler.send_header("Content-Type", "application/json")
            handler.send_header("Content-Length", str(len(raw)))
            handler.send_header("Cache-Control", "no-store")
            handler.send_header("Set-Cookie", f"{SESSION_COOKIE}=; Max-Age=0; {self._cookie_flags(handler)}")
            handler.end_headers()
            handler.wfile.write(raw)
            return

        if method == "GET":
            rt = self._read_cookie(handler)
            if not rt:
                return handler.send_json(200, {"authenticated": False})
            req_body = json.dumps({"refresh_token": rt}).encode("utf-8")
            status, payload, _ = compat.handle("POST", "/auth/v1/token?grant_type=refresh_token", {}, req_body, handler.client_ip())
            if status != 200 or not isinstance(payload, dict) or not payload.get("access_token"):
                raw = json.dumps({"authenticated": False}, separators=(",", ":")).encode("utf-8")
                handler.send_response(200)
                handler.send_header("Content-Type", "application/json")
                handler.send_header("Content-Length", str(len(raw)))
                handler.send_header("Cache-Control", "no-store")
                handler.send_header("Set-Cookie", f"{SESSION_COOKIE}=; Max-Age=0; {self._cookie_flags(handler)}")
                handler.end_headers()
                handler.wfile.write(raw)
                return
            new_rt = payload.get("refresh_token") or rt
            out = dict(payload, authenticated=True)
            raw = json.dumps(out, separators=(",", ":")).encode("utf-8")
            handler.send_response(200)
            handler.send_header("Content-Type", "application/json")
            handler.send_header("Content-Length", str(len(raw)))
            handler.send_header("Cache-Control", "no-store")
            handler.send_header("Set-Cookie", f"{SESSION_COOKIE}={new_rt}; Max-Age={SESSION_COOKIE_TTL}; {self._cookie_flags(handler)}")
            handler.end_headers()
            handler.wfile.write(raw)
            return

        handler.send_json(405, {"error": "method_not_allowed"})

    # ---- Authenticated Plugin / Addon / Metadata Fetch Relay (/v1/web/fetch)

    def handle_fetch(self, handler, account) -> None:
        if not self._rate_ok(f"fetch:{account['id']}", FETCH_LIMIT_PER_MIN, 60):
            return handler.send_json(429, {"error": "rate_limited"})
        body = handler.read_json()
        url = body.get("url")
        method = str(body.get("method") or "GET").upper()
        if method not in ("GET", "POST", "HEAD"):
            return handler.send_json(400, {"error": "method_not_allowed"})
        req_headers = sanitize_headers(body.get("headers"))
        req_body = None
        if method == "POST" and body.get("body") is not None:
            if body.get("bodyBase64"):
                req_body = base64.b64decode(str(body["body"]))
            else:
                req_body = str(body["body"]).encode("utf-8")
        follow = body.get("redirect", "follow") != "manual"
        timeout = min(max(float(body.get("timeout") or 15), 2.0), 25.0)
        max_bytes = MAX_LARGE_FETCH_BYTES if body.get("large") else MAX_FETCH_BYTES

        try:
            resp, final_url = _open_checked(
                url,
                method=method,
                headers=req_headers,
                body=req_body,
                timeout=timeout,
                follow_redirects=follow,
                allow_private=self.allow_private,
            )
            try:
                status = getattr(resp, "status", None) or getattr(resp, "code", 200)
                resp_headers = {}
                if resp.headers:
                    for k, v in resp.headers.items():
                        lk = k.lower()
                        if lk in ("content-type", "location", "content-length", "etag", "last-modified", "set-cookie"):
                            if lk == "set-cookie":
                                resp_headers.setdefault("set-cookie", [])
                                resp_headers["set-cookie"].append(v)
                            else:
                                resp_headers[lk] = v
                raw = b""
                if method != "HEAD":
                    chunks = []
                    total = 0
                    while True:
                        chunk = resp.read(STREAM_CHUNK)
                        if not chunk:
                            break
                        total += len(chunk)
                        if total > max_bytes:
                            raise WebError(413, "upstream_too_large")
                        chunks.append(chunk)
                    raw = _decode_body(b"".join(chunks), resp.headers.get("Content-Encoding", "") if resp.headers else "")
            finally:
                try:
                    resp.close()
                except Exception:
                    pass
        except WebError as err:
            return handler.send_json(err.status, {"error": err.code, "detail": err.detail})

        result = {
            "ok": 200 <= status < 300,
            "status": status,
            "url": final_url,
            "headers": resp_headers,
        }
        if body.get("binary"):
            result["bodyBase64"] = base64.b64encode(raw).decode("ascii")
        else:
            result["text"] = raw.decode("utf-8", "replace")
        handler.send_json(200, result)

    # ---- Opaque Stream Tickets (/v1/web/stream-ticket) ----------------------

    def _prune_tickets(self) -> None:
        now = time.time()
        expired = [k for k, v in self._tickets.items() if v["expires"] < now]
        for k in expired:
            self._tickets.pop(k, None)
        while len(self._tickets) > MAX_TICKETS:
            self._tickets.popitem(last=False)

    def handle_stream_ticket(self, handler, account) -> None:
        body = handler.read_json()
        raw_url = body.get("url")
        try:
            url = validate_url(raw_url, allow_private=self.allow_private)
        except WebError as err:
            return handler.send_json(err.status, {"error": err.code, "detail": err.detail})

        headers = sanitize_headers(body.get("headers"))
        filename = sanitize_filename(body.get("filename") or "WatchParty.mp4")
        ticket = secrets.token_urlsafe(18)
        now = time.time()
        with self._lock:
            self._prune_tickets()
            self._tickets[ticket] = {
                "url": url,
                "headers": headers,
                "filename": filename,
                "user_id": account["id"],
                "created": now,
                "expires": now + TICKET_TTL,
            }

        handler.send_json(
            200,
            {
                "ticket": ticket,
                "hlsUrl": f"/v1/web/s/{ticket}/master.m3u8",
                "directUrl": f"/v1/web/s/{ticket}/stream.mp4",
                "downloadUrl": f"/v1/web/s/{ticket}/download.mp4?download=1",
                "expiresIn": TICKET_TTL,
            },
        )

    # ---- Safari-Perfect Stream & HLS Proxy (/v1/web/s/<ticket>/...) ---------

    def handle_stream(self, handler, path: str, query: dict, head_only: bool = False) -> None:
        # Path format: /v1/web/s/<ticket>/<leaf...>
        rest = path[len("/v1/web/s/"):]
        ticket, _, leaf = rest.partition("/")
        if not ticket or not leaf:
            return handler.send_json(404, {"error": "not_found"})

        with self._lock:
            self._prune_tickets()
            entry = self._tickets.get(ticket)
            if entry is not None:
                self._tickets.move_to_end(ticket)
        if entry is None:
            return handler.send_json(404, {"error": "ticket_expired"})

        if leaf.startswith("r/"):
            try:
                target_url = b64u_decode(leaf[2:])
                target_url = validate_url(target_url, allow_private=self.allow_private)
            except (ValueError, UnicodeDecodeError):
                return handler.send_json(400, {"error": "bad_uri"})
            except WebError as err:
                return handler.send_json(err.status, {"error": err.code})
        else:
            target_url = entry["url"]

        req_headers = dict(entry["headers"])
        req_headers["Accept-Encoding"] = "identity"  # required for clean byte-range streaming
        client_range = handler.headers.get("Range")
        if client_range and not leaf.endswith(".m3u8"):
            req_headers["Range"] = client_range

        download = (query.get("download") or [""])[0] == "1"
        method = "HEAD" if head_only else "GET"

        try:
            resp, final_url = _open_checked(
                target_url,
                method=method,
                headers=req_headers,
                timeout=20.0,
                follow_redirects=True,
                allow_private=self.allow_private,
            )
            status_check = getattr(resp, "status", None) or getattr(resp, "code", 200)
            if status_check == 403 and any(k.lower() in ("referer", "origin") for k in req_headers):
                try:
                    resp.close()
                except Exception:
                    pass
                retry_hdrs = {k: v for k, v in req_headers.items() if k.lower() not in ("referer", "origin")}
                resp, final_url = _open_checked(
                    target_url,
                    method=method,
                    headers=retry_hdrs,
                    timeout=20.0,
                    follow_redirects=True,
                    allow_private=self.allow_private,
                )
        except WebError as err:
            return handler.send_json(err.status, {"error": err.code, "detail": err.detail})

        try:
            status = getattr(resp, "status", None) or getattr(resp, "code", 200)
            upstream_ct = resp.headers.get("Content-Type", "") if resp.headers else ""
            upstream_ce = resp.headers.get("Content-Encoding", "") if resp.headers else ""

            if head_only:
                ctype = _guess_media_ctype(final_url, upstream_ct)
                handler.send_response(status)
                handler.send_header("Content-Type", ctype)
                if resp.headers and resp.headers.get("Content-Length"):
                    handler.send_header("Content-Length", resp.headers["Content-Length"])
                if resp.headers and resp.headers.get("Content-Range"):
                    handler.send_header("Content-Range", resp.headers["Content-Range"])
                handler.send_header("Accept-Ranges", resp.headers.get("Accept-Ranges", "bytes") if resp.headers else "bytes")
                handler.send_header("Cache-Control", "private, no-store")
                if download:
                    handler.send_header("Content-Disposition", f'attachment; filename="{entry["filename"]}"')
                handler.end_headers()
                return

            # Peek first bytes when needed to catch HLS playlists served with text/plain or octet-stream
            first_chunk = b""
            is_hls = not download and (leaf.endswith(".m3u8") or _looks_like_hls(final_url, upstream_ct))
            if not is_hls and not download and not client_range and status == 200:
                first_chunk = resp.read(512)
                if first_chunk.lstrip().startswith(b"#EXTM3U"):
                    is_hls = True

            if is_hls and 200 <= status < 300:
                chunks = [first_chunk] if first_chunk else []
                total = len(first_chunk)
                while True:
                    chunk = resp.read(STREAM_CHUNK)
                    if not chunk:
                        break
                    total += len(chunk)
                    if total > MAX_PLAYLIST_BYTES:
                        return handler.send_json(413, {"error": "playlist_too_large"})
                    chunks.append(chunk)
                raw = _decode_body(b"".join(chunks), upstream_ce)
                rewritten = rewrite_hls_playlist(raw.decode("utf-8", "replace"), final_url, ticket).encode("utf-8")
                handler.send_response(200)
                handler.send_header("Content-Type", "application/vnd.apple.mpegurl; charset=utf-8")
                handler.send_header("Content-Length", str(len(rewritten)))
                handler.send_header("Cache-Control", "private, no-store")
                handler.end_headers()
                handler.wfile.write(rewritten)
                return

            ctype = _guess_media_ctype(final_url, upstream_ct)
            handler.send_response(status)
            handler.send_header("Content-Type", ctype)
            if resp.headers and resp.headers.get("Content-Length"):
                handler.send_header("Content-Length", resp.headers["Content-Length"])
            if resp.headers and resp.headers.get("Content-Range"):
                handler.send_header("Content-Range", resp.headers["Content-Range"])
            handler.send_header("Accept-Ranges", resp.headers.get("Accept-Ranges", "bytes") if resp.headers else "bytes")
            handler.send_header("Cache-Control", "private, no-store")
            if download:
                handler.send_header("Content-Disposition", f'attachment; filename="{entry["filename"]}"')
            handler.end_headers()

            if first_chunk:
                handler.wfile.write(first_chunk)
            while True:
                chunk = resp.read(STREAM_CHUNK)
                if not chunk:
                    break
                handler.wfile.write(chunk)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError, TimeoutError):
            pass
        finally:
            try:
                resp.close()
            except Exception:
                pass
