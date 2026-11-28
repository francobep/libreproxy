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
    return {"scheme": scheme, "host": "127.0.0.1", "port": port_of(srv), **extra}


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
        self.log: list = []  # (proxy name, method, target) for every request a fake proxy saw; see start_proxy
        self.a = start_proxy("A", self.log)
        self.b = start_proxy("B", self.log)
        self.c = start_proxy("C", self.log, credentials="alice:s3cret")  # asks for a login
        self.s = start_socks5("S", self.log)
        self.origin = start_origin({})
        self.web = port_of(self.origin)
        self.downloads = tempfile.mkdtemp(prefix="ext-test-downloads-")
        self.profiles = self._profiles()

        self.browser = Browser(binary, (RESOLVER, *browser_args))
        self.browser.send("Browser.setDownloadBehavior", {"behavior": "allow", "downloadPath": self.downloads})
        # An ordinary web page to make requests from: the extension's own pages cannot make any.
        # Opened before the extension exists, so no proxy setting is in the way.
        self.probe = self.browser.open(f"http://127.0.0.1:{self.web}/probe")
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
            # What tampered or hand-edited storage could hold: the very login proxy C asks for.
            fixed("fc", "Via C (asks for a login)", server("http", self.c, username="alice", password="s3cret")),
            fixed("fs", "Via SOCKS5", server("socks5", self.s)),
            fixed("fx", "Split", server("http", self.a), http=server("http", self.b)),
            {"id": "pi", "type": "pac", "name": "Pasted PAC", "color": "#27ae60", "script": nested_pac},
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
                ],
            },
        ]

    def activate(self, profile_id: str) -> None:
        self.page.eval(f"chrome.storage.local.set({{activeId: {json.dumps(profile_id)}}})")

    def goes(self, url: str, wanted: str, name: str) -> None:
        """Checks that a request for `url` is answered by the server whose reply starts with `wanted`."""
        # Each attempt gives up early: one sent before a profile change took effect may never be answered.
        got = eventually(lambda: fetch_text(self.probe, url, timeout_ms=2000), lambda text: text.startswith(wanted))
        check(name, got.startswith(wanted), f"{url} answered {got!r}, wanted it to start with {wanted!r}")

    def stored_config(self):
        return self.page.eval("chrome.storage.local.get('config').then(d => d.config)")

    def shot(self, page: Page, name: str) -> None:
        if self.shots:
            page.screenshot(os.path.join(self.shots, name))

    def close(self) -> None:
        self.browser.close()
        shutil.rmtree(self.downloads, ignore_errors=True)
        for srv in (self.a, self.b, self.c, self.s, self.origin):
            srv.shutdown()


# ------------------------------------------------------------------ sections


def first_run(t: Env) -> None:
    level = t.page.eval("chrome.proxy.settings.get({}).then(d => d.levelOfControl)")
    expect("installing does not take over the proxy settings", level, "controllable_by_this_extension")

    config = {"version": 1, "profiles": t.profiles}
    t.page.eval(f"chrome.storage.local.set({{config: {json.dumps(config)}}})")
    t.page.wait("document.querySelectorAll('#profile-list .profile').length === 7")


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
    fetch_text(t.probe, "https://secure-split.test/")
    check(
        "per-protocol override: https:// uses the default server",
        ("A", "CONNECT", "secure-split.test:443") in t.log,
        [entry for entry in t.log if entry[1] == "CONNECT"],
    )

    t.activate("fs")
    t.goes("http://anything.test/four", "S|anything.test:80", "SOCKS5 proxy (hostname resolved by the proxy)")

    # Proxy C asks for a login, and the stored settings even hold the right one.
    # Headless has no login prompt to show, so the request just waits: time it out.
    t.activate("fc")
    page.wait(f"chrome.proxy.settings.get({{}}).then(d => d.value.rules?.singleProxy?.port === {port_of(t.c)})")
    got = fetch_text(t.probe, "http://anything.test/five", timeout_ms=1500)
    # (The browser's own background traffic may show up at the proxy as CONNECT; that is not ours.)
    denied = [entry[2] for entry in t.log if entry[:2] == ("C", "DENIED")]
    let_in = [entry for entry in t.log if entry[:2] == ("C", "GET")]
    check(
        "a proxy that asks for a login gets no answer from the extension: the request does not go through",
        got.startswith("ERROR|") and bool(denied) and not let_in,
        (got, denied, let_in),
    )
    check("...and no login is sent to it, not even one left in the stored settings", not any(denied), denied)
    # The login is the browser's business. Headless cannot show its prompt, so the
    # test answers in the person's place, through the debugging protocol.
    asked = t.browser.answer_logins(t.probe, "alice", "s3cret")
    got = fetch_text(t.probe, "http://anything.test/login")
    t.browser.stop_answering_logins(t.probe)
    sources = [challenge.get("source") for challenge in asked]
    check("the browser itself asks for that proxy's login", sources[:1] == ["Proxy"], asked)
    check("...and once the person gives it to the browser, the proxy works", got.startswith("C|"), got)

    t.activate("direct")
    page.wait("chrome.proxy.settings.get({}).then(d => d.value.mode === 'direct')")
    t.goes(f"http://anything.test:{web}/six", "ORIGIN|", "Direct bypasses every proxy")

    t.activate("fa")
    t.goes("http://anything.test/seven", "A|", "back on a proxy")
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
    pac = page.eval("chrome.proxy.settings.get({}).then(d => d.value.pacScript)")
    check(
        "the browser is given the script itself, never an address to download it from",
        "FindProxyForURL" in pac.get("data", "") and not pac.get("url"),
        pac,
    )

    build = "m => m.buildProxyConfig({type: 'pac', script: ' '}, {profiles: []})"
    empty = page.eval(f"import('/lib/proxy.js').then({build})")
    expect("a PAC profile without a script connects directly", empty, {"mode": "direct"})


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
        {"scheme": "https", "host": "p.test", "port": 8443},
        http={"scheme": "socks5", "host": "::1", "port": 1080},
        bypass=("<local>", ".suffix.test", "https://secure.test", "port.test:8080", "192.168.0.0/16", "[::1]"),
    )
    pac_text = t.page.eval(
        f"""(async () => {{
          const {{ buildSwitchPac }} = await import('/lib/pac.js');
          const t = {json.dumps(table_profile)};
          const sw = {{rules: [{{enabled: true, kind: 'host', pattern: 'ws4.test', target: 's4'}}], defaultTarget: 't'}};
          const s4 = {{type: 'fixed', proxy: {{scheme: 'socks4', host: 'q.test', port: 1081}},
                       overrides: {{http: null, https: null}}, bypass: []}};
          return buildSwitchPac(sw, (id) => ({{t, s4}})[id] ?? null);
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

    # A PAC profile takes a pasted script and nothing else.
    page.click("#new-profile")
    page.type("#new-type", "pac")
    page.type("#new-name", "Corp PAC")
    page.click("#new-dialog button[value=ok]")
    page.wait("!!document.querySelector('#pac-script')")
    page.click("#save")
    problems = page.eval("document.querySelector('#problems').innerText")
    check("saving a PAC profile without a script is refused", "paste a PAC script" in problems, problems)
    page.type("#pac-script", "function pick() { return 'DIRECT'; }")
    page.click("#save")
    problems = page.eval("document.querySelector('#problems').innerText")
    check("a PAC script without FindProxyForURL is refused", "must define FindProxyForURL" in problems, problems)
    expect("neither attempt was stored", len(t.stored_config()["profiles"]), 7)
    page.click("#discard")
    page.wait("document.querySelectorAll('#profile-list .profile').length === 7")

    page.click("#new-profile")
    page.type("#new-type", "fixed")
    page.type("#new-name", "Office")
    page.click("#new-dialog button[value=ok]")
    page.wait("document.querySelector('#editor .name')?.value === 'Office'")
    page.click("#save")
    problems = page.eval("document.querySelector('#problems').innerText")
    check("saving a proxy without a host is refused, with a reason", "needs a host" in problems, problems)
    expect("refused changes are not stored", len(t.stored_config()["profiles"]), 7)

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
    leftovers = [word for word in ("username", "password", "s3cret") if word in json.dumps(t.stored_config())]
    check("saving stores no login: one planted in the stored settings is gone", not leftovers, leftovers)

    page.click("#profile-list .profile[data-id=sw]")
    page.click("#add-rule")
    page.type("[aria-label='Rule 8: pattern']", "*.new.test")
    page.type("[aria-label='Rule 8: profile']", "fb")
    page.type("#test-url", "https://deep.new.test/path")
    result = page.eval("document.querySelector('#test-result').textContent")
    expect("the rule tester reflects unsaved edits", result, "Rule 8: Via B")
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
        data.get("app") == "libreproxy" and len(data["config"]["profiles"]) == 8,
        backup.name,
    )
    leftovers = [word for word in ("username", "password", "s3cret") if word in backup.read_text()]
    check("the backup holds no login", not leftovers, leftovers)

    page.click("#profile-list .profile[data-id=fb]")
    page.click("#delete-profile")
    page.click("#confirm-ok")
    page.wait("document.querySelectorAll('#profile-list .profile').length === 7")
    page.click("#save")
    after_delete = page.wait("chrome.storage.local.get('config').then(d => d.config.profiles.length === 7 && d.config)")
    auto = next(p for p in after_delete["profiles"] if p["id"] == "sw")
    check(
        "deleting a profile repoints the rules that used it to Direct",
        all(r["target"] != "fb" for r in auto["rules"]) and sum(r["target"] == "direct" for r in auto["rules"]) == 6,
        auto["rules"],
    )

    set_file_input(page, "#import-file", str(backup))
    page.wait("document.querySelector('#confirm-dialog').open")
    page.click("#confirm-ok")
    restored = page.wait("chrome.storage.local.get('config').then(d => d.config.profiles.length === 8 && d.config)")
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

    # A file from elsewhere may carry a login: only the server's protocol, host and port are taken from it.
    office = next(p for p in data["config"]["profiles"] if p["name"] == "Office")
    office["name"] = "Office (with a login)"
    office["proxy"].update(username="alice", password="s3cret")
    tainted = Path(t.downloads) / "with-login.json"
    tainted.write_text(json.dumps(data))
    set_file_input(page, "#import-file", str(tainted))
    page.wait("document.querySelector('#confirm-dialog').open")
    page.click("#confirm-ok")
    find = "d.config.profiles.find(p => p.name === 'Office (with a login)')"
    stored = page.wait(f"chrome.storage.local.get('config').then(d => {find} && d.config)")
    leftovers = [word for word in ("username", "password", "s3cret") if word in json.dumps(stored)]
    check("a login in an imported file is dropped, not stored", not leftovers, leftovers)


def toolbar_popup(t: Env) -> None:
    """The real toolbar popup, opened by the browser over a web page."""
    page, web = t.page, t.web
    t.activate("sw")
    t.goes("http://unmatched.test/again", "A|", "auto switch is active again")
    site = t.browser.open(f"http://www.shop.test:{web}/cart")
    t.browser.send("Page.bringToFront", session=site.session)
    address = "chrome.tabs.query({active: true, currentWindow: true}).then(tabs => tabs[0]?.url ?? null)"
    expect("the extension cannot read a tab's address on its own", t.worker.eval(address), None)

    # Opened by the extension rather than by a click, the popup is lent nothing.
    t.worker.eval("chrome.action.openPopup()")
    bare = t.browser.attach(f"{t.ext}/popup/popup.html")
    bare.wait("document.querySelectorAll('.profile').length === 10")
    seen = bare.eval(f"{address}.then(url => [url, document.querySelector('#site').hidden])")
    expect("without the tab's address the popup still lists the profiles and offers no site rule", seen, [None, True])
    bare.close()
    eventually(t.browser.targets, lambda found: not any(i["url"].endswith("/popup.html") for i in found))

    t.browser.click_action(t.ext, "/cart")
    real = t.browser.attach(f"{t.ext}/popup/popup.html")
    real.wait("!document.querySelector('#site').hidden")
    suggestion = real.eval("document.querySelector('#site input').value")
    expect("a click on the toolbar button lends the popup the tab's address", suggestion, "*.shop.test")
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
    other = t.browser.open(f"http://www.bank.test:{web}/account")
    t.browser.send("Page.bringToFront", session=other.session)
    expect("the click lent that one tab only: another tab's address stays out of reach", t.worker.eval(address), None)
    other.close()
    site.close()

    popup = t.browser.open(f"chrome-extension://{t.ext}/popup/popup.html", width=320, height=520)
    popup.wait("document.querySelectorAll('.profile').length === 10")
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
                "proxy": {
                    "scheme": "http",
                    "host": "evil.test:1; PROXY other.test",
                    "port": 8080,
                    "username": "alice",
                    "password": "s3cret",
                },
            },
            {"id": "ok", "type": "nonsense", "name": "y"},
            {"id": "pz", "type": "pac", "name": "z", "url": "http://evil.test/x.pac", "updateMinutes": 15},
        ]
    }
    cleaned = page.eval(f"import('/lib/model.js').then(m => m.normalizeConfig({json.dumps(hostile)}).profiles)")
    check(
        "untrusted settings are normalised: bad host dropped, reserved id replaced, unknown type removed",
        len(cleaned) == 2 and cleaned[0]["proxy"]["host"] == "" and cleaned[0]["id"] != "__proto__",
        cleaned,
    )
    expect(
        "a server keeps its protocol, host and port only: a username or password is dropped",
        sorted(cleaned[0]["proxy"]),
        ["host", "port", "scheme"],
    )
    check(
        "an address in an imported PAC profile is dropped: nothing is ever downloaded from it",
        sorted(cleaned[1]) == ["color", "id", "name", "script", "type"] and cleaned[1]["script"] == "",
        cleaned[1],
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
          return buildSwitchPac({json.dumps(injected)}, (id) => (id === 'fa' ? fa : null));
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

    attempt = f"fetch('http://127.0.0.1:{t.web}/echo').then(() => 'allowed', () => 'blocked')"
    expect("the extension's pages cannot make network requests", page.eval(attempt), "blocked")
    expect("the service worker cannot make network requests", t.worker.eval(attempt), "blocked")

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
