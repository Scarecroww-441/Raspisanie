# Сборка exe (PyInstaller) — отчёт по фазам

## Артефакт
- Путь: `C:\games\raspisanie\dist\Order\Order.exe` (onedir + windowed).
- Размер: ~162 МБ (в окне 100-300 МБ — норма, т.к. ortools 10 + numpy + webview + pythonnet).
- Запуск смоука: `dist\Order\Order.exe --smoke` → `SMOKE OK: placed 125 of 128 (status=OPTIMAL)`, exit 0.
- Проверка смоука: читается из `dist\Order\start_log.txt` (GUI-окно не показывается, голова через exit-код и лог).

## Фазы
- А (9b53b8b «--smoke: headless самопроверка решателя»): `--smoke` в `main.py` — без окна, временная школа (scripts/gen_konflikt.py, сид 1000) рядом с exe, Backend + синхронный CP-SAT quality лимит 40 с, `SMOKE OK/FAIL` + `placed N of M`, exit-код, строка в start_log.txt. Зелёно из исходников.
- Б (85c13f8 «П7.1: spec сборки, пути frozen-режима»): `main.spec` (ui/ + scripts/ datas, hiddenimports webview/bottle/proxy_tools/clr_loader/pythonnet/openpyxl/backend, excludes tkinter/matplotlib/pytest/numpy.tests, windowed, onedir), `backend/_paths.py` (resources_base/_writable_base), правки путей frozen-режима: app_state.json, config.json, cp_sat_debug.log, start_log.txt, ui/ — чтение из sys._MEIPASS, запись только рядом с exe (не TEMP).
- В (b85c0c1 «П8.4: ortools в exe, смоук с решателем»): `--collect-all ortools` в spec (нативные модули/подмодули ortools), пересборка, `--smoke` ИЗ exe зелёный с решателем (OPTIMAL, placed 125 of 128).
- Г (финал, этот коммит): onedir + windowed (без иконки — .ico в проекте нет). onefile НЕ собран: антивирус против onefile (распаковка в TEMP + большой бинарник) — честно остаёмся на onedir. --smoke из exe снова зелёный.

## Грабли
- `collect_all('ortools')` в PyInstaller 6 возвращает КОРТЕЖ `(datas, binaries, hiddenimports)`, не dict — вариант `.get` падал NameError на кортеже.
- Хук-файл `hook-ortools.py` с `datas += ...` не получает глобалы `datas` при загрузке через `hookspath` в 6.22 — перенос коллекции в сам spec надёжнее.
- `webview` (не `pywebview`) — имя пакета для импорта; подмодули `webview.platforms.*` добавлять явно.
- ortools 10 не имеет модуля `ortools.base` из старого плана — не перечислять несуществующие подмодули (только collect-all пакета целиком).
- windowed exe: `sys.stdout` может отсутствовать → смоук пишет результат в start_log.txt (файл) и всё равно возвращает exit-код; print'ы обёрнуты (StringIO), чтобы не падать.
- Запись данных (config/app_state/start_log/cp_sat_debug/временная школа) в frozen-режиме обязана идти в `Path(sys.executable).parent`, иначе PyInstaller кладёт _MEIPASS (read-only) и конфиг/лог молча не пишутся.

## Проверка (после коммитов)
- из исходников: `raspisanie\Scripts\python.exe main.py --smoke` → SMOKE OK, exit 0.
- из exe: `dist\Order\Order.exe --smoke` → exit 0, `dist\Order\start_log.txt` содержит `[smoke] SMOKE OK: placed 125 of 128 ... OPTIMAL`.
- `git log --oneline` — пофазные коммиты А/Б/В/Г; dist/build не коммитятся (untracked).

## Отладка (DevTools)

DevTools (панель разработчика, контекстное меню «Проверить» в WebView2) по умолчанию
ВЫКЛЮЧЕНЫ полностью: ни горячей клавишей (F12), ни через контекстное меню в обычном
запуске (исходники и `dist\Order\Order.exe`) они не открываются.

Включение — только переменной окружения `RASPISANIE_DEBUG=1`, выставляется ДО запуска:

- cmd: `set RASPISANIE_DEBUG=1`, затем `run.bat` / `raspisanie\Scripts\python.exe main.py` / `dist\Order\Order.exe`
- PowerShell: `$env:RASPISANIE_DEBUG='1'; .\run.bat`
- значение строго `1` включает; любое другое или отсутствие — выключено.

Реализация: `main.py::main()` — `debug = os.environ.get("RASPISANIE_DEBUG") == "1"`, прокинуто в
`webview.start(debug=debug)` (единственное место включения DevTools; `webview.create_window`
параметр `debug` не принимает — туда его не передаём). Пока переменная не выставлена — `debug`
всюду `False`, инспектор недоступен.