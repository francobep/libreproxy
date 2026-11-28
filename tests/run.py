#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
# Copyright (C) 2026 The LibreProxy authors
"""End-to-end tests for LibreProxy.

Loads the extension into a headless browser with a throwaway profile and
checks real behaviour: which proxy a request actually goes through. Every
server involved runs on 127.0.0.1; nothing leaves the machine.

    python3 tests/run.py                     # Chrome
    python3 tests/run.py --browser edge
    python3 tests/run.py --screenshots /tmp/shots
"""

from __future__ import annotations

import argparse
import itertools
import json
import os
import shutil
import sys
import tempfile
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from harness import Browser, CdpError, Page, port_of, start_origin, start_proxy, start_socks5  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
BROWSERS = {"chrome": "google-chrome", "edge": "microsoft-edge"}
RESOLVER = "--host-resolver-rules=MAP *.test 127.0.0.1"  # *.test names reach our local servers
LOOPBACK = ("localhost", "127.0.0.1", "[::1]")

failures: list[str] = []
counter = itertools.count(1)


def check(name: str, ok: bool, detail: object = "") -> None:
    print(f"  {'ok  ' if ok else 'FAIL'} {name}" + ("" if ok else f"\n         -> {detail}"))
    if not ok:
        failures.append(name)


def expect(name: str, actual: object, wanted: object) -> None:
    check(name, actual == wanted, f"got {actual!r}, wanted {wanted!r}")


def fetch_text(page: Page, url: str, timeout_ms: int = 8000) -> str:
    """GET from inside the browser; network failures and timeouts come back as "ERROR|..."."""
    url += ("&" if "?" in url else "?") + f"n={next(counter)}"
    return page.eval(
        f"fetch({json.dumps(url)}, {{cache: 'no-store', signal: AbortSignal.timeout({timeout_ms})}})"
        ".then(r => r.text(), e => 'ERROR|' + e.message)"
    )


def eventually(read, accept, timeout: float = 6):
    """Retries until accept(value); settings reach the network stack asynchronously."""
    deadline = time.monotonic() + timeout
    while True:
        value = read()
        if accept(value) or time.monotonic() > deadline:
            return value
        time.sleep(0.1)


def set_file_input(page: Page, selector: str, path: str) -> None:
    document = page.browser.send("DOM.getDocument", session=page.session)["root"]["nodeId"]
    query = {"nodeId": document, "selector": selector}
    node = page.browser.send("DOM.querySelector", query, page.session)["nodeId"]
    page.browser.send("DOM.setFileInputFiles", {"files": [path], "nodeId": node}, page.session)


def wait_for_file(folder: str, timeout: float = 8) -> Path:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        done = [p for p in Path(folder).iterdir() if not p.name.endswith(".crdownload")]
        if done:
            return done[0]
        time.sleep(0.1)
    raise CdpError("no file was downloaded")


# ------------------------------------------------------------------ fixtures


def server(scheme: str, srv, **extra) -> dict:
    return {"scheme": scheme, "host": "127.0.0.1", "port": port_of(srv), "username": "", "password": "", **extra}


def fixed(pid: str, name: str, proxy: dict, http=None, https=None, bypass=LOOPBACK) -> dict:
    return {
        "id": pid,
        "type": "fixed",
        "name": name,
        "color": "#2f80ed",
        "proxy": proxy,
        "overrides": {"http": http, "https": https},
        "bypass": list(bypass),
    }


def rule(kind: str, pattern: str, target: str, enabled: bool = True) -> dict:
    return {"id": f"r{next(counter)}", "enabled": enabled, "kind": kind, "pattern": pattern, "target": target}


class Env:
    """What every section needs: the local servers, the browser and the options page."""

    def __init__(self, binary: str, browser_args: list[str], shots: str | None):
        self.shots = shots
        self.log: list = []  # (proxy name, method, target) for every request a fake proxy saw
        self.a = start_proxy("A", self.log)
        self.b = start_proxy("B", self.log)
        self.c = start_proxy("C", self.log, credentials="alice:s3cret")
        self.d = start_proxy("D", self.log, credentials="bob:unknown")  # no profile knows this password
        self.s = start_socks5("S", self.log)
        self.pac_a = f'function FindProxyForURL(url, host) {{ return "PROXY 127.0.0.1:{port_of(self.a)}"; }}'
        self.pac_b = f'function FindProxyForURL(url, host) {{ return "PROXY 127.0.0.1:{port_of(self.b)}"; }}'
        self.files = {"/proxy.pac": self.pac_b}  # what the origin serves; tests swap the PAC script
        self.origin = start_origin(self.files)
        self.web = port_of(self.origin)
        self.downloads = tempfile.mkdtemp(prefix="ext-test-downloads-")
        self.profiles = self._profiles()

        self.browser = Browser(binary, (RESOLVER, *browser_args))
        self.browser.send("Browser.setDownloadBehavior", {"behavior": "allow", "downloadPath": self.downloads})
        self.ext = self.browser.load_extension(str(ROOT / "extension"))
        self.worker = self.browser.attach(f"{self.ext}/background.js", kind="service_worker")
        self.page = self.browser.open(f"chrome-extension://{self.ext}/options/options.html", width=1280, height=800)
        self.page.wait("!!document.querySelector('#new-profile')")

    def _profiles(self) -> list[dict]:
        nested_pac = (
            "// comentario con eñe y 漢字\n"
            "function FindProxyForURL(url, host) {\n"
            f'  if (host === "viapac.test") return "PROXY 127.0.0.1:{port_of(self.b)}";\n'
            f'  return "PROXY 127.0.0.1:{port_of(self.a)}";\n'
            "} // no trailing newline"
        )
        return [
            fixed("fa", "Via A", server("http", self.a), bypass=(*LOOPBACK, "skip.test")),
            fixed("fb", "Via B", server("http", self.b)),
            fixed("fc", "Via C (auth)", server("http", self.c, username="alice", password="s3cret")),
            fixed("fn", "Via D (no password)", server("http", self.d)),
            fixed("fs", "Via SOCKS5", server("socks5", self.s)),
            fixed("fx", "Split", server("http", self.a), http=server("http", self.b)),
            {
                "id": "pi",
                "type": "pac",
                "name": "Pasted PAC",
                "color": "#27ae60",
                "url": "",
                "script": nested_pac,
                "updateMinutes": 0,
            },
            {
                "id": "pr",
                "type": "pac",
                "name": "Remote PAC",
                "color": "#27ae60",
                "url": f"http://127.0.0.1:{self.web}/proxy.pac",
                "script": "",
                "updateMinutes": 15,
            },
            {
                "id": "sw",
                "type": "switch",
                "name": "Auto",
                "color": "#9b51e0",
                "defaultTarget": "fa",
                "rules": [
                    rule("host", "*.b.test", "fb"),
                    rule("url", "http://mixed.test/api/*", "fb"),
                    rule("regex", r"^http://re[0-9]+\.test/", "fb"),
                    rule("host", "disabled.test", "fb", enabled=False),
                    rule("host", "viapac.test", "pi"),
                    rule("host", "direct.test", "direct"),
                    rule("host", "socks.test", "fs"),
                    rule("host", "auth.test", "fc"),
                ],
            },
        ]

    def activate(self, profile_id: str) -> None:
        self.page.eval(f"chrome.storage.local.set({{activeId: {json.dumps(profile_id)}}})")

    def goes(self, url: str, wanted: str, name: str) -> None:
        """Checks that a request for `url` is answered by the server whose reply starts with `wanted`."""
        got = eventually(lambda: fetch_text(self.page, url), lambda text: text.startswith(wanted))
        check(name, got.startswith(wanted), f"{url} answered {got!r}, wanted it to start with {wanted!r}")

    def stored_config(self):
        return self.page.eval("chrome.storage.local.get('config').then(d => d.config)")

    def shot(self, page: Page, name: str) -> None:
        if self.shots:
            page.screenshot(os.path.join(self.shots, name))

    def close(self) -> None:
        self.browser.close()
        shutil.rmtree(self.downloads, ignore_errors=True)
        for srv in (self.a, self.b, self.c, self.d, self.s, self.origin):
            srv.shutdown()


# ------------------------------------------------------------------ sections


def first_run(t: Env) -> None:
    level = t.page.eval("chrome.proxy.settings.get({}).then(d => d.levelOfControl)")
    expect("installing does not take over the proxy settings", level, "controllable_by_this_extension")

    config = {"version": 1, "profiles": t.profiles}
    t.page.eval(f"chrome.storage.local.set({{config: {json.dumps(config)}}})")
    t.page.wait("document.querySelectorAll('#profile-list .profile').length === 9")


def fixed_servers(t: Env) -> None:
    page, web = t.page, t.web
    t.activate("fa")
    t.goes("http://anything.test/one", "A|http://anything.test/one", "proxy server profile routes through the proxy")
    t.goes(f"http://skip.test:{web}/x", "ORIGIN|", "bypass list entry is reached directly")
    title = page.wait("chrome.action.getTitle({}).then(t => t.includes('Via A') && t)")
    expect("toolbar title names the active profile", title, "LibreProxy: Via A")

    t.activate("fb")
    t.goes("http://anything.test/two", "B|", "switching profile switches proxy")

    t.activate("fx")
    t.goes("http://anything.test/three", "B|", "per-protocol override: http:// uses the HTTP server")
    fetch_text(page, "https://secure-split.test/")
    check(
        "per-protocol override: https:// uses the default server",
        ("A", "CONNECT", "secure-split.test:443") in t.log,
        [entry for entry in t.log if entry[1] == "CONNECT"],
    )

    t.activate("fs")
    t.goes("http://anything.test/four", "S|anything.test:80", "SOCKS5 proxy (hostname resolved by the proxy)")

    t.activate("fc")
    t.goes("http://anything.test/five", "C|", "stored credentials answer the proxy's 407 challenge")
    t.activate("fn")
    page.wait(f"chrome.proxy.settings.get({{}}).then(d => d.value.rules?.singleProxy?.port === {port_of(t.d)})")
    # Headless has no login prompt to show, so the request just waits: time it out.
    # Proxy D only records a GET that came with the right password. (The browser's
    # own background traffic may show up there as CONNECT; that is not ours.)
    got = fetch_text(page, "http://anything.test/six", timeout_ms=1500)
    authenticated = [entry for entry in t.log if entry[0] == "D" and entry[1] == "GET"]
    check(
        "a proxy we hold no credentials for is left to the browser's own prompt",
        got.startswith("ERROR|") and not authenticated,
        (got, authenticated),
    )

    t.activate("direct")
    t.goes(f"http://anything.test:{web}/seven", "ORIGIN|", "Direct bypasses every proxy")

    t.activate("fa")
    t.goes("http://anything.test/eight", "A|", "back on a proxy")
    t.activate("system")
    level = page.wait(
        "chrome.proxy.settings.get({}).then(d => d.levelOfControl === 'controllable_by_this_extension' && d.levelOfControl)"
    )
    expect("System proxy hands control back to the browser", level, "controllable_by_this_extension")


def pac_profiles(t: Env) -> None:
    page = t.page
    t.activate("pi")
    t.goes("http://viapac.test/", "B|", "pasted PAC script is applied (non-ASCII comment included)")
    t.goes("http://other.test/", "A|", "pasted PAC script: fallthrough branch")

    t.activate("pr")
    t.goes("http://anything.test/nine", "B|", "PAC script is downloaded from its URL")
    period = page.eval("chrome.alarms.get('pac:pr').then(a => a && a.periodInMinutes)")
    expect("PAC update alarm follows the chosen interval", period, 15)

    refresh = "chrome.runtime.sendMessage({type: 'refresh-pac', id: 'pr'})"
    t.files["/proxy.pac"] = t.pac_a
    entry = page.eval(refresh)
    check(
        "refreshing a PAC profile stores the new script",
        entry and entry["script"] == t.pac_a and not entry["error"],
        entry,
    )
    t.goes("http://anything.test/ten", "A|", "refreshed PAC script takes effect")
    t.files["/proxy.pac"] = "<html>not a pac file</html>"
    entry = page.eval(refresh)
    check(
        "a failed download keeps the last good script",
        entry and entry["script"] == t.pac_a and "FindProxyForURL" in entry["error"],
        entry,
    )
    t.goes("http://anything.test/eleven", "A|", "the last good script stays in use")


def auto_switch(t: Env) -> None:
    web = t.web
    t.activate("sw")
    t.goes("http://www.b.test/", "B|", "auto switch: host wildcard")
    t.goes("http://b.test/", "B|", "auto switch: *.domain also covers the bare domain")
    t.goes("http://mixed.test/api/v1", "B|", "auto switch: URL wildcard")
    t.goes("http://mixed.test/home", "A|", "auto switch: URL wildcard does not over-match")
    t.goes("http://re42.test/", "B|", "auto switch: URL regex")
    t.goes("http://rex.test/", "A|", "auto switch: regex does not over-match")
    t.goes("http://disabled.test/", "A|", "auto switch: disabled rule is ignored")
    t.goes("http://viapac.test/", "B|", "auto switch: rule pointing at a PAC profile")
    t.goes(f"http://direct.test:{web}/", "ORIGIN|", "auto switch: rule pointing at Direct")
    t.goes("http://socks.test/", "S|socks.test:80", "auto switch: rule pointing at a SOCKS5 profile")
    t.goes("http://auth.test/", "C|", "auto switch: credentials for a rule's proxy")
    t.goes("http://unmatched.test/", "A|", "auto switch: default profile")
    t.goes(f"http://skip.test:{web}/", "ORIGIN|", "auto switch: the target's bypass list still applies")


def run_pac(t: Env, pac_text: str, calls: list) -> list:
    """Runs a PAC script as plain JavaScript in an empty page and returns FindProxyForURL's answers."""
    blank = t.browser.open("about:blank")
    try:
        return blank.eval(
            f"(() => {{ {pac_text}\n return {json.dumps(calls)}.map(([u, h]) => FindProxyForURL(u, h)); }})()"
        )
    finally:
        blank.close()


def generated_pac(t: Env) -> None:
    """The generated script, checked as a pure function: no browser proxy stack involved."""
    table_profile = fixed(
        "t",
        "T",
        {"scheme": "https", "host": "p.test", "port": 8443, "username": "", "password": ""},
        http={"scheme": "socks5", "host": "::1", "port": 1080, "username": "", "password": ""},
        bypass=("<local>", ".suffix.test", "https://secure.test", "port.test:8080", "192.168.0.0/16", "[::1]"),
    )
    pac_text = t.page.eval(
        f"""(async () => {{
          const {{ buildSwitchPac }} = await import('/lib/pac.js');
          const t = {json.dumps(table_profile)};
          const sw = {{rules: [{{enabled: true, kind: 'host', pattern: 'ws4.test', target: 's4'}}], defaultTarget: 't'}};
          const s4 = {{type: 'fixed', proxy: {{scheme: 'socks4', host: 'q.test', port: 1081}},
                       overrides: {{http: null, https: null}}, bypass: []}};
          return buildSwitchPac(sw, (id) => ({{t, s4}})[id] ?? null, () => null);
        }})()"""
    )
    check("generated PAC is pure ASCII", all(ord(ch) < 128 for ch in pac_text), "non-ASCII characters present")
    cases = [
        (("http://x.test/", "x.test"), "SOCKS5 [::1]:1080"),
        (("https://x.test/", "x.test"), "HTTPS p.test:8443"),
        (("ftp://x.test/", "x.test"), "HTTPS p.test:8443"),
        (("ws://x.test/", "x.test"), "SOCKS5 [::1]:1080"),
        (("http://ws4.test/", "ws4.test"), "SOCKS q.test:1081"),
        (("http://intranet/", "intranet"), "DIRECT"),
        (("http://a.suffix.test/", "a.suffix.test"), "DIRECT"),
        (("http://suffix.test/", "suffix.test"), "SOCKS5 [::1]:1080"),
        (("https://secure.test/", "secure.test"), "DIRECT"),
        (("http://secure.test/", "secure.test"), "SOCKS5 [::1]:1080"),
        (("http://port.test:8080/x", "port.test"), "DIRECT"),
        (("http://port.test/x", "port.test"), "SOCKS5 [::1]:1080"),
        (("http://192.168.3.4/", "192.168.3.4"), "DIRECT"),
        (("http://192.169.0.1/", "192.169.0.1"), "SOCKS5 [::1]:1080"),
        (("http://[::1]/", "::1"), "DIRECT"),
        (("http://[::1]:99/", "[::1]"), "DIRECT"),
    ]
    got = run_pac(t, pac_text, [case[0] for case in cases])
    for (args, wanted), actual in zip(cases, got, strict=True):
        expect(f"PAC {args[0]} -> {wanted}", actual, wanted)

    urls = [
        "http://www.b.test/",
        "https://mixed.test/api/v1",
        "http://mixed.test/api/v1",
        "http://re7.test/",
        "http://nope.test/",
        "not a url",
    ]
    resolved = t.page.eval(
        f"""(async () => {{
          const {{ resolveSwitch }} = await import('/lib/pac.js');
          const sw = {json.dumps(t.profiles[-1])};
          return {json.dumps(urls)}.map((u) => resolveSwitch(sw, u)?.target ?? null);
        }})()"""
    )
    expect(
        "rule tester agrees with the PAC (https hides the path)",
        resolved,
        ["fb", "fa", "fb", "fb", "fa", None],
    )


def options_page(t: Env) -> None:
    page = t.page

    # A PAC address fetched without encryption gets a warning (loopback excepted).
    page.click("#new-profile")
    page.type("#new-type", "pac")
    page.click("#new-dialog button[value=ok]")
    page.wait("!!document.querySelector('#pac-url')")
    hidden = "document.querySelector('#pac-insecure').hidden"
    page.type("#pac-url", "http://pac.corp.test/proxy.pac")
    expect("a plain http:// PAC address is flagged as replaceable in transit", page.eval(hidden), False)
    page.type("#pac-url", "https://pac.corp.test/proxy.pac")
    expect("an https:// PAC address is not flagged", page.eval(hidden), True)
    page.type("#pac-url", "http://127.0.0.1:8080/proxy.pac")
    expect("a PAC address on this machine is not flagged", page.eval(hidden), True)
    page.click("#discard")
    page.wait("document.querySelectorAll('#profile-list .profile').length === 9")

    page.click("#new-profile")
    page.type("#new-type", "fixed")
    page.type("#new-name", "Office")
    page.click("#new-dialog button[value=ok]")
    page.wait("document.querySelector('#editor .name')?.value === 'Office'")
    page.click("#save")
    problems = page.eval("document.querySelector('#problems').innerText")
    check("saving a proxy without a host is refused, with a reason", "needs a host" in problems, problems)
    expect("refused changes are not stored", len(t.stored_config()["profiles"]), 9)

    page.type("[aria-label='Default: host']", "bad host;x")
    page.click("#save")
    problems = page.eval("document.querySelector('#problems').innerText")
    check("a host with spaces or separators is refused", "bare hostname" in problems, problems)

    page.type("[aria-label='Default: host']", "proxy.corp.test:3128")
    port = page.eval("document.querySelector(\"[aria-label='Default: port']\").value")
    expect("pasting host:port fills the port", port, "3128")
    page.type("#bypass", "localhost\n*.corp.test\n")
    page.click("#save")
    stored = page.wait("chrome.storage.local.get('config').then(d => d.config.profiles.find(p => p.name === 'Office'))")
    check(
        "a profile created in the options page is stored",
        stored["proxy"]["host"] == "proxy.corp.test"
        and stored["proxy"]["port"] == 3128
        and stored["bypass"] == ["localhost", "*.corp.test"],
        stored,
    )
    expect("save bar disappears after saving", page.eval("document.querySelector('#save-bar').hidden"), True)

    page.click("#profile-list .profile[data-id=sw]")
    page.click("#add-rule")
    page.type("[aria-label='Rule 9: pattern']", "*.new.test")
    page.type("[aria-label='Rule 9: profile']", "fb")
    page.type("#test-url", "https://deep.new.test/path")
    result = page.eval("document.querySelector('#test-result').textContent")
    expect("the rule tester reflects unsaved edits", result, "Rule 9: Via B")
    page.click("#save")
    t.activate("sw")
    t.goes("http://deep.new.test/", "B|", "a rule added in the options page is live after saving")
    t.shot(page, "options-switch.png")
    if t.shots:
        page.click("#profile-list .profile[data-id=fx]")
        t.shot(page, "options-server.png")


def backup_round_trip(t: Env) -> None:
    page = t.page
    before = t.stored_config()
    page.click("#export")
    backup = wait_for_file(t.downloads)
    data = json.loads(backup.read_text())
    check(
        "export writes a backup of the saved profiles",
        data.get("app") == "libreproxy" and len(data["config"]["profiles"]) == 10,
        backup.name,
    )

    page.click("#profile-list .profile[data-id=fb]")
    page.click("#delete-profile")
    page.click("#confirm-ok")
    page.wait("document.querySelectorAll('#profile-list .profile').length === 9")
    page.click("#save")
    after_delete = page.wait("chrome.storage.local.get('config').then(d => d.config.profiles.length === 9 && d.config)")
    auto = next(p for p in after_delete["profiles"] if p["id"] == "sw")
    check(
        "deleting a profile repoints the rules that used it to Direct",
        all(r["target"] != "fb" for r in auto["rules"]) and sum(r["target"] == "direct" for r in auto["rules"]) == 6,
        auto["rules"],
    )

    set_file_input(page, "#import-file", str(backup))
    page.wait("document.querySelector('#confirm-dialog').open")
    page.click("#confirm-ok")
    restored = page.wait("chrome.storage.local.get('config').then(d => d.config.profiles.length === 10 && d.config)")
    expect("importing the backup restores every profile", restored, before)
    active = page.eval("chrome.storage.local.get('activeId').then(d => d.activeId)")
    expect("importing keeps the active profile", active, "sw")

    shown = "!document.querySelector('#message').hidden && document.querySelector('#message').textContent"
    junk = Path(t.downloads) / "junk.json"
    junk.write_text(json.dumps({"app": "something-else", "profiles": []}))
    set_file_input(page, "#import-file", str(junk))
    message = page.wait(shown)
    check("a foreign file is rejected with a message", "not a LibreProxy backup" in message, message)

    huge = Path(t.downloads) / "huge.json"
    huge.write_bytes(b" " * 20_000_001)
    set_file_input(page, "#import-file", str(huge))
    message = page.wait(f"(t => t.includes('too large') && t)({shown})")
    check("an oversized file is refused before it is read", "too large" in message, message)
    expect("a rejected import changes nothing", t.stored_config(), before)


def toolbar_popup(t: Env) -> None:
    """The real toolbar popup, opened by the browser over a web page."""
    page, web = t.page, t.web
    t.activate("sw")
    t.goes("http://unmatched.test/again", "A|", "auto switch is active again")
    site = t.browser.open(f"http://www.shop.test:{web}/cart")
    t.browser.send("Page.bringToFront", session=site.session)
    t.worker.eval("chrome.action.openPopup()")
    real = t.browser.attach(f"{t.ext}/popup/popup.html")
    real.wait("!document.querySelector('#site').hidden")
    suggestion = real.eval("document.querySelector('#site input').value")
    expect("popup suggests a pattern for the current site", suggestion, "*.shop.test")
    status = real.eval("document.querySelector('#site .hint').textContent")
    expect("popup shows where the site goes now", status, "No rule matches: Via A (default)")
    real.type("#site select", "fb")
    real.click("#site button")
    t.goes(f"http://www.shop.test:{web}/checkout", "B|", "a rule added from the popup is live")
    first = page.eval(
        "chrome.storage.local.get('config').then(d => d.config.profiles.find(p => p.id === 'sw').rules[0].pattern)"
    )
    expect("the new rule goes first", first, "*.shop.test")
    page.click("#profile-list .profile[data-id=sw]")
    shown = page.wait("document.querySelector(\"[aria-label='Rule 1: pattern']\")?.value")
    expect("the options page picks up the popup's change", shown, "*.shop.test")
    real.close()
    site.close()

    popup = t.browser.open(f"chrome-extension://{t.ext}/popup/popup.html", width=320, height=520)
    popup.wait("document.querySelectorAll('.profile').length === 12")
    name = popup.eval("document.querySelector('.profile.active .name').textContent")
    expect("popup marks the active profile", name, "Auto")
    t.shot(popup, "popup.png")
    popup.click(".profile[data-id=fb]")
    t.goes("http://anything.test/twelve", "B|", "choosing a profile in the popup applies it")
    popup.close()


def hardening(t: Env) -> None:
    """Security properties. Runs last: the probes at the end trigger violations on purpose."""
    page = t.page
    check(
        "the whole run caused no uncaught error, console.error or CSP violation",
        not t.browser.problems,
        t.browser.problems,
    )

    hostile = {
        "profiles": [
            {
                "id": "__proto__",
                "type": "fixed",
                "name": "x",
                "proxy": {"scheme": "http", "host": "evil.test:1; PROXY other.test", "port": 8080},
            },
            {"id": "ok", "type": "nonsense", "name": "y"},
        ]
    }
    cleaned = page.eval(f"import('/lib/model.js').then(m => m.normalizeConfig({json.dumps(hostile)}).profiles)")
    check(
        "untrusted settings are normalised: bad host dropped, reserved id replaced, unknown type removed",
        len(cleaned) == 1 and cleaned[0]["proxy"]["host"] == "" and cleaned[0]["id"] != "__proto__",
        cleaned,
    )

    # A rule pattern that tries to break out of the generated script stays data.
    payload = 'http://q.test/"+(function(){return "PROXY evil.test:1"})()+"'
    injected = {
        "rules": [{"enabled": True, "kind": "url", "pattern": payload, "target": "direct"}],
        "defaultTarget": "fa",
    }
    pac_text = page.eval(
        f"""(async () => {{
          const {{ buildSwitchPac }} = await import('/lib/pac.js');
          const fa = {json.dumps(t.profiles[0])};
          return buildSwitchPac({json.dumps(injected)}, (id) => (id === 'fa' ? fa : null), () => null);
        }})()"""
    )
    answers = run_pac(t, pac_text, [("http://x.test/", "x.test"), (payload, "q.test")])
    expect(
        "a hostile rule pattern cannot inject code into the generated PAC script",
        answers,
        [f"PROXY 127.0.0.1:{port_of(t.a)}", "DIRECT"],
    )

    refused = page.eval(
        "import('/lib/dom.js').then(m => { try { m.h('div', {innerHTML: '<b>x</b>'}); return 'allowed'; }"
        " catch (e) { return e.message; } })"
    )
    check("the DOM builder refuses properties that could carry markup", "not allowed" in refused, refused)

    blocked = page.eval(
        "(() => { try { document.createElement('div').innerHTML = '<b>x</b>'; return 'allowed'; }"
        " catch (e) { return e.name; } })()"
    )
    expect("Trusted Types: the browser itself rejects HTML from a string", blocked, "TypeError")

    built = page.eval(
        "(() => { try { return String(new Function('return 1')()); } catch (e) { return e.name; } })()",
        allow_eval=False,
    )
    expect("the browser refuses to run code built from a string", built, "EvalError")

    violated = page.eval(
        f"""new Promise((resolve) => {{
          document.addEventListener('securitypolicyviolation', (e) => resolve(e.violatedDirective), {{once: true}});
          setTimeout(() => resolve('nothing was blocked'), 3000);
          new Image().src = 'http://127.0.0.1:{t.web}/pixel.png';
        }})"""
    )
    check("the content security policy blocks resources from the network", "img-src" in violated, violated)

    seen = eventually(lambda: list(t.browser.problems), bool, timeout=3)
    check("the harness records such violations, so the clean-run check above means something", bool(seen), seen)


SECTIONS = (
    first_run,
    fixed_servers,
    pac_profiles,
    auto_switch,
    generated_pac,
    options_page,
    backup_round_trip,
    toolbar_popup,
    hardening,
)


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--browser", default="chrome", help="chrome, edge, or the path of a Chromium-based browser")
    parser.add_argument(
        "--browser-arg", action="append", default=[], metavar="ARG", help="extra browser flag (repeatable)"
    )
    parser.add_argument("--screenshots", metavar="DIR", help="also save screenshots of the pages there")
    args = parser.parse_args()

    binary = shutil.which(BROWSERS.get(args.browser, args.browser))
    if not binary:
        print(f"browser not found: {args.browser}", file=sys.stderr)
        return 2
    if args.screenshots:
        os.makedirs(args.screenshots, exist_ok=True)
    print(f"Browser: {binary}")

    env = Env(binary, args.browser_arg, args.screenshots)
    try:
        for section in SECTIONS:
            print(f"\n{section.__name__.replace('_', ' ')}")
            section(env)
    finally:
        env.close()

    print(f"\n{len(failures)} failed" if failures else "\nAll checks passed")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
