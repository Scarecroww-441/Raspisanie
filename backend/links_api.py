import sqlite3
from typing import Dict, List

from backend.db import init_db, open_school_conn


class LinksApiMixin:

    def _open_links_conn(self) -> sqlite3.Connection:
        school_path = getattr(self, "current_school_path", None)
        if not school_path:
            raise RuntimeError("Файл школы не открыт")
        conn, _ = open_school_conn(str(school_path), init=False)
        init_db(conn)
        return conn

    def _get_link_options_data(self, cur: sqlite3.Cursor) -> Dict[str, List[Dict]]:
        teachers = [
            {"id": int(r[0]), "name": str(r[1])}
            for r in cur.execute(
                "SELECT id, name FROM teachers ORDER BY name COLLATE NOCASE ASC, id ASC"
            ).fetchall()
        ]
        subjects = [
            {"id": int(r[0]), "name": str(r[1]), "short_name": str(r[2] or "")}
            for r in cur.execute(
                "SELECT id, name, short_name FROM subjects ORDER BY name COLLATE NOCASE ASC, id ASC"
            ).fetchall()
        ]
        rooms = [
            {"id": int(r[0]), "name": str(r[1])}
            for r in cur.execute(
                "SELECT id, name FROM rooms ORDER BY name COLLATE NOCASE ASC, id ASC"
            ).fetchall()
        ]
        return {
            "teachers": teachers,
            "subjects": subjects,
            "rooms": rooms,
        }

    def get_link_constructor_options(self) -> Dict[str, List[Dict]]:
        """Return sorted options for link constructor dialogs."""
        conn = self._open_links_conn()
        try:
            cur = conn.cursor()
            return self._get_link_options_data(cur)
        finally:
            conn.close()

    def add_teacher_subject(self, teacher_id: int, subject_id: int) -> Dict:
        """Link a teacher and a subject in teacher_subjects."""
        tid = int(teacher_id)
        sid = int(subject_id)

        conn = self._open_links_conn()
        try:
            cur = conn.cursor()
            t_row = cur.execute("SELECT id, name FROM teachers WHERE id = ?", (tid,)).fetchone()
            s_row = cur.execute("SELECT id, name FROM subjects WHERE id = ?", (sid,)).fetchone()
            if not t_row or not s_row:
                return {"ok": False, "error": "Выбранная запись не найдена в справочнике"}

            exists = cur.execute(
                "SELECT 1 FROM teacher_subjects WHERE teacher_id = ? AND subject_id = ?",
                (tid, sid),
            ).fetchone()
            if exists:
                return {"ok": False, "duplicate": True, "message": "Такая связь уже есть"}

            cur.execute(
                "INSERT INTO teacher_subjects (teacher_id, subject_id) VALUES (?, ?)",
                (tid, sid),
            )
            conn.commit()
            return {
                "ok": True,
                "teacher_id": tid,
                "subject_id": sid,
                "teacher_name": str(t_row[1]),
                "subject_name": str(s_row[1]),
            }
        finally:
            conn.close()

    def remove_teacher_subject(self, teacher_id: int, subject_id: int) -> Dict:
        """Unlink a teacher and a subject in teacher_subjects."""
        tid = int(teacher_id)
        sid = int(subject_id)

        conn = self._open_links_conn()
        try:
            cur = conn.cursor()
            cur.execute(
                "DELETE FROM teacher_subjects WHERE teacher_id = ? AND subject_id = ?",
                (tid, sid),
            )
            conn.commit()
            return {"ok": True, "message": "Связь убрана"}
        finally:
            conn.close()

    def add_teacher_room(self, teacher_id: int, room_id: int) -> Dict:
        """Link a teacher and a room in teacher_rooms."""
        tid = int(teacher_id)
        rid = int(room_id)

        conn = self._open_links_conn()
        try:
            cur = conn.cursor()
            t_row = cur.execute("SELECT id, name FROM teachers WHERE id = ?", (tid,)).fetchone()
            r_row = cur.execute("SELECT id, name FROM rooms WHERE id = ?", (rid,)).fetchone()
            if not t_row or not r_row:
                return {"ok": False, "error": "Выбранная запись не найдена в справочнике"}

            exists = cur.execute(
                "SELECT 1 FROM teacher_rooms WHERE teacher_id = ? AND room_id = ?",
                (tid, rid),
            ).fetchone()
            if exists:
                return {"ok": False, "duplicate": True, "message": "Такая связь уже есть"}

            cur.execute(
                "INSERT INTO teacher_rooms (teacher_id, room_id) VALUES (?, ?)",
                (tid, rid),
            )
            conn.commit()
            return {
                "ok": True,
                "teacher_id": tid,
                "room_id": rid,
                "teacher_name": str(t_row[1]),
                "room_name": str(r_row[1]),
            }
        finally:
            conn.close()

    def remove_teacher_room(self, teacher_id: int, room_id: int) -> Dict:
        """Unlink a teacher and a room in teacher_rooms."""
        tid = int(teacher_id)
        rid = int(room_id)

        conn = self._open_links_conn()
        try:
            cur = conn.cursor()
            cur.execute(
                "DELETE FROM teacher_rooms WHERE teacher_id = ? AND room_id = ?",
                (tid, rid),
            )
            conn.commit()
            return {"ok": True, "message": "Связь убрана"}
        finally:
            conn.close()