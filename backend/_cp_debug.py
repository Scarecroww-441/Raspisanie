from __future__ import annotations

import datetime as _dt
import os
import sys
import traceback as _tb
from typing import Any, List, Optional


_DEBUG_LOG_NAME = "cp_sat_debug.log"


def _log_path() -> str:
    """Путь к журналу: <writable_base>/logs/cp_sat_debug.log (рядом с exe в frozen).

    logs_dir() создаёт каталог при первом обращении; fallback — рядом с
    проектом/exe (старая схема), если logs_dir() вдруг недоступен.
    """
    try:
        from backend._paths import logs_dir

        return str(logs_dir() / _DEBUG_LOG_NAME)
    except Exception:
        import sys
        from pathlib import Path

        base = Path(sys.executable).resolve().parent if getattr(sys, "frozen", False) else Path(os.getcwd())
        return str(base / _DEBUG_LOG_NAME)


def cp_debug_log(message: str) -> None:
    """Дописать одну строку с меткой времени в cp_sat_debug.log."""
    try:
        line = f"[{_dt.datetime.now().isoformat(sep=' ', timespec='seconds')}] {message}"
        with open(_log_path(), "a", encoding="utf-8") as f:
            f.write(line + "\n")
    except Exception:
        pass


def _safe_repr(value: Any) -> str:
    try:
        return repr(value)
    except Exception:
        return "<unrepr-able>"


def cp_debug_env_lines() -> List[str]:
    """Блок диагностики: время, cwd, executable, sys.path, версии, ortools.

    Импорт ortools здесь выполняется отдельно от основного кода (внутри
    try/except), поэтому падение импорта фиксируется строкой в журнале,
    а не исключением на уровне модуля.
    """
    lines: List[str] = []
    lines.append("--- CP-SAT: диагностика запуска солвера ---")
    try:
        lines.append(f"время запуска: {_dt.datetime.now().isoformat(sep=' ', timespec='seconds')}")
    except Exception as e:
        lines.append(f"время запуска: ошибка {e!r}")
    try:
        lines.append(f"os.getcwd(): {os.getcwd()!r}")
    except Exception as e:
        lines.append(f"os.getcwd(): ошибка {e!r}")
    try:
        lines.append(f"sys.executable: {sys.executable!r}")
    except Exception as e:
        lines.append(f"sys.executable: ошибка {e!r}")
    try:
        lines.append(f"sys.path[:5]: {_safe_repr(sys.path[:5])}")
    except Exception as e:
        lines.append(f"sys.path[:5]: ошибка {e!r}")
    try:
        lines.append(f"python: {sys.version}")
    except Exception as e:
        lines.append(f"python: ошибка {e!r}")
    try:
        import importlib

        ort = importlib.import_module("ortools")
        ort_file: Optional[str] = getattr(ort, "__file__", None)
        ort_version: Any = getattr(ort, "__version__", "unknown")
        lines.append(f"ortools.__file__: {ort_file!r}")
        lines.append(f"ortools version: {_safe_repr(ort_version)}")
        # отдельная проверка именно того модуля, который нужен солверу
        try:
            importlib.import_module("ortools.sat.python.cp_model")
            lines.append("ortools.sat.python.cp_model: import OK")
        except Exception as e:
            lines.append(f"ortools.sat.python.cp_model: import ERROR {e!r}")
    except Exception as e:
        lines.append(f"ortools import ERROR: {e!r}")
        lines.append("ortools.__file__: <import failed>")
        lines.append("ortools version: <import failed>")
    return lines


def cp_debug_write_env() -> None:
    """Записать блок диагностики в журнал (одним вызовом, построчно)."""
    for line in cp_debug_env_lines():
        cp_debug_log(line)


def cp_debug_traceback(exc: Optional[BaseException] = None) -> str:
    """Полный трейсбэк последнего исключения (или переданного)."""
    try:
        if exc is None:
            return _tb.format_exc()
        return "".join(_tb.format_exception(type(exc), exc, exc.__traceback__))
    except Exception as e:
        return f"<не удалось сформировать трейсбэк: {e!r}>"