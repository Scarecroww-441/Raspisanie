"""Ш1v2: сетки расписания внутри файла школы — CRUD + активная сетка.

Сетка = именованный контейнер уроков (lessons.grid_id), строка «По умолчанию» (id=1)
создаётся миграцией без потери уроков. Активная сетка — последняя открытая
(settings.active_grid_id), она же выпадает при входе в «Расписание». Копия сетки —
ПУСТАЯ (только имя); уроки переносят штатным копированием/вставкой сетки.
"""

from typing import Any, Dict, List, Optional

from backend.db import (
    active_grid_id,
    grid_bump_modified,
    grid_clear_lessons,
    grid_copy_empty,
    grid_create,
    grid_delete,
    grid_rename,
    grid_row,
    grid_touch,
    is_default_grid,
    list_grids,
    reuse_school_conn,
)


class GridsMixin:
    def _grids_conn(self):
        return reuse_school_conn(self)

    def get_grids(self) -> List[Dict[str, Any]]:
        """Список сеток (свежая сверху) с флагом is_active. Точка чтения для дерева."""
        if not self.current_school_path:
            return []
        conn, should_close = self._grids_conn()
        try:
            active_id = active_grid_id(conn)
            rows = list_grids(conn)
            return [dict(r, is_active=(r["id"] == active_id)) for r in rows]
        finally:
            if should_close:
                conn.close()

    def get_active_grid(self) -> Dict[str, Any]:
        if not self.current_school_path:
            return {"ok": False, "error": "Школа не открыта"}
        conn, should_close = self._grids_conn()
        try:
            gid = active_grid_id(conn)
            row = grid_row(conn, gid)
            if row is None:
                return {"ok": False, "error": "Активная сетка не найдена"}
            return {"ok": True, "grid": row, "active_grid_id": gid}
        finally:
            if should_close:
                conn.close()

    def set_active_grid(self, grid_id) -> Dict[str, Any]:
        """Открыть сетку (клик в дереве): сделать её последней открытой. Переживает перезапуск."""
        if not self.current_school_path:
            return {"ok": False, "error": "Школа не открыта"}
        try:
            gid = int(grid_id)
        except (TypeError, ValueError):
            return {"ok": False, "error": "id сетки должен быть целым"}
        conn, should_close = self._grids_conn()
        try:
            if grid_row(conn, gid) is None:
                return {"ok": False, "error": "Сетка не найдена"}
            grid_touch(conn, gid)
            conn.commit()
            return {"ok": True, "grid": grid_row(conn, gid), "active_grid_id": gid}
        finally:
            if should_close:
                conn.close()

    def grid_create(self, name: str) -> Dict[str, Any]:
        if not self.current_school_path:
            return {"ok": False, "error": "Школа не открыта"}
        conn, should_close = self._grids_conn()
        try:
            gid = grid_create(conn, (name or "").strip())
            return {"ok": True, "grid": grid_row(conn, gid)}
        finally:
            if should_close:
                conn.close()

    def grid_rename(self, grid_id, name: str) -> Dict[str, Any]:
        if not self.current_school_path:
            return {"ok": False, "error": "Школа не открыта"}
        try:
            gid = int(grid_id)
        except (TypeError, ValueError):
            return {"ok": False, "error": "id сетки должен быть целым"}
        conn, should_close = self._grids_conn()
        try:
            if grid_row(conn, gid) is None:
                return {"ok": False, "error": "Сетка не найдена"}
            new_name = grid_rename(conn, gid, (name or "").strip())
            grid_bump_modified(conn, gid)
            conn.commit()
            return {"ok": True, "grid": grid_row(conn, gid), "name": new_name}
        finally:
            if should_close:
                conn.close()

    def grid_copy(self, source_grid_id, new_name: str = "") -> Dict[str, Any]:
        """Пустая копия сетки (только имя). Уроки НЕ копируются — их переносят копированием/вставкой сетки."""
        if not self.current_school_path:
            return {"ok": False, "error": "Школа не открыта"}
        try:
            sid = int(source_grid_id)
        except (TypeError, ValueError):
            return {"ok": False, "error": "id сетки должен быть целым"}
        conn, should_close = self._grids_conn()
        try:
            if grid_row(conn, sid) is None:
                return {"ok": False, "error": "Исходная сетка не найдена"}
            gid = grid_copy_empty(conn, sid, (new_name or "").strip())
            return {"ok": True, "grid": grid_row(conn, gid)}
        finally:
            if should_close:
                conn.close()

    def grid_delete(self, grid_id) -> Dict[str, Any]:
        """Удалить сетку вместе с её уроками. «По умолчанию» удалить нельзя. Справочники/нагрузки/пары не трогаем."""
        if not self.current_school_path:
            return {"ok": False, "error": "Школа не открыта"}
        try:
            gid = int(grid_id)
        except (TypeError, ValueError):
            return {"ok": False, "error": "id сетки должен быть целым"}
        conn, should_close = self._grids_conn()
        try:
            res = grid_delete(conn, gid)
            if res.get("ok"):
                # уроки сетки (Н4-1) + её оперативные правила (Н4-4) удаляются вместе с сеткой
                _gid = gid
                try:
                    conn.execute("DELETE FROM lessons WHERE grid_id = ?", (_gid,))
                except sqlite3.OperationalError:
                    pass
                # динамически: любой operational_* -таблица с колонкой grid_id (имена без хардкода)
                try:
                    tables = [r[0] for r in conn.execute(
                        "SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'operational_%'"
                    ).fetchall()]
                    cols = {t: [c[1] for c in conn.execute(f"PRAGMA table_info({t})").fetchall()] for t in tables}
                    for t, cnames in cols.items():
                        if "grid_id" in cnames:
                            try:
                                conn.execute(f"DELETE FROM {t} WHERE grid_id = ?", (_gid,))
                            except sqlite3.OperationalError:
                                pass
                except sqlite3.OperationalError:
                    pass
                conn.commit()
            return res
        finally:
            if should_close:
                conn.close()

    def grid_clear(self, grid_id) -> Dict[str, Any]:
        """Очистить уроки сетки (можно и «По умолчанию»)."""
        if not self.current_school_path:
            return {"ok": False, "error": "Школа не открыта"}
        try:
            gid = int(grid_id)
        except (TypeError, ValueError):
            return {"ok": False, "error": "id сетки должен быть целым"}
        conn, should_close = self._grids_conn()
        try:
            if grid_row(conn, gid) is None:
                return {"ok": False, "error": "Сетка не найдена"}
            n = grid_clear_lessons(conn, gid)
            grid_bump_modified(conn, gid)
            conn.commit()
            return {"ok": True, "cleared": n, "grid_id": gid}
        finally:
            if should_close:
                conn.close()