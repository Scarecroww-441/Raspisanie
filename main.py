r"""Entry point for the school-schedule application.

Launch from the repo root ONLY with the project interpreter:
    raspisanie\Scripts\python.exe main.py   (or run.bat)

The app NEVER opens a browser. A missing ui/index.html and ANY exception
before/during webview.start() are loud: full traceback goes to stderr AND is
appended to start_log.txt next to main.py, and the process exits non-zero
(run.bat keeps the console open with pause).

Startup is OBSERVABLE (Д3.4): every launch appends a line to start_log.txt
with the exact URI fed to webview, ui file presence, cwd and versions. A
best-effort native WebView2 navigation hook (Starting/Completed/failed) plus
a JS probe of the app shell turn a сорванная навигация into a logged "URL +
причина" instead of a silent ERR_FILE_NOT_FOUND. pywebview's `loaded` event
alone is NOT treated as proof that ui loaded (it fires on error pages too).

Plan Б (Д3.4): serve ui over http instead of file:// to dodge the whole
file://-class of WebView2 errors. Enabled with `--http` or env RASPI_UI_HTTP=1.
"""

from __future__ import annotations

import datetime
import http.server
import json
import os
import sys
import threading
import time
import traceback


def _now() -> str:
    return datetime.datetime.now().isoformat(timespec="seconds")


def _log_path() -> "pathlib.Path":
    import pathlib

    from backend._paths import writable_base

    return writable_base() / "start_log.txt"


def log_line(line: str) -> None:
    """Append one timestamped line to start_log.txt (never silent)."""
    text = f"[{_now()}] {line}\n"
    try:
        with _log_path().open("a", encoding="utf-8") as fh:
            fh.write(text)
            fh.flush()
    except OSError as log_err:
        print(f"[launch] could not append to start_log.txt: {log_err}", file=sys.stderr)


def fail(reason: str, exc: BaseException | None = None, code: int = 1) -> None:
    """Loud exit WITHOUT touching a browser: full text -> stderr + start_log.txt (append)."""
    header = f"[launch] FAIL: {reason}"
    detail = f"[launch] {type(exc).__name__}: {exc}" if exc else ""
    cwd = f"[launch] cwd: {os.getcwd()}"
    hint = "[launch] Run from repo root: raspisanie\\Scripts\\python.exe main.py (or run.bat)"
    text = "\n".join(part for part in (header, detail, cwd, hint) if part)
    tb_text = traceback.format_exc()
    full = text + ("\n" + tb_text if tb_text else "")
    try:
        with _log_path().open("a", encoding="utf-8") as fh:
            fh.write(full + "\n")
            fh.flush()
    except OSError as log_err:
        print(f"[launch] could not write {_log_path().name}: {log_err}", file=sys.stderr)
    print(full, file=sys.stderr)
    sys.exit(code)


def _pywebview_version() -> str:
    try:
        from webview._version import version as ver

        return str(ver)
    except Exception:
        import webview

        return str(getattr(webview, "__version__", getattr(webview, "version", "unknown")))


def _start_http_ui_server(ui_dir: "pathlib.Path", project_root: "pathlib.Path"):
    """Plan Б: serve project_root over http on 127.0.0.1 (free port).

    ui/index.html references subresources by relative paths, so
    http://host/ui/index.html resolves them (style.css, *.js) correctly.
    Cache is disabled (no-store) so freshness is never an issue either.
    Returns (server, url).
    """

    class _Handler(http.server.SimpleHTTPRequestHandler):
        def __init__(self, *args, **kwargs):
            super().__init__(*args, directory=str(project_root), **kwargs)

        def end_headers(self):
            self.send_header("Cache-Control", "no-store, no-cache, must-revalidate")
            self.send_header("Pragma", "no-cache")
            self.send_header("Expires", "0")
            super().end_headers()

        def log_message(self, fmt, *args):
            pass  # keep http chatter out of the app console

    host = "127.0.0.1"
    srv = http.server.ThreadingHTTPServer((host, 0), _Handler)
    port = srv.server_address[1]
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    url = f"http://{host}:{port}/ui/index.html"
    log_line(f"PLAN_B http server started root={project_root} port={port} url={url} ui_exists={(ui_dir / 'index.html').is_file()}")
    return srv, url


_nav_failed_logged = False
_nav_lock = threading.Lock()


def _mark_nav_failed(url: str, reason: str) -> None:
    """Log a сорванная навигация exactly once per launch with URL + reason."""
    global _nav_failed_logged
    with _nav_lock:
        if _nav_failed_logged:
            return
        _nav_failed_logged = True
    log_line(f"NAV FAILURE url={url} reason={reason}")


def _webview2_runtime_version(webview_ctrl) -> str:
    """Best-effort WebView2 runtime version from a live WebView2 control."""
    try:
        return str(getattr(webview_ctrl.CoreWebView2.Environment, "BrowserVersionString", "unknown"))
    except Exception:
        return "unknown"


def _hresult_reason(args) -> str:
    try:
        status = args.WebErrorStatus
        return f"web_error_status={status}" if status is not None else "web_error_status=<none>"
    except Exception:
        return "web_error_status=<n/a>"


def _attach_nav_hook(window, nav_url: str) -> None:
    """Best-effort native WebView2 navigation hook (edgechromium only).

    Logs NavigationStarting/NavigationCompleted; on failure logs URL + reason
    (IsSuccess False / WebErrorStatus). Runs on a daemon thread, waiting until
    the webview control appears. Falls back silently on other backends.
    """

    def run():
        wv = None
        for _ in range(250):
            g = getattr(window, "gui", None)
            n = getattr(window, "native", None)
            candidates = [g, n]
            for host in candidates:
                if host is None:
                    continue
                wv = getattr(host, "webview", None)
                if wv is None:
                    browser = getattr(host, "browser", None)
                    if browser is not None:
                        wv = getattr(browser, "webview", None)
                if wv is not None:
                    break
            if wv is not None:
                break
            time.sleep(0.1)
        if wv is None:
            log_line("NAV HOOK not attached: webview control never appeared (backend may not be WebView2)")
            return
        rt = "unknown"
        try:
            rt = _webview2_runtime_version(wv)
        except Exception:
            pass
        log_line(f"NAV HOOK attached backend=edgechromium webview2_runtime={rt}")

        def on_starting(sender, args):
            try:
                uri = str(getattr(args, "Uri", None) or getattr(sender, "Source", "?"))
            except Exception:
                uri = "?"
            log_line(f"NAV STARTING url={uri}")

        def on_completed(sender, args):
            try:
                ok = bool(args.IsSuccess)
            except Exception:
                ok = True
            try:
                uri = str(getattr(sender, "Source", "?"))
            except Exception:
                uri = "?"
            if ok:
                log_line(f"NAV COMPLETED OK url={uri}")
            else:
                reason = _hresult_reason(args)
                try:
                    hint = f"http_status={args.HttpStatusCode}"
                except Exception:
                    hint = ""
                log_line(f"NAV COMPLETED FAIL url={uri} is_success=False {reason} {hint}".strip())
                _mark_nav_failed(uri, f"{reason} {hint}".strip())

        def on_init_completed(sender, args):
            try:
                if not args.IsSuccess:
                    log_line(f"COREWEBVIEW2 INIT FAIL exception={getattr(args, 'InitializationException', '<n/a>')}")
            except Exception:
                pass

        try:
            wv.NavigationStarting += on_starting
            wv.NavigationCompleted += on_completed
            wv.CoreWebView2InitializationCompleted += on_init_completed
            log_line("NAV HOOK events attached")
        except Exception as e:
            log_line(f"NAV HOOK event attach failed: {type(e).__name__}: {e}")

    threading.Thread(target=run, daemon=True).start()


def _probe_app_shell(window, nav_url: str) -> None:
    """JS-level check that the real app shell (not an error page) is loaded.

    pywebview `loaded` fires even on WebView2 error pages, so it is not proof
    of ui load. On `loaded`, probe the DOM for the app shell (#appContainer /
    #content from index.html). Runs from a timer thread (evaluate_js blocks).
    """

    def probe():
        try:
            res = window.evaluate_js(
                "JSON.stringify({url: location.href, has_app: !!(document.getElementById('appContainer') || document.getElementById('content')), title: document.title})"
            )
        except Exception as e:
            _mark_nav_failed(
                nav_url, f"js_probe bridge error ({type(e).__name__}: {e}) — pywebview JS not injected (error page?)"
            )
            return
        url = nav_url
        has_app = False
        if isinstance(res, str):
            try:
                data = json.loads(res)
                url = data.get("url") or url
                has_app = bool(data.get("has_app"))
            except Exception:
                pass
        if has_app:
            canary = "none"
            pv_info = "n/a|false|-1"
            errs_json = "[]"
            n_errs = -1
            errs_list = []
            if isinstance(res, str):
                try:
                    canary = window.evaluate_js("(typeof window.renderScheduleView === 'function') ? 'renderScheduleView' : (typeof window.setNavigationLocked === 'function') ? 'setNavigationLocked' : (typeof window.initSchoolShell === 'function') ? 'initSchoolShell' : 'none'")
                    pv_info = window.evaluate_js("(typeof window.pywebview) + '|' + (!!(window.pywebview && window.pywebview.api)) + '|' + ((window.pywebview && window.pywebview.api) ? Object.keys(window.pywebview.api).length : -1)")
                    errs_json = window.evaluate_js("JSON.stringify(window.__uiBoot ? window.__uiBoot.errors : [])")
                    es = json.loads(errs_json) if isinstance(errs_json, str) else []
                    errs_list = es if isinstance(es, list) else []
                    n_errs = len(errs_list)
                except Exception:
                    pass
            pv_parts = pv_info.split("|") if isinstance(pv_info, str) else ["n/a", "false", "-1"]
            js_live = isinstance(canary, str) and canary != "none"
            log_line("NAV PROBE OK shell=" + str(has_app) + " js_live=" + str(js_live) + " canary=" + str(canary) + " n_errs=" + str(n_errs) + " pywebview=" + str(pv_parts[0]) + " api=" + str(pv_parts[1]) + " api_keys=" + str(pv_parts[2]) + " url=" + str(url))
            _bridge_attempt(window, url)
        else:
            eh = json.dumps(errs_list, ensure_ascii=False)[:200] if isinstance(errs_list, list) and errs_list else "window.__uiBoot absent (loader did not run) / app shell missing (error page?)"
            _mark_nav_failed(url, "js_probe JS_DEAD shell=" + str(has_app) + " captured_errors=" + eh)
            log_line("NAV PROBE JS_DEAD shell=" + str(has_app) + " url=" + str(url) + " captured_errors=" + eh)

    timer = threading.Timer(2.0, probe)
    timer.daemon = True
    timer.start()


_BRIDGE_TRY_JS = r"""(function(){ var api = (window.pywebview && window.pywebview.api) ? window.pywebview.api : null; var method = null; var pref = ["get_school_name","getSchoolName","getSchoolInfo","openSchool","loadSchool","listClasses"]; if (api) { for (var i=0;i<pref.length;i++){ if (typeof api[pref[i]] === "function"){ method=pref[i]; break; } } if(!method){ for (var k in api){ if (typeof api[k] === "function"){ method=k; break; } } } } if (!window.pywebview){ window.__bridgeAttempt = {ok:false,err:"window.pywebview absent"}; } else if(!api){ window.__bridgeAttempt = {ok:false,err:"pywebview.api absent"}; } else if(!method){ var ks = api ? Object.keys(api) : []; window.__bridgeAttempt = {ok:false,err:"no callable method; keys=" + ks.slice(0,15).join(",")}; } else { window.__bridgeAttempt = {pending:true,method:method}; api[method]().then(function(r){ window.__bridgeAttempt = {ok:true,val:String(r),method:method}; }).catch(function(e){ window.__bridgeAttempt = {ok:false,err:String(e).slice(0,300),method:method}; }); } })()"""


def _bridge_attempt(window, url):
    try:
        window.evaluate_js(_BRIDGE_TRY_JS)
    except Exception as e:
        log_line("BRIDGE FAIL method=getSchoolName error=" + type(e).__name__ + ": " + str(e) + " url=" + str(url))
        _mark_nav_failed(url, "bridge call attempt error (" + type(e).__name__ + ": " + str(e) + ")")
        return
    time.sleep(3.2)
    try:
        got = window.evaluate_js("JSON.stringify(window.__bridgeAttempt || {done:false})")
        att = json.loads(got) if isinstance(got, str) else {"done": False}
    except Exception as e:
        log_line("BRIDGE FAIL readback error=" + type(e).__name__ + ": " + str(e) + " url=" + str(url))
        _mark_nav_failed(url, "bridge readback error (" + type(e).__name__ + ": " + str(e) + ")")
        return
    method = "getSchoolName"
    if att.get("ok") is True:
        log_line("BRIDGE OK method=" + method + " answer=" + str(att.get("val")) + " url=" + str(url))
    else:
        why = att.get("err") if att.get("err") else ("bridge not resolved <3.2s" if att.get("done") is False else str(att))
        _mark_nav_failed(url, "bridge " + str(why))
        log_line("BRIDGE FAIL method=" + method + " error=" + str(why) + " url=" + str(url))


def main() -> None:
    import pathlib
    import webview
    from backend.api import Backend
    from backend.app_state import load_state, save_window_geometry

    ui_path = pathlib.Path(__file__).resolve().parent / "ui" / "index.html"
    if getattr(sys, "frozen", False):
        from backend._paths import resources_base

        ui_path = resources_base() / "ui" / "index.html"

    # Д3.4 /2: every launch leaves a line in start_log.txt with the exact URI,
    # ui file presence, cwd, pywebview/WebView2 versions and the chosen mode.
    log_line(
        f"START cwd={os.getcwd()} argv={' '.join(sys.argv)} ui_path={ui_path} ui_exists={ui_path.is_file()} "
        f"pywebview={_pywebview_version()} platform={sys.platform}"
    )

    # 1) No ui/index.html -> loud exit BEFORE create_window (no browser is ever opened).
    if not ui_path.is_file():
        fail("ui/index.html not found — nothing to show in the app window (the browser is no longer opened automatically)", code=2)

    # Д3.4 /1: top-level file-URI is served CLEAN (no ?reload= query). InPrivate
    # gives a fresh profile every launch, so there is no persistent cache to
    # bust at the top level; subresource freshness stays in index.html's inline
    # loader (?b=Date.now()). A query on a file:// URI is the suspected cause
    # of Vlad's ERR_FILE_NOT_FOUND on WebView2.
    file_uri = ui_path.as_uri()
    log_line(f"UI_URI file_uri={file_uri} query_removed=True")

    http_mode = "--http" in sys.argv or os.environ.get("RASPI_UI_HTTP", "").strip() in ("1", "true", "yes")
    http_server = None

    api = Backend()

    # Д3.4 /2+3: observability grows as the window is built; a сорванная навигация
    # gets a logged "URL + причина" instead of a silent error screen.
    try:
        if http_mode:
            # Plan Б: serve ui over http to eliminate the file:// class of errors.
            project_root = pathlib.Path(__file__).resolve().parent
            if getattr(sys, "frozen", False):
                from backend._paths import resources_base

                project_root = resources_base()
            http_server, nav_url = _start_http_ui_server(project_root / "ui", project_root)
            log_line(f"PLAN_B active url={nav_url}")
        else:
            nav_url = file_uri

        state = load_state()
        if not isinstance(state, dict):
            state = {}

        raw_window = state.get("window")
        saved_window = dict(raw_window) if isinstance(raw_window, dict) else {}

        def is_reasonable_geometry(w: object, h: object, x: object, y: object) -> bool:
            """Check if geometry values are within reasonable bounds."""
            if not all(isinstance(v, (int, float)) and not isinstance(v, bool) for v in (w, h, x, y)):
                return False
            return (
                400 <= w <= 4000
                and 400 <= h <= 4000
                and -2000 <= x <= 4000
                and -2000 <= y <= 4000
            )

        create_window_kwargs = {
            "title": "Порядок",
            "url": nav_url,
            "js_api": api,
        }

        w = saved_window.get("width", 900)
        h = saved_window.get("height", 700)
        x = saved_window.get("x", 0)
        y = saved_window.get("y", 0)

        if saved_window and is_reasonable_geometry(w, h, x, y):
            create_window_kwargs["x"] = int(x)
            create_window_kwargs["y"] = int(y)
            create_window_kwargs["width"] = int(w)
            create_window_kwargs["height"] = int(h)
        else:
            create_window_kwargs["width"] = 900
            create_window_kwargs["height"] = 700

        window = webview.create_window(**create_window_kwargs)
        log_line(f"CREATE_WINDOW url={nav_url} http_mode={http_mode}")

        if hasattr(api, "set_window"):
            api.set_window(window)

        def on_closing() -> None:
            save_window_geometry(state, window)
            if http_server is not None:
                try:
                    http_server.shutdown()
                except Exception as e:
                    log_line(f"PLAN_B http server shutdown error: {type(e).__name__}: {e}")

        window.events.closing += on_closing

        # Д3.4 /2+3: native WebView2 nav hook (URL + reason on failure, best-effort)
        # plus a JS probe that does NOT trust pywebview `loaded` (fires on error pages).
        _attach_nav_hook(window, nav_url)
        window.events.loaded += lambda: _probe_app_shell(window, nav_url)

        webview.start(debug=True)
    except SystemExit:
        raise
    except BaseException as exc:
        fail("unexpected launch error before/during webview.start()", exc)


def _smoke_base_dirs():
    """Каталоги для headless-смоука: res (ui/, scripts/) и exe (куда пишем).

    В frozen-режиме данные (ui/, scripts/) лежат в sys._MEIPASS, а писать
    (временная школа, логи, config/app_state) — только рядом с exe.
    В исходниках оба совпадают с корнем проекта.
    """
    from pathlib import Path

    from backend._paths import resources_base, writable_base

    return resources_base(), writable_base()


def _run_smoke() -> int:
    """Headless самопроверка решателя: БЕЗ окна.

    - собирает временную гиперконфликтную школу (scripts/gen_konflikt.py, сид 1000)
      рядом с exe (writable, не TEMP);
    - открывает её через Backend (webview не импортируется);
    - синхронно гоняет CP-SAT: режим quality, лимит 40 с (в окне 30-60 с);
    - печатает SMOKE OK/FAIL + «placed N of M», exit-код 0/1, строка в start_log.txt.
      stdout/stderr могут отсутствовать (windowed exe) — пишем в файл и не падаем.
    """
    import io
    import traceback as _tb

    from pathlib import Path

    if sys.stdout is None:
        sys.stdout = io.StringIO()
    if sys.stderr is None:
        sys.stderr = io.StringIO()

    res_dir, exe_dir = _smoke_base_dirs()
    log_line(
        f"SMOKE start frozen={getattr(sys, 'frozen', False)} res={res_dir} exe={exe_dir} argv={' '.join(sys.argv)}"
    )
    print("[smoke] headless CP-SAT self-check start")
    try:
        sdir = res_dir / "scripts"
        if not (sdir / "gen_konflikt.py").is_file():
            sdir = exe_dir / "scripts"
        if not (sdir / "gen_konflikt.py").is_file():
            raise FileNotFoundError("scripts/gen_konflikt.py not found (bundle scripts/ into the exe)")
        sys.path.insert(0, str(sdir))
        import gen_konflikt  # noqa: PLC0415

        school = exe_dir / "smoke_temp.school"
        try:
            school.unlink(missing_ok=True)
        except OSError:
            pass
        conn, meta = gen_konflikt.build(str(school), 1000)
        conn.close()
        print(f"[smoke] temp school built: {school} loads={meta.get('n_loads')}")

        from backend.api import Backend  # noqa: PLC0415
        from backend import solver  # noqa: PLC0415

        b = Backend()
        r = b.open_school(str(school))
        if not r.get("ok"):
            raise RuntimeError("open_school failed: " + str(r.get("error")))

        res = solver._run_basket_solve(b, 40, mode="quality", with_rooms=True)
        placed = int(res.get("placed_hours", 0) or 0)
        remaining = int(res.get("remaining_hours", 0) or 0)
        total = placed + remaining
        status = str(res.get("status", "UNKNOWN"))
        ok = bool(res.get("ok")) and placed > 0
        msg = (
            f"SMOKE {'OK' if ok else 'FAIL'}: placed {placed} of {total} (status={status}) "
            f"mode=quality max_time=40 with_rooms=True"
        )
        print("[smoke] " + msg)
        log_line("[smoke] " + msg)
        try:
            school.unlink(missing_ok=True)
        except OSError:
            pass
        for bak in (school.with_suffix(".school.bak"), Path(str(school) + ".bak")):
            try:
                bak.unlink(missing_ok=True)
            except OSError:
                pass
        return 0 if ok else 1
    except BaseException as e:
        tb = _tb.format_exc()
        msg = f"SMOKE FAIL: {type(e).__name__}: {e}"
        print("[smoke] " + msg)
        print(tb, file=sys.stderr, end="")
        try:
            log_line("[smoke] " + msg + "\n" + tb)
        except OSError:
            pass
        return 1


if __name__ == "__main__":
    if "--smoke" in sys.argv:
        sys.exit(_run_smoke())
    main()
