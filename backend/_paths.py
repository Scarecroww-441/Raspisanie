from __future__ import annotations

import sys
from pathlib import Path

_MAX_LEN_HINT = 0  # noqa: F841 (плэйсхолдер не используется)


def resources_base() -> Path:
    """Каталог с READ-ONLY данными приложения (ui/, scripts/ и т.п.).

    В frozen-режиме это sys._MEIPASS (куда PyInstaller кладёт datas);
    в исходниках — корень проекта (рядом с main.py).
    """
    if getattr(sys, "frozen", False):
        return Path(sys._MEIPASS).resolve()
    return Path(__file__).resolve().parents[1]


def writable_base() -> Path:
    """Каталог, куда приложение ПИШЕТ данные (config.json, app_state.json,
    временные школы для смоука). Штатные логи (start_log.txt, cp_sat_debug.log)
    пишутся в logs_dir() — НЕ в корень проекта/exe.

    В frozen-режиме — ТОЛЬКО рядом с exe (Path(sys.executable).parent),
    никогда не в TEMP и не в sys._MEIPASS (read-only). В исходниках — корень проекта.
    """
    if getattr(sys, "frozen", False):
        return Path(sys.executable).resolve().parent
    return Path(__file__).resolve().parents[1]


def _ensure_dir(d: Path) -> Path:
    """Создать каталог (best-effort) и вернуть его; при ошибке вернуть как есть."""
    try:
        d.mkdir(parents=True, exist_ok=True)
    except OSError:
        pass
    return d


def logs_dir() -> Path:
    """Каталог штатных диагностических логов (start_log.txt, cp_sat_debug.log)
    внутри writable_base. Создаётся при первом обращении (best-effort), чтобы
    логи не валились в корень проекта/exe."""
    return _ensure_dir(writable_base() / "logs")


def service_data_dir() -> Path:
    """Скрытая служебная папка рядом с приложением (writable_base/.raspisanie).

    Сюда уезжают служебные файлы записи (резервные копии школ, временные файлы
    атомарной записи), чтобы рядом с файлом школы не оставалось .bak/.temp/.tmp.
    """
    return _ensure_dir(writable_base() / ".raspisanie")


def service_backup_dir() -> Path:
    """Служебная папка для резервных копий школ (переживают перезапуск, не рядом со школой)."""
    return _ensure_dir(service_data_dir() / "backups")


def service_tmp_dir() -> Path:
    """Служебная папка для временных файлов атомарной записи."""
    return _ensure_dir(service_data_dir() / "tmp")