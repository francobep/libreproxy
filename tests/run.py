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
import re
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
        self.rules = [
            rule("host", "*.b.test", "fb"),
            rule("host", "plain.test", "fb"),
            rule("url", "http://mixed.test/api/*", "fb"),
            rule("regex", r"^http://re[0-9]+\.test/", "fb"),
            rule("host", "disabled.test", "fb", enabled=False),
            rule("host", "viapac.test", "pi"),
            rule("host", "direct.test", "direct"),
            rule("host", "socks.test", "fs"),
        ]
        self.auto = {"rules": self.rules, "defaultTarget": "fa"}

        self.browser = Browser(binary, (RESOLVER, *browser_args))
        self.browser.send("Browser.setDownloadBehavior", {"behavior": "allow", "downloadPath": self.downloads})
        # An ordinary web page to make requests from: the extension's own pages cannot make any.
        # Opened before the extension exists, so no proxy setting is in the way.
        self.probe = self.browser.open(f"http://127.0.0.1:{self.web}/probe")
        self.ext = self.browser.load_extension(str(ROOT / "extension"))
        self.worker = self.browser.attach(f"{self.ext}/background.js", kind="service_worker")
        self.page = self.browser.open(f"chrome-extension://{self.ext}/options/options.html", width=1280, height=800)
        self.page.wait("!!document.querySelector('#nav .nav-item')")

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
        ]

    def activate(self, mode: str) -> None:
        """Puts a mode in force: "direct", "auto", "system", or the id of a proxy or script."""
        self.page.eval(f"chrome.storage.local.set({{activeId: {json.dumps(mode)}}})")

    def nav_count(self) -> int:
        """How many things the options page lists on the left."""
        return self.page.eval("document.querySelectorAll('#nav .nav-item').length")

    def problems(self) -> str:
        return self.page.eval("document.querySelector('#problems').innerText")

    def said(self) -> str:
        """The line that says what just happened (it goes away by itself after a few seconds)."""
        return self.page.eval("document.querySelector('#status').textContent")

    def focus(self, page: Page | None = None) -> str:
        """What has the keyboard focus: its id, else its label, else its tag."""
        find = "(e => e.id || e.getAttribute('aria-label') || e.dataset.id || e.tagName)(document.activeElement)"
        return (page or self.page).eval(find)

    def popup_on(self, tab_suffix: str) -> Page:
        """Clicks the toolbar button over the tab whose address ends in `tab_suffix`; returns the popup."""
        self.browser.click_action(self.ext, tab_suffix)
        popup = self.browser.attach(f"{self.ext}/popup/popup.html")
        popup.wait("!document.querySelector('#site').hidden")
        return popup

    def close_popup(self, popup: Page) -> None:
        popup.close()
        eventually(self.browser.targets, lambda found: not any(i["url"].endswith("/popup.html") for i in found))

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
    page = t.page
    level = page.eval("chrome.proxy.settings.get({}).then(d => d.levelOfControl)")
    expect("installing does not take over the proxy settings", level, "controllable_by_this_extension")
    check(
        "a fresh install opens on the first steps, with nothing to save",
        page.eval("!!document.querySelector('#start-add') && document.querySelector('#save-bar').hidden"),
    )
    t.shot(page, "options-start.png")

    popup = t.browser.open(f"chrome-extension://{t.ext}/popup/popup.html", width=360, height=330)
    popup.wait("document.querySelectorAll('.mode').length === 3")
    modes = popup.eval("[...document.querySelectorAll('.mode .name')].map(e => e.textContent)")
    expect("with no proxy yet the popup offers Direct, Auto and System", modes, ["Direct", "Auto", "System"])
    active = popup.eval("document.querySelector('.mode.active .name').textContent")
    expect("...and System, which changes nothing, is the mode in force", active, "System")
    pressed = popup.eval("[...document.querySelectorAll('.mode')].map(e => e.getAttribute('aria-pressed'))")
    expect("each mode is a button that says whether it is the one in use", pressed, ["false", "false", "true"])
    footer = popup.eval("document.querySelector('#open-about').textContent")
    version = json.loads((ROOT / "extension" / "manifest.json").read_text())["version"]
    wanted = f"LibreProxy {version} · Free software"
    expect("the popup says which version this is, and that it is free software", footer, wanted)
    t.shot(popup, "popup-empty.png")
    popup.click("#add-proxy")
    name = page.wait("document.querySelector('#editor .name')?.value")
    expect("its Add a proxy button opens the options page on a new proxy", name, "Proxy 1")
    page.click("#discard")
    page.wait("!!document.querySelector('#start-add')")

    config = {"version": 2, "profiles": t.profiles, **t.auto}
    page.eval(f"chrome.storage.local.set({{config: {json.dumps(config)}}})")
    page.wait("document.querySelectorAll('#nav .nav-item').length === 7")


def fixed_servers(t: Env) -> None:
    page, web = t.page, t.web
    t.activate("fa")
    t.goes("http://anything.test/one", "A|http://anything.test/one", "a proxy in use for everything gets the traffic")
    t.goes(f"http://skip.test:{web}/x", "ORIGIN|", "bypass list entry is reached directly")
    title = page.wait("chrome.action.getTitle({}).then(t => t.includes('Via A') && t)")
    expect("toolbar title says what is in use", title, f"LibreProxy: Via A (HTTP 127.0.0.1:{port_of(t.a)})")

    t.activate("fb")
    t.goes("http://anything.test/two", "B|", "choosing another proxy switches to it")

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
    expect("System hands control back to the browser", level, "controllable_by_this_extension")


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
    expect("a script that is empty connects directly", empty, {"mode": "direct"})


def auto_mode(t: Env) -> None:
    web = t.web
    t.activate("auto")
    t.goes("http://www.b.test/", "B|", "Auto: a site rule written as *.site")
    t.goes("http://b.test/", "B|", "Auto: ...also covers the bare site")
    t.goes("http://deep.er.plain.test/", "B|", "Auto: a site rule covers everything under the site")
    t.goes("http://plain.test/", "B|", "Auto: ...and the site itself")
    t.goes("http://notplain.test/", "A|", "Auto: ...but not a name that merely ends the same way")
    t.goes("http://mixed.test/api/v1", "B|", "Auto: URL wildcard")
    t.goes("http://mixed.test/home", "A|", "Auto: URL wildcard does not over-match")
    t.goes("http://re42.test/", "B|", "Auto: URL regex")
    t.goes("http://rex.test/", "A|", "Auto: regex does not over-match")
    t.goes("http://disabled.test/", "A|", "Auto: a rule that is switched off is ignored")
    t.goes("http://viapac.test/", "B|", "Auto: a rule that points at a script")
    t.goes(f"http://direct.test:{web}/", "ORIGIN|", "Auto: a rule that points at Direct")
    t.goes("http://socks.test/", "S|socks.test:80", "Auto: a rule that points at a SOCKS5 proxy")
    t.goes("http://unmatched.test/", "A|", "Auto: every other site goes where the last line says")
    t.goes(f"http://skip.test:{web}/", "ORIGIN|", "Auto: the proxy's own skip list still applies")
    title = t.page.wait("chrome.action.getTitle({}).then(t => t.includes('Auto') && t)")
    expect("toolbar title sums up Auto mode", title, "LibreProxy: Auto (7 rules, the rest Via A)")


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
          const {{ buildAutoPac }} = await import('/lib/pac.js');
          const t = {json.dumps(table_profile)};
          const rules = [
            {{enabled: true, kind: 'host', pattern: 'ws4.test', target: 's4'}},
            {{enabled: true, kind: 'host', pattern: '[2001:db8::7]', target: 's4'}},
          ];
          const s4 = {{type: 'fixed', proxy: {{scheme: 'socks4', host: 'q.test', port: 1081}},
                       overrides: {{http: null, https: null}}, bypass: []}};
          return buildAutoPac({{rules, defaultTarget: 't'}}, (id) => ({{t, s4}})[id] ?? null);
        }})()"""
    )
    check("generated PAC is pure ASCII", all(ord(ch) < 128 for ch in pac_text), "non-ASCII characters present")
    cases = [
        (("http://x.test/", "x.test"), "SOCKS5 [::1]:1080"),
        (("https://x.test/", "x.test"), "HTTPS p.test:8443"),
        (("ftp://x.test/", "x.test"), "HTTPS p.test:8443"),
        (("ws://x.test/", "x.test"), "SOCKS5 [::1]:1080"),
        (("http://ws4.test/", "ws4.test"), "SOCKS q.test:1081"),
        (("http://[2001:db8::7]/", "[2001:db8::7]"), "SOCKS q.test:1081"),
        (("http://[2001:db8::7]/", "2001:db8::7"), "SOCKS q.test:1081"),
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
        "https://sub.plain.test/",
        "https://mixed.test/api/v1",
        "http://mixed.test/api/v1",
        "http://re7.test/",
        "http://nope.test/",
        "not a url",
    ]
    resolved = t.page.eval(
        f"""(async () => {{
          const {{ resolveAuto }} = await import('/lib/pac.js');
          return {json.dumps(urls)}.map((u) => resolveAuto({json.dumps(t.auto)}, u)?.target ?? null);
        }})()"""
    )
    expect(
        "the address checker agrees with the PAC (https hides the path)",
        resolved,
        ["fb", "fb", "fa", "fb", "fb", "fa", None],
    )

    # What the interface says about a route must be what the browser does, skip lists included.
    web = t.web
    asked = [f"http://skip.test:{web}/", f"http://localhost:{web}/", "http://unmatched.test/", "http://www.b.test/"]
    said = t.page.eval(
        f"""(async () => {{
          const {{ routeOf }} = await import('/lib/pac.js');
          const {{ AUTO_PROFILE }} = await import('/lib/model.js');
          const config = {json.dumps({"profiles": t.profiles, **t.auto})};
          const answer = (mode) => {json.dumps(asked)}.map((url) => {{
            const route = routeOf(config, mode, url);
            return [route.to.id, route.skipped, route.rule];
          }});
          return [answer(AUTO_PROFILE), answer(config.profiles[0])];
        }})()"""
    )
    in_auto = [["direct", "list", -1], ["direct", "own", -1], ["fa", "", -1], ["fb", "", 0]]
    expect("Auto: the answer for a site follows the rules and the chosen proxy's skip list", said[0], in_auto)
    # (Via A's own list names localhost, and the browser reads that list itself in this mode.)
    one_proxy = [["direct", "list", -1], ["direct", "list", -1], ["fa", "", -1], ["fa", "", -1]]
    expect("one proxy for every site: the answer follows that proxy's skip list", said[1], one_proxy)
    # ...and the browser agrees, even for a proxy whose list is empty: it never proxies this device's own addresses.
    bare = fixed("fn", "No list", server("http", t.a), bypass=())
    lone = {"version": 2, "profiles": [bare], "rules": [], "defaultTarget": "fn"}
    saved = {"config": t.stored_config(), "activeId": "auto"}
    for mode, label in (("fn", "one proxy for every site"), ("auto", "Auto")):
        t.page.eval(f"chrome.storage.local.set({{config: {json.dumps(lone)}, activeId: {json.dumps(mode)}}})")
        # The title is written once the settings are with the browser; the old ones would answer the same.
        start = "LibreProxy: No list" if mode == "fn" else "LibreProxy: Auto"
        titled = f"t.startsWith({json.dumps(start)}) && t.includes('No list')"
        t.page.wait(f"chrome.action.getTitle({{}}).then(t => {titled})")
        t.goes("http://elsewhere.test/", "A|", f"{label}, with an empty skip list: sites go through the proxy")
        own = "...but the browser reaches this device's own addresses directly"
        t.goes(f"http://localhost:{web}/own", "ORIGIN|", own)
    # A list that ends in "<-loopback>" takes that exception away, in any spelling, and what the
    # interface says must follow: the browser reads the list from its last entry.
    looped = fixed("fl", "Loop", server("http", t.a), bypass=("localhost", "<-LOOPBACK>"))
    lone = {"version": 2, "profiles": [looped], "rules": [], "defaultTarget": "direct"}
    t.page.eval(f"chrome.storage.local.set({{config: {json.dumps(lone)}, activeId: 'fl'}})")
    t.page.wait("chrome.action.getTitle({}).then(t => t.startsWith('LibreProxy: Loop'))")
    own = f"http://localhost:{web}/looped"
    t.goes(own, "A|", 'one proxy whose skip list ends in "<-loopback>": this device\'s own addresses go to it too')
    said = t.page.eval(
        f"""(async () => {{
          const {{ routeOf }} = await import('/lib/pac.js');
          const {{ normalizeConfig }} = await import('/lib/model.js');
          const config = normalizeConfig({json.dumps(lone)});
          const route = routeOf(config, config.profiles[0], {json.dumps(own)});
          return [route.to.id, route.skipped];
        }})()"""
    )
    expect("...and the interface says the same", said, ["fl", ""])

    t.page.eval(f"chrome.storage.local.set({json.dumps(saved)})")
    t.page.wait("document.querySelectorAll('#nav .nav-item').length === 7")
    t.goes("http://unmatched.test/back", "A|", "(the settings of the other sections are back)")

    typed = [
        "https://WWW.Example.com:8443/path?x=1",
        "*.Example.com",
        ".example.com",
        "bücher.example",
        "[::1]:8080",
        "user@host.example",
        "not a site",
        "",
    ]
    cleaned = t.page.eval(f"import('/lib/model.js').then(m => {json.dumps(typed)}.map(m.cleanSite))")
    expect(
        "whatever is typed or pasted as a site is reduced to a host pattern",
        cleaned,
        ["www.example.com", "*.example.com", "example.com", "xn--bcher-kva.example", "::1", "host.example", "", ""],
    )
    pasted = ["socks5://127.0.0.1:1080", "proxy.corp.test:3128", "[::1]:8080", "socks://h.test", "plainhost"]
    pasted.append("ftp://x:1")
    parsed = t.page.eval(f"import('/lib/model.js').then(m => {json.dumps(pasted)}.map(m.parseServerText))")
    expect(
        "a pasted server is read as protocol, host and port",
        parsed,
        [
            {"scheme": "socks5", "host": "127.0.0.1", "port": 1080},
            {"scheme": None, "host": "proxy.corp.test", "port": 3128},
            {"scheme": None, "host": "::1", "port": 8080},
            {"scheme": "socks5", "host": "h.test", "port": None},
            None,
            None,
        ],
    )


def options_page(t: Env) -> None:
    page = t.page
    stored = len(t.profiles)

    # A script takes a pasted script and nothing else.
    page.click("#add-script")
    page.wait("!!document.querySelector('#pac-script')")
    page.click("#save")
    check("saving a script profile without a script is refused", "paste a PAC script" in t.problems(), t.problems())
    page.type("#pac-script", "function pick() { return 'DIRECT'; }")
    page.click("#save")
    refused = "must define FindProxyForURL" in t.problems()
    check("a PAC script without FindProxyForURL is refused", refused, t.problems())
    expect("neither attempt was stored", len(t.stored_config()["profiles"]), stored)
    page.click("#discard")
    page.wait("document.querySelectorAll('#nav .nav-item').length === 7")

    host, port, protocol = (f"[aria-label='Server: {part}']" for part in ("host", "port", "protocol"))
    page.click("#add-proxy")
    page.wait("document.querySelector('#editor .name')?.value === 'Proxy 1'")
    focused = page.eval("document.activeElement?.getAttribute('aria-label')")
    expect("a new proxy opens with the cursor in its host", focused, "Server: host")
    page.type("#editor .name", "Office")
    page.click("#save")
    refused = "enter the server's host" in t.problems()
    check("saving a proxy without a host is refused, with a reason", refused, t.problems())
    expect("refused changes are not stored", len(t.stored_config()["profiles"]), stored)
    at_field = page.eval(
        f"(e => [e.getAttribute('aria-invalid'), document.getElementById(e.getAttribute('aria-describedby')).textContent])"
        f"(document.querySelector({json.dumps(host)}))"
    )
    expect("...and the reason is also at the box itself", at_field, ["true", "Enter the server's host."])

    page.type(host, "bad host;x")
    page.click("#save")
    check("a host with spaces or separators is refused", "bare host name" in t.problems(), t.problems())

    page.type(host, "socks5://tunnel.corp.test")
    fields = json.dumps([protocol, host, port])
    filled = page.eval(f"{fields}.map(q => document.querySelector(q).value)")
    wanted = ["socks5", "tunnel.corp.test", "1080"]
    expect("pasting an address fills protocol, host and that protocol's port", filled, wanted)
    page.type(protocol, "http")
    page.type(host, "proxy.corp.test:3128")
    expect("pasting host:port fills the port", page.eval(f"document.querySelector({json.dumps(port)}).value"), "3128")
    page.type("#bypass", "localhost\n*.corp.test\n")
    page.click("#save")
    find = "d.config.profiles.find(p => p.name === 'Office')"
    office = page.wait(f"chrome.storage.local.get('config').then(d => {find})")
    check(
        "a proxy created in the options page is stored",
        office["proxy"] == {"scheme": "http", "host": "proxy.corp.test", "port": 3128}
        and office["bypass"] == ["localhost", "*.corp.test"],
        office,
    )
    expect("save bar disappears after saving", page.eval("document.querySelector('#save-bar').hidden"), True)
    expect("...and a line says that it was saved", t.said(), "Saved.")
    waiting = page.eval("document.querySelector('#used-by').textContent")
    check("a saved proxy that nothing uses says so, with both ways to use it", "not in use yet" in waiting, waiting)
    leftovers = [word for word in ("username", "password", "s3cret") if word in json.dumps(t.stored_config())]
    check("saving stores no login: one planted in the stored settings is gone", not leftovers, leftovers)
    t.shot(page, "options-proxy.png")

    page.click("#use-mode")
    active = page.wait(f"chrome.storage.local.get('activeId').then(d => d.activeId === {json.dumps(office['id'])})")
    check("a proxy can be put in use for everything from its own page", active)
    expect("...which then says so", page.eval("document.querySelector('#use-mode').textContent"), "In use")
    expect("...and so does the line about what just happened", t.said(), "Office is now used for every site.")
    named = page.eval("document.querySelector('#mode-name').textContent")
    expect("the mode in use is named on the left too", named, "Office")
    page.click("#stop-mode")
    stopped = page.wait("chrome.storage.local.get('activeId').then(d => d.activeId === 'direct')")
    check("Stop, next to it, goes Direct", stopped)
    page.click("#mode-system")
    handed = page.wait("chrome.storage.local.get('activeId').then(d => d.activeId === 'system')")
    check("the two buttons on the left use no proxy: Direct, or System", handed)
    pressed = page.eval("[...document.querySelectorAll('.mode-stop button')].map(e => e.getAttribute('aria-pressed'))")
    expect("...and they say which of the two is in use", pressed, ["false", "true"])
    page.click("#use-mode")
    page.wait(f"chrome.storage.local.get('activeId').then(d => d.activeId === {json.dumps(office['id'])})")

    # The rules of Auto mode.
    page.click("#nav .nav-item[data-id=auto]")
    count = len(t.rules)
    last = count + 1
    page.click("#add-rule")
    page.type(f"[aria-label='Rule {last}: pattern']", "https://WWW.New.test/some/path?q=1")
    shown = page.eval(f"document.querySelector(\"[aria-label='Rule {last}: pattern']\").value")
    expect("an address pasted where a site goes is reduced to the site", shown, "www.new.test")
    page.type(f"[aria-label='Rule {last}: where it goes']", "fb")
    page.type("#test-url", "deep.www.new.test/path")
    result = page.eval("document.querySelector('#test-result').textContent")
    expect("the address checker reflects unsaved edits", result, f"Via Brule {last}")
    hit = page.eval("[...document.querySelectorAll('.rule.hit input[type=text]')].map(e => e.value)")
    expect("...and marks the rule that decides", hit, ["www.new.test"])
    word = page.eval("getComputedStyle(document.querySelector('.rule.hit .match')).display !== 'none'")
    check("...with a word, not with a colour alone", word)
    note = page.eval("document.querySelector('#test-note').textContent")
    assumed = "Checked as https://deep.www.new.test/. On https:// the rules see the site only, never the path."
    expect("it says which address it checked when none was given in full", note, assumed)
    page.type("#test-url", f"http://skip.test:{t.web}/")
    result = page.eval("document.querySelector('#test-result').textContent")
    skipped = "Directon Via A's skip list (no rule matches, so it would go Via A)"
    expect("the checker knows a proxy's skip list: such a site goes Direct", result, skipped)
    page.type("#test-url", "localhost:8080")
    result = page.eval("document.querySelector('#test-result .to').textContent")
    expect("...and that the browser never sends this device's own addresses to a proxy", result, "Direct")
    page.type("#test-url", "deep.www.new.test/path")

    page.click("#add-rule")
    page.type(f"[aria-label='Rule {last + 1}: type']", "regex")
    page.type(f"[aria-label='Rule {last + 1}: pattern']", "(unclosed")
    reason = page.eval("document.querySelector('.rule.has-problem .problem')?.textContent ?? ''")
    pointed_out = reason == "Not a valid regular expression: unterminated group."
    check("a broken regular expression is pointed out while it is typed, in plain words", pointed_out, reason)
    box = json.dumps(f"[aria-label='Rule {last + 1}: pattern']")
    invalid = page.eval(f"document.querySelector({box}).getAttribute('aria-invalid')")
    expect("...and its box is marked invalid for a screen reader", invalid, "true")
    page.click("#save")
    check("...and cannot be saved", f"Auto rule {last + 1}" in t.problems(), t.problems())
    page.eval("document.querySelector(\".rule.has-problem [title='Remove rule']\").focus()")
    page.click(".rule.has-problem [title='Remove rule']")
    expect("removing a rule leaves the focus on the rule next to it", t.focus(), f"Rule {last}: remove rule")
    page.eval(f"document.querySelector(\"[aria-label='Rule {last}: move up']\").focus()")
    page.click(f"[aria-label='Rule {last}: move up']")
    expect("moving a rule keeps the focus on that rule's button", t.focus(), f"Rule {last - 1}: move up")
    page.click(f"[aria-label='Rule {last - 1}: move down']")

    page.click("#add-several")
    opened = page.eval("document.querySelector('#add-several').ariaExpanded")
    expect("the button says that its panel is open", opened, "true")
    page.type("#bulk-sites", "one.bulk.test\nhttps://two.bulk.test/x, one.bulk.test\nb.test\n")
    page.type("#bulk [aria-label='Where the new rules go']", "fb")
    page.click("#bulk-add")
    patterns = page.eval("[...document.querySelectorAll('#rules .rule[data-id] input[type=text]')].map(e => e.value)")
    added = patterns[count + 1 :]
    expect("pasting several sites adds a rule for each one that has none", added, ["one.bulk.test", "two.bulk.test"])
    page.click("#save")
    page.wait("document.querySelector('#save-bar').hidden")
    page.click("#use-mode")
    t.goes("http://deep.www.new.test/", "B|", "a rule added in the options page is live after saving")
    t.goes("http://two.bulk.test/", "B|", "...and so are the pasted ones")
    mode = page.eval("chrome.storage.local.get('activeId').then(d => d.activeId)")
    expect("Auto mode can be put in use from the rules page", mode, "auto")
    page.type("#test-url", "http://mixed.test/api/v1")
    t.shot(page, "options-rules.png")
    page.type("#test-url", "")

    # About: what this is, which version, and where its source is.
    page.click(".sidebar .nav-item[data-id=about]")
    expect("a page that is opened starts at its top", page.eval("scrollY"), 0)
    manifest = json.loads((ROOT / "extension" / "manifest.json").read_text())
    shown = page.eval("document.querySelector('#about-version').textContent")
    expect("About shows the version of the manifest", shown, manifest["version"])
    footer = page.eval("document.querySelector('#version').textContent")
    wanted = f"LibreProxy {manifest['version']} · GPL-3.0-or-later"
    expect("...and so does the line under the list on the left", footer, wanted)
    links = page.eval("[...document.querySelectorAll('#editor a')].map(a => [a.href, a.target, a.rel])")
    # Compared with the list the audit holds, not with the extension's own.
    policy = (ROOT / "tools" / "audit.py").read_text()
    allowed = re.findall(r'"(https://[^"]+)",', policy.split('"links": [', 1)[1].split("]", 1)[0])
    odd = [link for link in links if link[0] not in allowed or link[1:] != ["_blank", "noopener noreferrer"]]
    check(
        "every link leads to one of the project's own pages, in a new tab that is told nothing",
        len(links) == 11 and len(allowed) == 11 and not odd,
        odd or links,
    )
    told = page.eval("[...document.querySelectorAll('#editor a .unseen')].map(e => e.textContent.trim())")
    expect("...and a screen reader is told that each one opens a new tab", set(told), {"(opens in a new tab)"})
    groups = page.eval("['does', 'cannot', 'never'].map(id => document.querySelectorAll(`#about-${id} li`).length)")
    expect("About tells apart what it does, what the browser forbids and what only its code forbids", groups, [3, 4, 4])
    refused = page.eval(
        "import('/lib/dom.js').then(m => { try { m.link('javascript:alert(1)', 'x'); return 'allowed'; }"
        " catch (e) { return e.message; } })"
    )
    check("the link builder refuses anything that is not an https address", "not an https address" in refused, refused)
    licence = page.eval("document.querySelector('#licence-note').textContent")
    free = "GNU General Public License, version 3 or later" in licence
    check("About says under which licence it is free software", free, licence)
    t.shot(page, "options-about.png")
    page.click(".sidebar .nav-item[data-id=auto]")


def backup_round_trip(t: Env) -> None:
    page = t.page
    before = t.stored_config()
    page.click("#export")
    backup = wait_for_file(t.downloads)
    data = json.loads(backup.read_text())
    check(
        "export writes a backup of what is saved: proxies, scripts and rules",
        data.get("app") == "libreproxy" and data["config"] == before and len(before["profiles"]) == 7,
        backup.name,
    )
    leftovers = [word for word in ("username", "password", "s3cret") if word in backup.read_text()]
    check("the backup holds no login", not leftovers, leftovers)

    page.click("#nav .nav-item[data-id=fb]")
    page.click("#delete-profile")
    warned = page.eval("document.querySelector('#confirm-detail').textContent")
    check("deleting a proxy that rules use says what will happen to them", "will go Direct" in warned, warned)
    page.click("#confirm-ok")
    page.wait("document.querySelectorAll('#nav .nav-item').length === 7")
    page.click("#save")
    after_delete = page.wait("chrome.storage.local.get('config').then(d => d.config.profiles.length === 6 && d.config)")
    wanted = sum(r["target"] in ("fb", "direct") for r in before["rules"])
    check(
        "deleting a proxy sends the rules that used it Direct",
        sum(r["target"] == "direct" for r in after_delete["rules"]) == wanted
        and all(r["target"] != "fb" for r in after_delete["rules"]),
        after_delete["rules"],
    )

    set_file_input(page, "#import-file", str(backup))
    page.wait("document.querySelector('#confirm-dialog').open")
    effect = page.eval("document.querySelector('#confirm-detail').textContent")
    wanted = "Auto is in use: the rules in this file decide where sites go as soon as you confirm."
    expect("with Auto in use, restoring says that the file's rules will decide at once", effect, wanted)
    page.click("#confirm-ok")
    restored = page.wait("chrome.storage.local.get('config').then(d => d.config.profiles.length === 7 && d.config)")
    expect("importing the backup restores everything", restored, before)
    active = page.eval("chrome.storage.local.get('activeId').then(d => d.activeId)")
    expect("importing keeps the mode that is in force", active, "auto")
    said = page.wait("(text => text.includes('Restored') && text)(document.querySelector('#status').textContent)")
    check("...and says what was restored, and that the mode did not change", "Mode unchanged: Auto." in said, said)

    shown = "!document.querySelector('#message').hidden && document.querySelector('#message').textContent"
    junk = Path(t.downloads) / "junk.json"
    junk.write_text(json.dumps({"app": "something-else", "profiles": []}))
    set_file_input(page, "#import-file", str(junk))
    message = page.wait(shown)
    check("a foreign file is rejected with a message", "not a LibreProxy backup" in message, message)

    renamed = Path(t.downloads) / "backup.txt"
    renamed.write_text(backup.read_text())
    set_file_input(page, "#import-file", str(renamed))
    message = page.wait(f"(t => t.includes('.json') && t)({shown})")
    check("a file whose name does not end in .json is refused, whatever it holds", "ends in .json" in message, message)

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

    # The mode in use is what is saved, never what is being edited. Via A is put in use and then
    # deleted without saving: the browser still uses it, and the page must not say otherwise.
    mode_name = "document.querySelector('#mode-name').textContent"
    t.activate("fa")
    page.wait(f"{mode_name} === 'Via A'")

    def delete_via_a() -> None:
        page.click("#nav .nav-item[data-id=fa]")
        page.click("#delete-profile")
        page.click("#confirm-ok")
        page.wait("!!document.querySelector('#mode-gone')")

    delete_via_a()
    still = page.eval(mode_name)
    expect("a proxy in use that is deleted but not saved is still named as the mode in use", still, "Via A")
    t.goes("http://anything.test/still", "A|", "...because the browser still uses it")
    hint = "document.querySelector('#use-hint').textContent"
    held = page.eval(f"(b => b.disabled && {hint})(document.querySelector('#use-mode'))")
    expect("while there are unsaved changes no mode can be put in use from this page", held, "Save your changes first.")
    # A restore now works from what is saved, too: Via A is in use, and the file's Via A points at proxy B.
    moved = json.loads(json.dumps(data))
    next(p for p in moved["config"]["profiles"] if p["id"] == "fa")["proxy"]["port"] = port_of(t.b)
    elsewhere = Path(t.downloads) / "moved.json"
    elsewhere.write_text(json.dumps(moved))
    set_file_input(page, "#import-file", str(elsewhere))
    page.wait("document.querySelector('#confirm-dialog').open")
    asked = page.eval("document.querySelector('#confirm-message').textContent")
    sizes = "Replace what is saved (6 proxies, 1 script and"
    check("restoring counts what is saved, not what is being edited", asked.startswith(sizes), asked)
    effect = page.eval("document.querySelector('#confirm-detail').textContent")
    wanted = (
        "Via A is in use: the file's version of it takes over as soon as you confirm. "
        "Your unsaved changes will be lost."
    )
    expect("...and says that the proxy in use will change, and that the edits will be lost", effect, wanted)
    page.click("#confirm-ok")
    t.goes("http://anything.test/moved", "B|", "...which is what then happens")
    said = page.wait("(text => text.includes('Restored') && text)(document.querySelector('#status').textContent)")
    check("...and the line about it says that the mode is still the same", "Mode unchanged: Via A." in said, said)

    # Saving the deletion of the proxy in use hands the proxy settings back to the browser, and says so.
    delete_via_a()
    page.click("#save")
    page.wait("chrome.storage.local.get('activeId').then(d => d.activeId === 'system')")
    wanted = "Via A was in use and is gone. Mode is now System (the browser's own settings)."
    expect("saving the deletion of the proxy in use says that the mode is now System", t.said(), wanted)
    expect("...and so does the name on the left", page.eval(mode_name), "System")

    # A write the browser refuses changes nothing on the page, and says so.
    page.click("#nav .nav-item[data-id=fb]")
    page.type("#editor .name", "Never stored")
    refuse = "chrome.storage.local.set = () => Promise.reject(new Error('QUOTA_BYTES quota exceeded'))"
    page.eval(f"(() => {{ window.realSet = chrome.storage.local.set; {refuse}; }})()")
    page.click("#save")
    message = page.wait("!document.querySelector('#message').hidden && document.querySelector('#message').textContent")
    refused = "Nothing was saved." in message and "quota exceeded" in message
    check("a save the browser refuses says so", refused, message)
    check("...and the changes stay unsaved on the page", not page.eval("document.querySelector('#save-bar').hidden"))
    page.eval("(() => { chrome.storage.local.set = window.realSet; })()")
    page.click("#discard")

    page.eval(f"chrome.storage.local.set({{config: {json.dumps(stored)}, activeId: 'auto'}})")
    page.wait(f"document.querySelectorAll('#nav .nav-item').length === {len(stored['profiles']) + 1}")
    page.wait(f"{mode_name} === 'Auto'")


def toolbar_popup(t: Env) -> None:
    """The real toolbar popup, opened by the browser over a web page."""
    page, web = t.page, t.web
    route_now = "[document.querySelector('#route .to').textContent, document.querySelector('#route .why').textContent]"
    chosen = "document.querySelector('#choice').selectedOptions[0].textContent"
    first_rule = "chrome.storage.local.get('config').then(d => [d.config.rules[0].pattern, d.config.rules[0].target])"

    def shows(popup: Page, name: str, wanted: list[str]) -> None:
        """Checks where the popup says the site goes. A click takes a moment to show."""
        expect(name, eventually(lambda: popup.eval(route_now), lambda got: got == wanted, timeout=3), wanted)

    def first_is(name: str, wanted: list[str]) -> None:
        """Checks the first rule that is stored."""
        expect(name, eventually(lambda: page.eval(first_rule), lambda got: got == wanted, timeout=3), wanted)

    t.activate("auto")
    t.goes("http://unmatched.test/again", "A|", "Auto mode is in force again")
    site = t.browser.open(f"http://www.shop.test:{web}/cart")
    t.browser.send("Page.bringToFront", session=site.session)
    address = "chrome.tabs.query({active: true, currentWindow: true}).then(tabs => tabs[0]?.url ?? null)"
    expect("the extension cannot read a tab's address on its own", t.worker.eval(address), None)

    # Opened by the extension rather than by a click, the popup is lent nothing.
    t.worker.eval("chrome.action.openPopup()")
    bare = t.browser.attach(f"{t.ext}/popup/popup.html")
    bare.wait("document.querySelectorAll('.mode').length === 10")
    seen = bare.eval(f"{address}.then(url => [url, document.querySelector('#site').hidden])")
    expect("without the tab's address the popup lists the modes and says nothing about a site", seen, [None, True])
    t.close_popup(bare)

    real = t.popup_on("/cart")
    host = real.eval("document.querySelector('#site .host').textContent")
    expect("a click on the toolbar button lends the popup the tab's address", host, "www.shop.test")
    shows(real, "the popup says where the site goes now, and why", ["Via A", "no rule matches"])
    labels = real.eval("[...document.querySelectorAll('#choice option')].map(e => e.textContent)")
    check(
        "it offers Direct and every proxy and script for this site, with none chosen yet",
        labels[:3] == ["None", "Direct (no proxy)", "Via A"] and len(labels) == 9 and real.eval(chosen) == "None",
        labels,
    )
    one_bar = "(m => document.documentElement.scrollWidth <= innerWidth && m.scrollHeight <= m.clientHeight)"
    one_bar += "(document.querySelector('#modes'))"
    check("the popup has one scroll bar at most: nothing in it scrolls by itself", real.eval(one_bar))
    in_view = "(r => r.top >= 0 && r.bottom <= innerHeight + 1)"
    in_view += "(document.querySelector('#site').getBoundingClientRect())"
    check("...and the part about the site stays in view, however many modes there are", real.eval(in_view))
    real.type("#choice", "fb")
    t.goes(f"http://www.shop.test:{web}/checkout", "B|", "one choice sends the site through a proxy")
    shows(real, "...and the popup shows the new route", ["Via B", "rule 1: shop.test"])
    expect("...with the focus still on the list that was used", t.focus(real), "choice")
    first_is("the rule is about the site, without www, and goes first", ["shop.test", "fb"])
    page.click("#nav .nav-item[data-id=auto]")
    shown = page.wait("document.querySelector(\"[aria-label='Rule 1: pattern']\")?.value")
    expect("the options page picks up the popup's change", shown, "shop.test")
    t.shot(real, "popup.png")

    site.eval("window.loadedBeforeTheChange = true")
    real.click("#reload-tab")
    again = site.wait("!window.loadedBeforeTheChange && document.readyState === 'complete' && document.body.innerText")
    check("the popup's reload button loads the page again, through the new route", again.startswith("B|"), again)
    eventually(t.browser.targets, lambda found: not any(i["url"].endswith("/popup.html") for i in found))
    site.close()

    # A deeper host: the choice can be about it or about a site above it.
    deep = t.browser.open(f"http://app.eu.shop.test:{web}/")
    t.browser.send("Page.bringToFront", session=deep.session)
    real = t.popup_on(f"app.eu.shop.test:{web}/")
    scopes = real.eval("[...document.querySelectorAll('#scope option')].map(e => e.value)")
    above = ["app.eu.shop.test", "eu.shop.test", "shop.test"]
    expect("for a deeper host the choice can be about any site above it", scopes, above)
    shows(real, "a rule for the site above already covers it", ["Via B", "decided by rule 1: shop.test"])
    expect("...while the host itself has no rule of its own", real.eval(chosen), "None")
    real.type("#choice", "direct")
    shows(real, "a choice for the host wins over the rule for the site above", ["Direct", "rule 1: app.eu.shop.test"])
    real.type("#scope", "shop.test")
    expect("the rule for the site above is still there", real.eval(chosen), "Via B")
    real.type("#choice", "fs")
    still = ["Direct", "decided by rule 1: app.eu.shop.test"]
    shows(real, "changing it does not override the more specific choice", still)
    first_is("...and keeps the rule where it was", ["app.eu.shop.test", "direct"])
    real.type("#scope", "app.eu.shop.test")
    real.type("#choice", "")
    shows(real, "None removes the host's own rule", ["Via SOCKS5", "decided by rule 1: shop.test"])

    real.click("#show-rule")
    shown = page.wait("document.querySelector('.rule.shown [data-act=pattern]')?.value")
    expect("Show rule opens the options page on the rule that decides", shown, "shop.test")
    eventually(t.browser.targets, lambda found: not any(i["url"].endswith("/popup.html") for i in found))
    t.browser.send("Page.bringToFront", session=deep.session)  # the options page came to the front
    real = t.popup_on(f"app.eu.shop.test:{web}/")

    real.eval("document.querySelector('.mode[data-id=direct]').focus()")
    real.click(".mode[data-id=direct]")
    t.goes(f"http://anything.test:{web}/direct", "ORIGIN|", "choosing a mode in the popup applies it")
    shows(real, "...and the popup, still open, shows it", ["Direct", "no proxy is in use"])
    expect("...with the focus still on the mode that was chosen", t.focus(real), "direct")
    before = real.eval("document.querySelector('#rule-note').textContent")
    wanted = "A rule takes effect in Auto mode. Now no proxy is in use."
    expect("outside Auto mode the popup says so before anything is chosen", before, wanted)
    real.type("#scope", "shop.test")
    waiting = real.eval("document.querySelector('#rule-note').textContent")
    wanted = "shop.test has a rule, but Auto is not in use: no proxy is in use."
    expect("...and that the site's rule is waiting", waiting, wanted)
    then = real.eval("document.querySelector('#use-auto').title")
    wanted = "Then shop.test goes through Via SOCKS5, and the other sites go where the Auto rules say."
    expect("...and the button that switches says what Auto mode would do", then, wanted)
    real.click("#use-auto")
    t.goes("http://www.shop.test/", "S|www.shop.test:80", "...and switches to Auto mode with one click")
    t.close_popup(real)

    # One proxy for every site: a site on that proxy's skip list goes Direct, and the popup says so.
    t.activate("fa")
    skipped = t.browser.open(f"http://skip.test:{web}/page")
    t.browser.send("Page.bringToFront", session=skipped.session)
    real = t.popup_on("/page")
    shows(real, "the popup knows the skip list of the proxy in use", ["Direct", "on Via A's skip list"])
    t.goes(f"http://skip.test:{web}/really", "ORIGIN|", "...which is what the browser does")
    real.click("#open-about")
    version = page.wait("document.querySelector('#about-version')?.textContent")
    manifest = json.loads((ROOT / "extension" / "manifest.json").read_text())
    expect("the popup's last line opens About", version, manifest["version"])
    eventually(t.browser.targets, lambda found: not any(i["url"].endswith("/popup.html") for i in found))
    skipped.close()

    # With a few proxies the choices are buttons, one click each.
    few = {"version": 2, "profiles": t.profiles[:2], "rules": [], "defaultTarget": "direct"}
    page.eval(f"chrome.storage.local.set({{config: {json.dumps(few)}, activeId: 'auto'}})")
    page.wait("document.querySelectorAll('#nav .nav-item').length === 3")
    t.browser.send("Page.bringToFront", session=deep.session)
    real = t.popup_on(f"app.eu.shop.test:{web}/")
    labels = real.eval("[...document.querySelectorAll('#choices .chip')].map(e => e.textContent)")
    expect("with five choices or fewer they are buttons", labels, ["None", "Direct", "Via A", "Via B"])
    real.eval("document.querySelector('#choices .chip[data-target=fb]').focus()")
    real.click("#choices .chip[data-target=fb]")
    shows(real, "...and one click writes the rule", ["Via B", "rule 1: app.eu.shop.test"])
    pressed = real.eval("document.activeElement.getAttribute('aria-pressed') + document.activeElement.dataset.target")
    expect("...leaving the focus on the button, which now says it is pressed", pressed, "truefb")
    t.close_popup(real)

    other = t.browser.open(f"http://www.bank.test:{web}/account")
    t.browser.send("Page.bringToFront", session=other.session)
    expect("the click lent that one tab only: another tab's address stays out of reach", t.worker.eval(address), None)
    other.close()
    deep.close()


def hardening(t: Env) -> None:
    """Security properties. Runs last: the probes at the end trigger violations on purpose."""
    page = t.page
    check(
        "the whole run caused no uncaught error, console.error or CSP violation",
        not t.browser.problems,
        t.browser.problems,
    )

    # A mode that cannot be applied must not look as if it were in force.
    saved = page.eval("chrome.storage.local.get(['config', 'activeId'])")
    broken = fixed("fz", "Broken", {"scheme": "http", "host": "", "port": 8080})
    stuck = {"version": 2, "profiles": [broken], "rules": [], "defaultTarget": "direct"}
    page.eval(f"chrome.storage.local.set({{config: {json.dumps(stuck)}, activeId: 'fz'}})")
    title = page.wait("chrome.action.getTitle({}).then(t => t.includes('Broken') && t)")
    failed = "is not in use" in title
    check("a mode that could not be applied is shown as failed in the toolbar, not as in use", failed, title)
    logged = eventually(lambda: [entry for entry in t.browser.problems if "could not apply" in str(entry)], bool)
    check("...and the failure is logged", bool(logged), t.browser.problems)
    page.eval(f"chrome.storage.local.set({json.dumps(saved)})")
    page.wait("chrome.action.getTitle({}).then(t => !t.includes('Broken'))")
    t.browser.problems.clear()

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
            {"id": "sw", "type": "switch", "name": "old", "rules": []},
        ],
        "rules": [{"id": "__proto__", "kind": "exec", "pattern": 5, "target": "nowhere"}, "junk"],
        "defaultTarget": "gone",
    }
    whole = page.eval(f"import('/lib/model.js').then(m => m.normalizeConfig({json.dumps(hostile)}))")
    cleaned = whole["profiles"]
    odd = whole["rules"][0]
    check(
        "untrusted rules are normalised: reserved id replaced, unknown type and missing targets fall back",
        len(whole["rules"]) == 1
        and odd["id"] != "__proto__"
        and (odd["kind"], odd["pattern"], odd["target"]) == ("host", "5", "direct")
        and whole["defaultTarget"] == "direct",
        whole,
    )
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
          const {{ buildAutoPac }} = await import('/lib/pac.js');
          const fa = {json.dumps(t.profiles[0])};
          return buildAutoPac({json.dumps(injected)}, (id) => (id === 'fa' ? fa : null));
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
    auto_mode,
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
