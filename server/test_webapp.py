"""Unit & integration tests for webapp.py (SSRF protection, HLS rewrite, Safari Range/HEAD, session cookie, PWA static)."""

import gzip
import http.client
import json
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
import server  # noqa: E402
import supacompat  # noqa: E402
import realtime  # noqa: E402
import webapp  # noqa: E402


class MockUpstreamHandler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        pass

    def do_HEAD(self):
        if self.path == "/movie.mp4":
            self.send_response(200)
            self.send_header("Content-Type", "application/octet-stream")
            self.send_header("Content-Length", "1000")
            self.send_header("Accept-Ranges", "bytes")
            self.end_headers()
            return
        self.send_response(404)
        self.end_headers()

    def do_GET(self):
        if self.path == "/echo-headers":
            payload = json.dumps({
                "referer": self.headers.get("Referer"),
                "ua": self.headers.get("User-Agent"),
            }).encode()
            gz = gzip.compress(payload)
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Encoding", "gzip")
            self.send_header("Content-Length", str(len(gz)))
            self.end_headers()
            self.wfile.write(gz)
            return

        if self.path == "/hls/master.m3u8":
            if self.headers.get("Referer") != "https://voe.example/":
                self.send_response(403)
                self.end_headers()
                return
            body = (
                "#EXTM3U\n"
                '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="Deutsch",DEFAULT=YES,URI="audio/de.m3u8"\n'
                '#EXT-X-STREAM-INF:BANDWIDTH=2000000,AUDIO="aud"\n'
                "video/1080.m3u8\n"
            ).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/vnd.apple.mpegurl")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return

        if self.path == "/hls/video/1080.m3u8":
            body = (
                "#EXTM3U\n"
                '#EXT-X-KEY:METHOD=AES-128,URI="../keys/k.key"\n'
                '#EXT-X-MAP:URI="init.mp4"\n'
                "#EXTINF:6.0,\n"
                "seg0.m4s\n"
            ).encode()
            self.send_response(200)
            self.send_header("Content-Type", "text/plain")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return

        if self.path == "/hls/video/seg0.m4s":
            data = b"SEG0DATA"
            self.send_response(200)
            self.send_header("Content-Type", "application/octet-stream")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)
            return

        if self.path == "/movie.mp4":
            data = bytes(range(256)) * 4  # 1024 bytes
            rng = self.headers.get("Range")
            if rng == "bytes=0-1":
                part = data[0:2]
                self.send_response(206)
                self.send_header("Content-Type", "application/octet-stream")
                self.send_header("Content-Range", f"bytes 0-1/{len(data)}")
                self.send_header("Content-Length", str(len(part)))
                self.send_header("Accept-Ranges", "bytes")
                self.end_headers()
                self.wfile.write(part)
                return
            self.send_response(200)
            self.send_header("Content-Type", "application/octet-stream")
            self.send_header("Content-Length", str(len(data)))
            self.send_header("Accept-Ranges", "bytes")
            self.end_headers()
            self.wfile.write(data)
            return

        if self.path == "/redirect-localhost":
            self.send_response(302)
            self.send_header("Location", "http://127.0.0.1:9999/secret")
            self.end_headers()
            return

        self.send_response(404)
        self.end_headers()


class WebAppTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.tmp = tempfile.TemporaryDirectory()
        cls.base = Path(cls.tmp.name)
        web = cls.base / "web"
        (web / "assets").mkdir(parents=True)
        (web / "index.html").write_text("<!doctype html><h1>WatchParty Web</h1>", encoding="utf-8")
        (web / "sw.js").write_text("// sw", encoding="utf-8")
        (web / "assets" / "app.abc123.js").write_text("console.log('ok');", encoding="utf-8")

        server.BASE = cls.base
        server.DATA = cls.base / "data"
        server.DB_PATH = cls.base / "accounts.db"
        server.UPDATES = cls.base / "updates"
        server.DIAGNOSTICS = cls.base / "diagnostics"
        server.init_db()
        server.COMPAT = supacompat.Compat(
            cls.base, server.db, server.hash_password, server.DUMMY_SALT,
            server.too_many, server.record_failure, "http://127.0.0.1"
        )
        server.REALTIME = realtime.Hub(server.COMPAT.wp_authorize, server.COMPAT.wp_seen, server.COMPAT.fr_left)
        server.COMPAT.realtime = server.REALTIME
        server.WEBAPP = webapp.WebApp(cls.base, "http://127.0.0.1", allow_private=True)

        cls.upstream = ThreadingHTTPServer(("127.0.0.1", 0), MockUpstreamHandler)
        cls.upstream_port = cls.upstream.server_address[1]
        threading.Thread(target=cls.upstream.serve_forever, daemon=True).start()

        cls.httpd = ThreadingHTTPServer(("127.0.0.1", 0), server.Handler)
        cls.port = cls.httpd.server_address[1]
        threading.Thread(target=cls.httpd.serve_forever, daemon=True).start()

        # Create test account and get GoTrue session
        inv = server.new_invite(admin=True)
        st, body, _ = cls._req("POST", "/v1/register", {"username": "tester", "password": "password123", "invite": inv})
        assert st == 200, (st, body)
        st, auth, _ = cls._req("POST", "/auth/v1/token?grant_type=password", {"email": "tester", "password": "password123"})
        assert st == 200, (st, auth)
        cls.jwt = auth["access_token"]
        cls.rt = auth["refresh_token"]

    @classmethod
    def tearDownClass(cls):
        cls.httpd.shutdown()
        cls.httpd.server_close()
        cls.upstream.shutdown()
        cls.upstream.server_close()
        import gc, shutil
        gc.collect()
        shutil.rmtree(cls.tmp.name, ignore_errors=True)

    @classmethod
    def _req(cls, method, path, body=None, headers=None):
        conn = http.client.HTTPConnection("127.0.0.1", cls.port, timeout=10)
        hdrs = dict(headers or {})
        raw = None
        if body is not None:
            raw = json.dumps(body).encode("utf-8")
            hdrs.setdefault("Content-Type", "application/json")
        conn.request(method, path, body=raw, headers=hdrs)
        resp = conn.getresponse()
        data = resp.read()
        resp_hdrs = {k.lower(): v for k, v in resp.getheaders()}
        conn.close()
        ct = resp_hdrs.get("content-type", "")
        parsed = json.loads(data.decode("utf-8")) if ct.startswith("application/json") and data else data
        return resp.status, parsed, resp_hdrs

    def test_ssrf_blocks_private_and_localhost(self):
        for bad in (
            "http://127.0.0.1/admin",
            "http://localhost/test",
            "http://169.254.169.254/latest/meta-data/",
            "http://10.0.0.1/",
            "http://192.168.1.1/",
            "http://[::1]/",
            "file:///etc/passwd",
            "ftp://example.com/a",
        ):
            with self.assertRaises(webapp.WebError, msg=bad):
                webapp.validate_url(bad, allow_private=False)

    def test_hls_rewrite_preserves_audio_map_key_and_segments(self):
        sample = (
            "#EXTM3U\n"
            '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",URI="aud/track.m3u8"\n'
            '#EXT-X-KEY:METHOD=AES-128,URI="/k/enc.key"\n'
            '#EXT-X-MAP:URI="init.mp4"\n'
            "seg1.m4s\n"
        )
        out = webapp.rewrite_hls_playlist(sample, "https://cdn.example/path/master.m3u8", "TOK")
        self.assertIn(f'URI="/v1/web/s/TOK/r/{webapp.b64u_encode("https://cdn.example/path/aud/track.m3u8")}"', out)
        self.assertIn(f'URI="/v1/web/s/TOK/r/{webapp.b64u_encode("https://cdn.example/k/enc.key")}"', out)
        self.assertIn(f'URI="/v1/web/s/TOK/r/{webapp.b64u_encode("https://cdn.example/path/init.mp4")}"', out)
        self.assertIn(f'/v1/web/s/TOK/r/{webapp.b64u_encode("https://cdn.example/path/seg1.m4s")}', out)

    def test_static_pwa_spa_fallback_and_headers(self):
        st, _, hdrs = self._req("GET", "/web")
        self.assertEqual(st, 302)
        self.assertEqual(hdrs["location"], "/web/")

        st, data, hdrs = self._req("GET", "/web/")
        self.assertEqual(st, 200)
        self.assertIn(b"WatchParty Web", data)
        self.assertEqual(hdrs["cache-control"], "no-cache")

        # SPA fallback
        st, data, _ = self._req("GET", "/web/title/movie/12345")
        self.assertEqual(st, 200)
        self.assertIn(b"WatchParty Web", data)

        # Immutable assets
        st, data, hdrs = self._req("GET", "/web/assets/app.abc123.js")
        self.assertEqual(st, 200)
        self.assertIn("immutable", hdrs["cache-control"])

        # Service worker header
        st, _, hdrs = self._req("GET", "/web/sw.js")
        self.assertEqual(st, 200)
        self.assertEqual(hdrs["service-worker-allowed"], "/web/")

        # Path traversal blocked
        st, _, _ = self._req("GET", "/web/../../accounts.db")
        self.assertEqual(st, 404)

    def test_party_page_has_webapp_join_button(self):
        st, data, _ = self._req("GET", "/party/ABC123")
        self.assertEqual(st, 200)
        self.assertIn(b'/web/?join=ABC123', data)
        self.assertIn(b'ABC123', data)

    def test_websocket_upgrade_uses_http11(self):
        import socket
        s = socket.create_connection(("127.0.0.1", self.port), timeout=5)
        try:
            s.sendall(
                b"GET /realtime/v1/websocket?vsn=1.0.0 HTTP/1.1\r\n"
                b"Host: 127.0.0.1\r\n"
                b"Upgrade: websocket\r\n"
                b"Connection: Upgrade\r\n"
                b"Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n"
                b"Sec-WebSocket-Version: 13\r\n\r\n"
            )
            resp = s.recv(512)
            self.assertTrue(resp.startswith(b"HTTP/1.1 101 "), resp)
        finally:
            s.close()

    def test_session_cookie_roundtrip_and_logout(self):
        st, body, _ = self._req("GET", "/v1/web/session")
        self.assertEqual(st, 200)
        self.assertEqual(body["authenticated"], False)

        st, body, hdrs = self._req(
            "POST", "/v1/web/session",
            {"refresh_token": self.rt},
            {"Authorization": f"Bearer {self.jwt}"},
        )
        self.assertEqual(st, 200)
        cookie = hdrs["set-cookie"].split(";", 1)[0]
        self.assertIn("HttpOnly", hdrs["set-cookie"])

        st, body, hdrs2 = self._req("GET", "/v1/web/session", headers={"Cookie": cookie})
        self.assertEqual(st, 200)
        self.assertTrue(body["authenticated"])
        self.assertTrue(body["access_token"])

        # Clear cookie
        st, body, hdrs3 = self._req("DELETE", "/v1/web/session")
        self.assertEqual(st, 200)
        self.assertIn("Max-Age=0", hdrs3["set-cookie"])

    def test_fetch_relay_requires_auth_and_decodes_gzip(self):
        st, _, _ = self._req("POST", "/v1/web/fetch", {"url": f"http://127.0.0.1:{self.upstream_port}/echo-headers"})
        self.assertEqual(st, 401)

        st, body, _ = self._req(
            "POST", "/v1/web/fetch",
            {"url": f"http://127.0.0.1:{self.upstream_port}/echo-headers", "headers": {"Referer": "https://test.example/"}},
            {"Authorization": f"Bearer {self.jwt}"},
        )
        self.assertEqual(st, 200)
        inner = json.loads(body["text"])
        self.assertEqual(inner["referer"], "https://test.example/")

    def test_safari_hls_proxy_and_mp4_range_and_download(self):
        # HLS with Referer header
        st, ticket, _ = self._req(
            "POST", "/v1/web/stream-ticket",
            {"url": f"http://127.0.0.1:{self.upstream_port}/hls/master.m3u8", "headers": {"Referer": "https://voe.example/"}},
            {"Authorization": f"Bearer {self.jwt}"},
        )
        self.assertEqual(st, 200)
        st, master, hdrs = self._req("GET", ticket["hlsUrl"])
        self.assertEqual(st, 200)
        self.assertIn("mpegurl", hdrs["content-type"])
        master_text = master.decode("utf-8")
        self.assertIn("/v1/web/s/", master_text)

        # Follow rewritten video playlist line
        vid_line = [ln for ln in master_text.splitlines() if ln.startswith("/v1/web/s/")][0]
        st, media_pl, _ = self._req("GET", vid_line)
        self.assertEqual(st, 200)
        media_text = media_pl.decode("utf-8")
        self.assertIn('EXT-X-KEY', media_text)
        self.assertIn('EXT-X-MAP', media_text)
        seg_line = [ln for ln in media_text.splitlines() if ln.startswith("/v1/web/s/")][0]
        st, seg, hdrs = self._req("GET", seg_line)
        self.assertEqual(st, 200)
        self.assertEqual(seg, b"SEG0DATA")
        self.assertEqual(hdrs["content-type"], "video/iso.segment")

        # MP4 Safari bytes=0-1 probe + HEAD + download attachment
        st, mp4_ticket, _ = self._req(
            "POST", "/v1/web/stream-ticket",
            {"url": f"http://127.0.0.1:{self.upstream_port}/movie.mp4", "filename": "Mein Film (2026)"},
            {"Authorization": f"Bearer {self.jwt}"},
        )
        self.assertEqual(st, 200)

        st, _, hdrs = self._req("HEAD", mp4_ticket["directUrl"])
        self.assertEqual(st, 200)
        self.assertEqual(hdrs["content-type"], "video/mp4")
        self.assertEqual(hdrs["accept-ranges"], "bytes")

        st, data, hdrs = self._req("GET", mp4_ticket["directUrl"], headers={"Range": "bytes=0-1"})
        self.assertEqual(st, 206)
        self.assertEqual(data, bytes([0, 1]))
        self.assertEqual(hdrs["content-range"], "bytes 0-1/1024")
        self.assertEqual(hdrs["content-type"], "video/mp4")

        st, data, hdrs = self._req("GET", mp4_ticket["downloadUrl"])
        self.assertEqual(st, 200)
        self.assertEqual(len(data), 1024)
        self.assertIn('attachment; filename="Mein Film 2026.mp4"', hdrs["content-disposition"])


if __name__ == "__main__":
    unittest.main()
