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

    popup = t.browser.open(f"chrome-extension://{t.ext}/popup/popup.html", width=340, height=420)
    popup.wait("document.querySelectorAll('.mode').length === 3")
    modes = popup.eval("[...document.querySelectorAll('.mode .name')].map(e => e.textContent)")
    expect("with no proxy yet the popup offers Direct, Auto and System", modes, ["Direct", "Auto", "System"])
    active = popup.eval("document.querySelector('.mode.active .name').textContent")
    expect("...and System, which changes nothing, is the mode in force", active, "System")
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
    check("saving a proxy without a host is refused, with a reason", "needs a host" in t.problems(), t.problems())
    expect("refused changes are not stored", len(t.stored_config()["profiles"]), stored)

    page.type(host, "bad host;x")
    page.click("#save")
    check("a host with spaces or separators is refused", "bare hostname" in t.problems(), t.problems())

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
    leftovers = [word for word in ("username", "password", "s3cret") if word in json.dumps(t.stored_config())]
    check("saving stores no login: one planted in the stored settings is gone", not leftovers, leftovers)
    t.shot(page, "options-proxy.png")

    page.click("#use-mode")
    active = page.wait(f"chrome.storage.local.get('activeId').then(d => d.activeId === {json.dumps(office['id'])})")
    check("a proxy can be put in use for everything from its own page", active)
    expect("...which then says so", page.eval("document.querySelector('#use-mode').textContent"), "In use")

    # The rules of Auto mode.
    page.click("#nav .nav-item[data-id=auto]")
    count = len(t.rules)
    last = count + 1
    page.click("#add-rule")
    page.type(f"[aria-label='Rule {last}: pattern']", "https://WWW.New.test/some/path?q=1")
    shown = page.eval(f"document.querySelector(\"[aria-label='Rule {last}: pattern']\").value")
    expect("an address pasted where a site goes is reduced to the site", shown, "www.new.test")
    page.type(f"[aria-label='Rule {last}: goes through']", "fb")
    page.type("#test-url", "deep.www.new.test/path")
    result = page.eval("document.querySelector('#test-result').textContent")
    expect("the address checker reflects unsaved edits", result, f"Via Brule {last}")
    hit = page.eval("[...document.querySelectorAll('.rule.hit input[type=text]')].map(e => e.value)")
    expect("...and marks the rule that decides", hit, ["www.new.test"])

    page.click("#add-rule")
    page.type(f"[aria-label='Rule {last + 1}: type']", "regex")
    page.type(f"[aria-label='Rule {last + 1}: pattern']", "(unclosed")
    reason = page.eval("document.querySelector('.rule.has-problem .problem')?.textContent ?? ''")
    pointed_out = "not a valid regular expression" in reason
    check("a broken regular expression is pointed out while it is typed", pointed_out, reason)
    page.click("#save")
    check("...and cannot be saved", f"Auto rule {last + 1}" in t.problems(), t.problems())
    page.click(".rule.has-problem [title='Remove rule']")

    page.click("#add-several")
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
    warned = page.eval("document.querySelector('#confirm-message').textContent")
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
    page.click("#confirm-ok")
    restored = page.wait("chrome.storage.local.get('config').then(d => d.config.profiles.length === 7 && d.config)")
    expect("importing the backup restores everything", restored, before)
    active = page.eval("chrome.storage.local.get('activeId').then(d => d.activeId)")
    expect("importing keeps the mode that is in force", active, "auto")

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
    route_now = "[document.querySelector('#route .to').textContent, document.querySelector('#route .why').textContent]"
    chosen = "document.querySelector('#choices .chip.on').textContent"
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
    shows(real, "the popup says where the site goes now, and why", ["Via A", "no rule for this site"])
    labels = real.eval("[...document.querySelectorAll('#choices .chip')].map(e => e.textContent)")
    check(
        "it offers Direct and every proxy and script for this site, with none chosen yet",
        labels[:3] == ["No rule", "Direct", "Via A"] and len(labels) == 9 and real.eval(chosen) == "No rule",
        labels,
    )
    real.click("#choices .chip[data-target=fb]")
    t.goes(f"http://www.shop.test:{web}/checkout", "B|", "one click sends the site through a proxy")
    shows(real, "...and the popup shows the new route", ["Via B", "rule: shop.test"])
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
    shows(real, "a rule for the site above already covers it", ["Via B", "rule: shop.test"])
    expect("...while the host itself has no rule of its own", real.eval(chosen), "No rule")
    real.click("#choices .chip[data-target=direct]")
    own = ["Direct", "rule: app.eu.shop.test"]
    shows(real, "a choice for the host wins over the rule for the site above", own)
    real.type("#scope", "shop.test")
    expect("the rule for the site above is still there", real.eval(chosen), "Via B")
    real.click("#choices .chip[data-target=fs]")
    shows(real, "changing it does not override the more specific choice", own)
    first_is("...and keeps the rule where it was", ["app.eu.shop.test", "direct"])
    real.type("#scope", "app.eu.shop.test")
    real.click("#choices .chip[data-target='']")
    shows(real, "No rule removes the host's own rule", ["Via SOCKS5", "rule: shop.test"])

    real.click(".mode[data-id=direct]")
    t.goes(f"http://anything.test:{web}/direct", "ORIGIN|", "choosing a mode in the popup applies it")
    shows(real, "...and the popup, still open, shows it", ["Direct", "no proxy is in use"])
    real.type("#scope", "shop.test")
    waiting = real.eval("document.querySelector('#site .hint')?.textContent")
    wanted = "The choice above takes effect in Auto mode."
    expect("outside Auto mode the popup says that the site's rule is waiting", waiting, wanted)
    real.click("#use-auto")
    t.goes("http://www.shop.test/", "S|www.shop.test:80", "...and switches to Auto mode with one click")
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
