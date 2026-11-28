# SPDX-License-Identifier: GPL-3.0-or-later
"""Test plumbing: a throwaway browser driven over the DevTools pipe, plus the
local servers the tests talk to. Standard library only."""

from __future__ import annotations

import base64
import json
import os
import shutil
import socketserver
import subprocess
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


class CdpError(RuntimeError):
    pass


class Browser:
    """Headless Chrome or Edge with a fresh profile, spoken to over
    --remote-debugging-pipe (the only transport that may load extensions)."""

    def __init__(self, binary: str, extra_args: tuple[str, ...] = ()):
        self.profile = tempfile.mkdtemp(prefix="ext-test-profile-")
        self._stderr = tempfile.TemporaryFile()  # read back only if the browser dies
        to_browser_r, self._w = os.pipe()
        self._r, from_browser_w = os.pipe()

        def wire_pipe():  # the browser reads commands on fd 3 and answers on fd 4
            os.dup2(to_browser_r, 3)
            os.dup2(from_browser_w, 4)

        self.process = subprocess.Popen(
            [
                binary,
                "--headless=new",
                "--remote-debugging-pipe",
                "--enable-unsafe-extension-debugging",
                f"--user-data-dir={self.profile}",
                "--no-first-run",
                "--no-default-browser-check",
                "--disable-background-networking",
                "--disable-component-update",
                "--disable-sync",
                "--disable-gpu",
                "--window-size=1280,900",
                *extra_args,
                "about:blank",
            ],
            pass_fds=(3, 4),
            preexec_fn=wire_pipe,
            stdout=subprocess.DEVNULL,
            stderr=self._stderr,
        )
        os.close(to_browser_r)
        os.close(from_browser_w)

        self._next_id = 0
        self._replies: dict[int, dict] = {}
        # Uncaught exceptions, console.error calls and security (CSP) messages
        # seen in any attached target. A clean run leaves this empty.
        self.problems: list[str] = []
        self._labels: dict[str, str] = {}
        self._logins: dict[str, tuple[list, dict]] = {}  # see answer_logins()
        self._condition = threading.Condition()
        self._closed = False
        threading.Thread(target=self._read_loop, daemon=True).start()
        # A cold start on a busy machine can take a while; wait for it here so
        # that the timeouts of later commands measure the commands, not the launch.
        self.send("Browser.getVersion", timeout=180)

    def _read_loop(self) -> None:
        buffer = b""
        while True:
            try:
                chunk = os.read(self._r, 1 << 16)
            except OSError:
                chunk = b""
            if not chunk:
                break
            buffer += chunk
            while b"\0" in buffer:
                raw, buffer = buffer.split(b"\0", 1)
                message = json.loads(raw)
                if "id" in message:
                    with self._condition:
                        self._replies[message["id"]] = message
                        self._condition.notify_all()
                else:
                    self._on_event(message)
        with self._condition:
            self._closed = True
            self._condition.notify_all()

    def _last_words(self) -> str:
        """The end of the browser's error output, for when it exits unexpectedly."""
        if not self._closed:
            return ""
        self._stderr.seek(0)
        tail = self._stderr.read().decode(errors="replace").strip().splitlines()[-15:]
        return "\nbrowser output:\n  " + "\n  ".join(tail) if tail else ""

    def _on_event(self, message: dict) -> None:
        method = message.get("method")
        params = message.get("params", {})
        session = message.get("sessionId", "")
        where = self._labels.get(session, "?")
        if method == "Page.javascriptDialogOpening":
            # e.g. the "unsaved changes" prompt; never block on it.
            self._post("Page.handleJavaScriptDialog", {"accept": True}, session)
        elif method == "Fetch.requestPaused":
            self._post("Fetch.continueRequest", {"requestId": params["requestId"]}, session)
        elif method == "Fetch.authRequired" and session in self._logins:
            asked, answer = self._logins[session]
            asked.append(params.get("authChallenge", {}))
            reply = {"requestId": params["requestId"], "authChallengeResponse": answer}
            self._post("Fetch.continueWithAuth", reply, session)
        elif method == "Runtime.exceptionThrown":
            details = params.get("exceptionDetails", {})
            text = details.get("exception", {}).get("description") or details.get("text")
            self.problems.append(f"{where}: uncaught {text}")
        elif method == "Runtime.consoleAPICalled" and params.get("type") == "error":
            parts = [str(arg.get("value", arg.get("description", ""))) for arg in params.get("args", [])]
            self.problems.append(f"{where}: console.error {' '.join(parts)}")
        elif method == "Log.entryAdded" and params.get("entry", {}).get("source") == "security":
            self.problems.append(f"{where}: {params['entry'].get('text')}")

    def _post(self, method: str, params: dict | None, session: str | None) -> int:
        with self._condition:
            self._next_id += 1
            message_id = self._next_id
        message = {"id": message_id, "method": method, "params": params or {}}
        if session:
            message["sessionId"] = session
        try:
            os.write(self._w, json.dumps(message).encode() + b"\0")
        except OSError as error:
            time.sleep(0.3)  # let the browser finish writing its last words
            self._closed = True
            raise CdpError(f"{method}: the browser is gone{self._last_words()}") from error
        return message_id

    def send(self, method: str, params: dict | None = None, session: str | None = None, timeout: float = 30) -> dict:
        message_id = self._post(method, params, session)
        deadline = time.monotonic() + timeout
        with self._condition:
            while message_id not in self._replies:
                remaining = deadline - time.monotonic()
                if self._closed or remaining <= 0:
                    raise CdpError(f"{method}: no reply (browser closed: {self._closed}){self._last_words()}")
                self._condition.wait(remaining)
            reply = self._replies.pop(message_id)
        if "error" in reply:
            raise CdpError(f"{method}: {reply['error'].get('message')}")
        return reply.get("result", {})

    def load_extension(self, path: str) -> str:
        return self.send("Extensions.loadUnpacked", {"path": os.path.abspath(path)})["id"]

    def open(self, url: str, width: int = 1280, height: int = 900) -> Page:
        target = self.send("Target.createTarget", {"url": url})["targetId"]
        page = Page(self, target, label=url)
        page.resize(width, height)
        # A new target starts on about:blank, which is "complete" at once: wait for the real page.
        arrived = "true" if url == "about:blank" else "location.href !== 'about:blank'"
        page.wait(f"{arrived} && document.readyState === 'complete'", timeout=30)
        return page

    def targets(self) -> list[dict]:
        return self.send("Target.getTargets")["targetInfos"]

    def click_action(self, extension: str, url_suffix: str) -> None:
        """Does what a click on the extension's toolbar button does, with the tab showing that address in front.

        Unlike chrome.action.openPopup(), this counts as the user invoking the
        extension, so the browser grants "activeTab" for that tab.
        """
        tabs = self.send("Target.getTargets", {"filter": [{"type": "tab"}]})["targetInfos"]
        found = [info["targetId"] for info in tabs if info["url"].endswith(url_suffix)]
        if len(found) != 1:
            raise CdpError(f"{len(found)} tabs end in {url_suffix}, wanted exactly one")
        self.send("Extensions.triggerAction", {"id": extension, "targetId": found[0]})

    def attach(self, url_suffix: str, kind: str = "page", timeout: float = 10) -> Page:
        """Attaches to a target the browser opened itself (service worker, toolbar popup)."""
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            for info in self.targets():
                if info["type"] == kind and info["url"].endswith(url_suffix):
                    return Page(self, info["targetId"], is_page=kind == "page", label=url_suffix)
            time.sleep(0.1)
        raise CdpError(f"no {kind} target ending in {url_suffix}")

    def answer_logins(self, page: Page, username: str, password: str) -> list[dict]:
        """Stands in for the person at the browser's login prompt, which headless cannot show.

        Every login the browser asks for on behalf of `page` is answered with
        these credentials. The returned list collects what asked for each one.
        """
        asked: list[dict] = []
        answer = {"response": "ProvideCredentials", "username": username, "password": password}
        self._logins[page.session] = (asked, answer)
        self.send("Fetch.enable", {"handleAuthRequests": True}, page.session)
        return asked

    def stop_answering_logins(self, page: Page) -> None:
        self.send("Fetch.disable", session=page.session)
        self._logins.pop(page.session, None)

    def close(self) -> None:
        try:
            self.send("Browser.close", timeout=5)
        except CdpError:
            pass
        try:
            self.process.wait(timeout=10)
        except subprocess.TimeoutExpired:
            self.process.kill()
        shutil.rmtree(self.profile, ignore_errors=True)


class Page:
    def __init__(self, browser: Browser, target: str, is_page: bool = True, label: str = ""):
        self.browser = browser
        self.target = target
        self.session = browser.send("Target.attachToTarget", {"targetId": target, "flatten": True})["sessionId"]
        browser._labels[self.session] = label or target
        if is_page:
            browser.send("Page.enable", session=self.session)
        # Report this target's uncaught errors and security messages (see Browser.problems).
        for domain in ("Runtime.enable", "Log.enable"):
            try:
                browser.send(domain, session=self.session)
            except CdpError:
                pass  # not every kind of target has every domain

    def resize(self, width: int, height: int) -> None:
        self.browser.send(
            "Emulation.setDeviceMetricsOverride",
            {"width": width, "height": height, "deviceScaleFactor": 1, "mobile": False},
            self.session,
        )

    def eval(self, expression: str, timeout: float = 30, allow_eval: bool = True):
        """Evaluates JavaScript (promises are awaited) and returns its JSON value.

        DevTools normally lets evaluated code call eval() whatever the page's
        content security policy says; allow_eval=False leaves the policy in force.
        """
        result = self.browser.send(
            "Runtime.evaluate",
            {
                "expression": expression,
                "awaitPromise": True,
                "returnByValue": True,
                "userGesture": True,
                "allowUnsafeEvalBlockedByCSP": allow_eval,
            },
            self.session,
            timeout,
        )
        if "exceptionDetails" in result:
            details = result["exceptionDetails"]
            text = details.get("exception", {}).get("description") or details.get("text")
            raise CdpError(f"page threw: {text}")
        return result["result"].get("value")

    def wait(self, expression: str, timeout: float = 10):
        """Polls until the expression is truthy and returns its value."""
        deadline = time.monotonic() + timeout
        last_error = None
        while time.monotonic() < deadline:
            try:
                value = self.eval(expression)
                if value:
                    return value
            except CdpError as error:
                last_error = error
            time.sleep(0.05)
        raise CdpError(f"timed out waiting for: {expression} ({last_error})")

    def type(self, selector: str, value: str) -> None:
        """Sets a form control the way typing would: value, then input and change events."""
        self.eval(
            f"""(() => {{
              const el = document.querySelector({json.dumps(selector)});
              if (!el) throw new Error('no element: ' + {json.dumps(selector)});
              el.focus();
              if (el.type === 'checkbox') el.checked = {json.dumps(value)};
              else el.value = {json.dumps(value)};
              el.dispatchEvent(new Event('input', {{ bubbles: true }}));
              el.dispatchEvent(new Event('change', {{ bubbles: true }}));
            }})()"""
        )

    def click(self, selector: str) -> None:
        self.eval(
            f"""(() => {{
              const el = document.querySelector({json.dumps(selector)});
              if (!el) throw new Error('no element: ' + {json.dumps(selector)});
              el.click();
            }})()"""
        )

    def screenshot(self, path: str) -> None:
        # A background tab does not paint, and the capture would wait forever.
        self.browser.send("Page.bringToFront", session=self.session)
        data = self.browser.send("Page.captureScreenshot", {"format": "png"}, self.session)["data"]
        with open(path, "wb") as handle:
            handle.write(base64.b64decode(data))

    def close(self) -> None:
        try:
            self.browser.send("Target.closeTarget", {"targetId": self.target})
        except CdpError:
            pass  # already gone, e.g. a popup that closed itself


# ----------------------------------------------------------------- servers


class _Quiet(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *args) -> None:
        pass

    def reply(self, status: int, body: bytes, headers: list[tuple[str, str]] = ()) -> None:
        self.send_response(status)
        # Lets a test page served by one of these servers read the reply of another.
        self.send_header("Access-Control-Allow-Origin", "*")
        for name, value in headers:
            self.send_header(name, value)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)


def _serve(handler) -> ThreadingHTTPServer:
    server = ThreadingHTTPServer(("127.0.0.1", 0), handler)
    server.daemon_threads = True
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


def start_proxy(name: str, log: list, credentials: str | None = None) -> ThreadingHTTPServer:
    """An HTTP proxy that never forwards: it answers "<name>|<requested URL>"
    itself, so a test can tell which proxy a request went through.

    With `credentials` it asks for that login first, and logs every request it
    turns away as (name, "DENIED", the Proxy-Authorization header it came with)."""
    expected = "Basic " + base64.b64encode(credentials.encode()).decode() if credentials else None

    class Proxy(_Quiet):
        def do_GET(self) -> None:
            offered = self.headers.get("Proxy-Authorization")
            if expected and offered != expected:
                log.append((name, "DENIED", offered))
                self.reply(407, b"", [("Proxy-Authenticate", 'Basic realm="test"')])
                return
            log.append((name, self.command, self.path))
            self.reply(200, f"{name}|{self.path}".encode(), [("Content-Type", "text/plain")])

        def do_CONNECT(self) -> None:
            log.append((name, self.command, self.path))
            self.reply(502, b"")

    return _serve(Proxy)


def start_socks5(name: str, log: list) -> socketserver.ThreadingTCPServer:
    """A SOCKS5 proxy that plays the web server itself after the handshake."""

    class Socks(socketserver.StreamRequestHandler):
        def handle(self) -> None:
            head = self.rfile.read(2)
            if len(head) < 2 or head[0] != 5:
                return
            self.rfile.read(head[1])
            self.wfile.write(b"\x05\x00")
            request = self.rfile.read(4)
            if len(request) < 4:
                return
            kind = request[3]
            if kind == 1:
                host = ".".join(str(part) for part in self.rfile.read(4))
            elif kind == 3:
                host = self.rfile.read(self.rfile.read(1)[0]).decode()
            else:
                host = self.rfile.read(16).hex()
            port = int.from_bytes(self.rfile.read(2), "big")
            self.wfile.write(b"\x05\x00\x00\x01" + bytes(6))
            while self.rfile.readline() not in (b"\r\n", b"\n", b""):
                pass
            log.append((name, "SOCKS5", f"{host}:{port}"))
            body = f"{name}|{host}:{port}".encode()
            head = b"HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nAccess-Control-Allow-Origin: *\r\n"
            head += b"Connection: close\r\nContent-Length: " + str(len(body)).encode() + b"\r\n\r\n"
            self.wfile.write(head + body)

    socketserver.ThreadingTCPServer.allow_reuse_address = True
    server = socketserver.ThreadingTCPServer(("127.0.0.1", 0), Socks)
    server.daemon_threads = True
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


def start_origin(files: dict[str, str]) -> ThreadingHTTPServer:
    """The "real" web server, reached without a proxy.

    /echo      JSON of the request headers, plus a few response headers
               (/echo?plain sends the same body as text/plain)
    <path>     any entry of `files` (mutable, so tests can change what is served)
    otherwise  "ORIGIN|<path>"
    """

    class Origin(_Quiet):
        def do_GET(self) -> None:
            path = self.path.split("?")[0]
            if path == "/echo":
                seen: dict[str, str] = {}
                for key in self.headers.keys():
                    seen[key.lower()] = ", ".join(self.headers.get_all(key))
                self.reply(
                    200,
                    json.dumps(seen).encode(),
                    [
                        ("Content-Type", "text/plain" if "plain" in self.path else "application/json"),
                        ("Cache-Control", "no-store"),
                        ("X-Server-Keep", "kept"),
                        ("X-Server-Drop", "dropped"),
                        ("X-Server-List", "one"),
                    ],
                )
            elif path in files:
                self.reply(200, files[path].encode(), [("Content-Type", "text/plain"), ("Cache-Control", "no-store")])
            else:
                self.reply(200, f"ORIGIN|{self.path}".encode(), [("Content-Type", "text/plain")])

    return _serve(Origin)


def port_of(server) -> int:
    return server.server_address[1]
