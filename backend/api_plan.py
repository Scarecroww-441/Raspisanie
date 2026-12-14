import sqlite3

from backend.db import reuse_school_conn


class PlanMixin:
    def _plan_conn(self):
        return reuse_school_conn(self)

        for method_name in ("_connect", "_get_conn", "get_connection", "_open_db", "connect"):
            fn = getattr(self, method_name, None)
            if callable(fn):
                res = fn()
                if isinstance(res, tuple) and len(res) == 2:
                    return res[0], bool(res[1])
                if res is not None and hasattr(res, "execute"):
                    return res, True

        for attr in (
            "db_path", "_db_path", "current_db_path", "_current_db_path",
            "school_path", "_school_path", "current_school_path", "_current_school_path",
            "file_path", "_file_path"
        ):
            p = getattr(self, attr, None)
            if p and isinstance(p, (str, bytes)):
                conn = sqlite3.connect(p)
                conn.row_factory = sqlite3.Row
                return conn, True

        raise RuntimeError(
            "Не найдено подключение к БД в Backend. Атрибуты: "
            + ", ".join(sorted(vars(self).keys()))
        )

    def _table_columns(self, conn, table_name):
        rows = conn.execute(f"PRAGMA table_info({table_name})").fetchall()
        result = {}
        for r in rows:
            name = r["name"] if isinstance(r, sqlite3.Row) else r[1]
            col_type = (r["type"] if isinstance(r, sqlite3.Row) else r[2]) or ""
            result[name] = col_type.upper()
        return result

    def _ensure_plan_schema(self, conn):
        cols = self._table_columns(conn, "plan")
        if not cols:
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS plan (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    grade INTEGER NOT NULL,
                    subject_id INTEGER NOT NULL,
                    hours_per_week INTEGER NOT NULL DEFAULT 0,
                    has_groups INTEGER NOT NULL DEFAULT 0,
                    UNIQUE(grade, subject_id)
                )
                """
            )
            cols = self._table_columns(conn, "plan")

        id_expr = "p.id" if "id" in cols else "p.rowid"
        grade_col = "grade" if "grade" in cols else ("parallel" if "parallel" in cols else "grade")
        hours_col = "hours_per_week" if "hours_per_week" in cols else ("hours" if "hours" in cols else "hours_per_week")
        has_groups_col = "has_groups" if "has_groups" in cols else None
        groups_is_text = bool(has_groups_col and "TEXT" in cols.get(has_groups_col, ""))

        return {
            "cols": cols,
            "id_expr": id_expr,
            "id_where": "id" if "id" in cols else "rowid",
            "grade_col": grade_col,
            "hours_col": hours_col,
            "has_groups_col": has_groups_col,
            "groups_is_text": groups_is_text,
        }

    @staticmethod
    def _normalize_has_groups(val):
        if val in (1, True, "1", "true", "True", "yes", "YES", "да", "Да"):
            return 1
        return 0

    def _encode_has_groups(self, val, schema):
        flag = self._normalize_has_groups(val)
        if schema["groups_is_text"]:
            return "yes" if flag else "no"
        return flag

    def get_plan_grades(self):
        conn, should_close = self._plan_conn()
        try:
            cols = self._table_columns(conn, "classes")
            grade_col = None
            for candidate in ("grade", "grade_num", "parallel", "class_grade"):
                if candidate in cols:
                    grade_col = candidate
                    break

            if not grade_col:
                return []

            rows = conn.execute(
                f"""
                SELECT DISTINCT {grade_col}
                FROM classes
                WHERE {grade_col} IS NOT NULL
                ORDER BY CAST({grade_col} AS INTEGER) ASC, {grade_col} ASC
                """
            ).fetchall()
            grades = []
            for r in rows:
                val = r[0] if not isinstance(r, sqlite3.Row) else r[grade_col]
                try:
                    g = int(val)
                    if g >= 1:
                        grades.append(g)
                except (TypeError, ValueError):
                    pass
            return grades
        finally:
            if should_close:
                conn.close()

    def get_plan(self, grade):
        grade_int = int(grade)
        conn, should_close = self._plan_conn()
        try:
            schema = self._ensure_plan_schema(conn)
            subj_cols = self._table_columns(conn, "subjects")
            short_expr = "COALESCE(s.short_name, '')" if "short_name" in subj_cols else "''"
            color_expr = "COALESCE(s.color, '')" if "color" in subj_cols else "''"
            groups_expr = f"p.{schema['has_groups_col']}" if schema["has_groups_col"] else "0"

            rows = conn.execute(
                f"""
                SELECT
                    {schema['id_expr']} AS id,
                    p.{schema['grade_col']} AS grade,
                    p.subject_id AS subject_id,
                    p.{schema['hours_col']} AS hours_per_week,
                    {groups_expr} AS raw_has_groups,
                    s.name AS subject_name,
                    {short_expr} AS short_name,
                    {color_expr} AS color
                FROM plan p
                JOIN subjects s ON s.id = p.subject_id
                WHERE p.{schema['grade_col']} = ?
                ORDER BY s.name COLLATE NOCASE ASC, {schema['id_expr']} ASC
                """,
                (grade_int,),
            ).fetchall()

            result = []
            for r in rows:
                if isinstance(r, sqlite3.Row):
                    item = dict(r)
                else:
                    item = {
                        "id": r[0],
                        "grade": r[1],
                        "subject_id": r[2],
                        "hours_per_week": r[3],
                        "raw_has_groups": r[4],
                        "subject_name": r[5],
                        "short_name": r[6],
                        "color": r[7],
                    }
                item["has_groups"] = self._normalize_has_groups(item.pop("raw_has_groups", 0))
                result.append(item)
            return result
        finally:
            if should_close:
                conn.close()

    def add_plan_row(self, grade, subject_id, hours_per_week=2, has_groups=0):
        grade_int = int(grade)
        subj_int = int(subject_id)
        hours_int = int(hours_per_week)
        if hours_int < 0 or hours_int > 99:
            return {"ok": False, "error": "Часов в неделю должно быть от 0 до 99"}

        conn, should_close = self._plan_conn()
        try:
            schema = self._ensure_plan_schema(conn)
            exists = conn.execute(
                f"SELECT {schema['id_where']} FROM plan WHERE {schema['grade_col']} = ? AND subject_id = ?",
                (grade_int, subj_int),
            ).fetchone()
            if exists:
                return {
                    "ok": False,
                    "duplicate": True,
                    "error": "Этот предмет уже добавлен в план этой параллели",
                }

            if schema["has_groups_col"]:
                grp_val = self._encode_has_groups(has_groups, schema)
                cur = conn.execute(
                    f"""
                    INSERT INTO plan ({schema['grade_col']}, subject_id, {schema['hours_col']}, {schema['has_groups_col']})
                    VALUES (?, ?, ?, ?)
                    """,
                    (grade_int, subj_int, hours_int, grp_val),
                )
            else:
                cur = conn.execute(
                    f"""
                    INSERT INTO plan ({schema['grade_col']}, subject_id, {schema['hours_col']})
                    VALUES (?, ?, ?)
                    """,
                    (grade_int, subj_int, hours_int),
                )
            conn.commit()
            return {"ok": True, "id": cur.lastrowid}
        finally:
            if should_close:
                conn.close()

    def update_plan_row(self, plan_id, hours_per_week, has_groups=0):
        row_id = int(plan_id)
        hours_int = int(hours_per_week)
        if hours_int < 0 or hours_int > 99:
            return {"ok": False, "error": "Часов в неделю должно быть от 0 до 99"}

        conn, should_close = self._plan_conn()
        try:
            schema = self._ensure_plan_schema(conn)
            if schema["has_groups_col"]:
                grp_val = self._encode_has_groups(has_groups, schema)
                conn.execute(
                    f"""
                    UPDATE plan
                    SET {schema['hours_col']} = ?, {schema['has_groups_col']} = ?
                    WHERE {schema['id_where']} = ?
                    """,
                    (hours_int, grp_val, row_id),
                )
            else:
                conn.execute(
                    f"""
                    UPDATE plan
                    SET {schema['hours_col']} = ?
                    WHERE {schema['id_where']} = ?
                    """,
                    (hours_int, row_id),
                )
            conn.commit()
            return {"ok": True}
        finally:
            if should_close:
                conn.close()

    def delete_plan_row(self, plan_id):
        row_id = int(plan_id)
        conn, should_close = self._plan_conn()
        try:
            schema = self._ensure_plan_schema(conn)
            conn.execute(
                f"DELETE FROM plan WHERE {schema['id_where']} = ?",
                (row_id,),
            )
            conn.commit()
            return {"ok": True}
        finally:
            if should_close:
                conn.close()

    def _loads_schema(self, conn):
        cols = self._table_columns(conn, "loads")
        if not cols:
            return None
        id_col = "id" if "id" in cols else "rowid"
        class_col = "class_id" if "class_id" in cols else None
        subj_col = "subject_id" if "subject_id" in cols else None
        hours_col = "hours" if "hours" in cols else ("hours_per_week" if "hours_per_week" in cols else None)
        source_col = "source" if "source" in cols else None
        parent_col = "parent_load_id" if "parent_load_id" in cols else None
        groups_col = "has_groups" if "has_groups" in cols else None
        if not (class_col and subj_col and hours_col):
            return None
        return {
            "cols": cols,
            "id_col": id_col,
            "class_col": class_col,
            "subj_col": subj_col,
            "hours_col": hours_col,
            "source_col": source_col,
            "parent_col": parent_col,
            "groups_col": groups_col,
        }

    def _get_grade_classes_and_plan(self, conn, grade_int):
        plan_rows = self.get_plan(grade_int)
        cls_cols = self._table_columns(conn, "classes")
        grade_col = next((c for c in ("grade", "grade_num", "parallel", "class_grade") if c in cls_cols), None)
        letter_col = next((c for c in ("letter", "name", "title") if c in cls_cols), None)
        if not grade_col:
            return [], plan_rows

        label_expr = f"COALESCE({letter_col}, '')" if letter_col else "''"
        c_rows = conn.execute(
            f"""
            SELECT id, {grade_col} AS g, {label_expr} AS lbl
            FROM classes
            WHERE {grade_col} = ?
            ORDER BY {label_expr} COLLATE NOCASE ASC, id ASC
            """,
            (grade_int,),
        ).fetchall()
        classes = []
        for r in c_rows:
            cid = r["id"] if isinstance(r, sqlite3.Row) else r[0]
            g_val = r["g"] if isinstance(r, sqlite3.Row) else r[1]
            lbl_val = r["lbl"] if isinstance(r, sqlite3.Row) else r[2]
            classes.append({
                "id": int(cid),
                "label": f"{g_val}{lbl_val or ''}",
            })
        return classes, plan_rows

    def preview_apply_plan_to_grade(self, grade):
        grade_int = int(grade)
        conn, should_close = self._plan_conn()
        try:
            l_schema = self._loads_schema(conn)
            if not l_schema:
                return {"ok": False, "error": "Таблица loads не найдена или не готова"}

            classes, plan_rows = self._get_grade_classes_and_plan(conn, grade_int)
            if not classes:
                return {"ok": False, "error": f"В {grade_int} параллели нет классов"}

            plan_by_subj = {int(p["subject_id"]): p for p in plan_rows}
            class_ids = [c["id"] for c in classes]
            placeholders = ",".join("?" for _ in class_ids)

            src_select = f", COALESCE({l_schema['source_col']}, 'plan') AS src" if l_schema["source_col"] else ", 'plan' AS src"
            parent_select = f", {l_schema['parent_col']} AS parent_id" if l_schema["parent_col"] else ", NULL AS parent_id"

            q_rows = conn.execute(
                f"""
                SELECT
                    l.{l_schema['id_col']} AS lid,
                    l.{l_schema['class_col']} AS cid,
                    l.{l_schema['subj_col']} AS sid,
                    l.{l_schema['hours_col']} AS hrs,
                    s.name AS subject_name,
                    COALESCE(s.short_name, '') AS short_name
                    {src_select}
                    {parent_select}
                FROM loads l
                JOIN subjects s ON s.id = l.{l_schema['subj_col']}
                WHERE l.{l_schema['class_col']} IN ({placeholders})
                """,
                class_ids,
            ).fetchall()

            class_map = {c["id"]: c["label"] for c in classes}
            existing_by_pair = {}
            for r in q_rows:
                row = dict(r) if isinstance(r, sqlite3.Row) else {
                    "lid": r[0], "cid": r[1], "sid": r[2], "hrs": r[3],
                    "subject_name": r[4], "short_name": r[5], "src": r[6], "parent_id": r[7]
                }
                if row.get("parent_id") is not None:
                    continue
                key = (int(row["cid"]), int(row["sid"]))
                existing_by_pair[key] = row

            to_create = []
            to_update = []
            unchanged = []
            manual_conflicts = []
            manual_other = []
            to_delete = []

            for c in classes:
                cid = c["id"]
                clabel = c["label"]
                for p in plan_rows:
                    sid = int(p["subject_id"])
                    p_hours = int(p["hours_per_week"] or 0)
                    p_groups = int(p["has_groups"] or 0)
                    key = (cid, sid)
                    ex = existing_by_pair.get(key)

                    if not ex:
                        to_create.append({
                            "class_id": cid,
                            "class_label": clabel,
                            "subject_id": sid,
                            "subject_name": p["subject_name"],
                            "hours": p_hours,
                            "has_groups": p_groups,
                        })
                        continue

                    ex_hours = int(ex["hrs"] or 0)
                    src = str(ex.get("src") or "plan").lower()

                    if src == "manual":
                        if ex_hours != p_hours:
                            manual_conflicts.append({
                                "load_id": int(ex["lid"]),
                                "class_id": cid,
                                "class_label": clabel,
                                "subject_id": sid,
                                "subject_name": p["subject_name"],
                                "manual_hours": ex_hours,
                                "plan_hours": p_hours,
                                "has_groups": p_groups,
                            })
                        else:
                            manual_other.append({
                                "load_id": int(ex["lid"]),
                                "class_id": cid,
                                "class_label": clabel,
                                "subject_id": sid,
                                "subject_name": p["subject_name"],
                                "hours": ex_hours,
                            })
                    else:
                        if ex_hours != p_hours:
                            to_update.append({
                                "load_id": int(ex["lid"]),
                                "class_id": cid,
                                "class_label": clabel,
                                "subject_id": sid,
                                "subject_name": p["subject_name"],
                                "old_hours": ex_hours,
                                "new_hours": p_hours,
                                "has_groups": p_groups,
                            })
                        else:
                            unchanged.append({
                                "load_id": int(ex["lid"]),
                                "class_id": cid,
                                "class_label": clabel,
                                "subject_id": sid,
                                "subject_name": p["subject_name"],
                                "hours": ex_hours,
                            })

            for (cid, sid), ex in existing_by_pair.items():
                if sid not in plan_by_subj:
                    to_delete.append({
                        "load_id": int(ex["lid"]),
                        "class_id": cid,
                        "class_label": class_map.get(cid, str(cid)),
                        "subject_id": sid,
                        "subject_name": ex["subject_name"],
                        "hours": int(ex["hrs"] or 0),
                        "source": str(ex.get("src") or "plan"),
                    })

            return {
                "ok": True,
                "grade": grade_int,
                "classes_count": len(classes),
                "to_create": to_create,
                "to_update": to_update,
                "unchanged": unchanged,
                "manual_conflicts": manual_conflicts,
                "manual_other": manual_other,
                "to_delete": to_delete,
            }
        finally:
            if should_close:
                conn.close()

    def apply_plan_to_grade(self, grade, options=None):
        grade_int = int(grade)
        opts = options or {}
        conflict_choices = opts.get("conflict_choices") or {}
        delete_load_ids = {int(x) for x in (opts.get("delete_load_ids") or [])}
        selected_class_ids = (
            {int(x) for x in opts["class_ids"]}
            if opts.get("class_ids") is not None
            else None
        )
        raw_subj_teachers = opts.get("subject_teachers") or {}
        homeroom_teacher_id = opts.get("homeroom_teacher_id")
        if homeroom_teacher_id in (None, "", "null", "undefined"):
            homeroom_teacher_id = None
        else:
            try:
                homeroom_teacher_id = int(homeroom_teacher_id)
            except (TypeError, ValueError):
                homeroom_teacher_id = None

        def _norm_teacher_val(v):
            if v in (None, "", "null"):
                return None
            try:
                return int(v)
            except (TypeError, ValueError):
                return None

        subject_teachers = {}
        for k, v in raw_subj_teachers.items():
            sid = int(k)
            if isinstance(v, (list, tuple)):
                arr = [_norm_teacher_val(x) for x in v][:2]
                while len(arr) < 2:
                    arr.append(None)
                subject_teachers[sid] = arr
            else:
                subject_teachers[sid] = [_norm_teacher_val(v), None]

        conn, should_close = self._plan_conn()
        try:
            if hasattr(self, "_ensure_loads_schema"):
                self._ensure_loads_schema(conn)
            l_schema = self._loads_schema(conn)
            if not l_schema:
                return {"ok": False, "error": "Таблица loads не найдена или не готова"}

            prev = self.preview_apply_plan_to_grade(grade_int)
            if not prev.get("ok"):
                return prev

            created_count = 0
            updated_count = 0
            deleted_count = 0
            unassigned_count = 0

            def _ins_load_row(cid, sid, hrs, tid, source="plan", parent_id=None,
                              subgroup_label=None, comp_key=None, half_no=None, is_extra=0):
                icols = [l_schema["class_col"], l_schema["subj_col"], l_schema["hours_col"]]
                ivals = [cid, sid, hrs]
                if l_schema["cols"].get("teacher_id") is not None:
                    icols.append("teacher_id")
                    ivals.append(tid)
                if l_schema["source_col"]:
                    icols.append(l_schema["source_col"])
                    ivals.append(source)
                if l_schema.get("parent_col") and parent_id is not None:
                    icols.append(l_schema["parent_col"])
                    ivals.append(int(parent_id))
                if "subgroup_label" in l_schema["cols"] and subgroup_label is not None:
                    icols.append("subgroup_label")
                    ivals.append(subgroup_label)
                if "comp_key" in l_schema["cols"] and comp_key is not None:
                    icols.append("comp_key")
                    ivals.append(comp_key)
                if "half_no" in l_schema["cols"] and half_no is not None:
                    icols.append("half_no")
                    ivals.append(int(half_no))
                if "is_extra" in l_schema["cols"]:
                    icols.append("is_extra")
                    ivals.append(int(is_extra))
                cur = conn.execute(f"INSERT INTO loads ({','.join(icols)}) VALUES ({','.join('?' for _ in ivals)})", ivals)
                return cur.lastrowid

            def _teacher_pair(sid):
                tids = subject_teachers.get(sid)
                if not isinstance(tids, (list, tuple)):
                    tids = [tids, None]
                tid1 = tids[0] if len(tids) > 0 else None
                tid2 = tids[1] if len(tids) > 1 else tid1
                return tid1, tid2

            can_divide = (
                l_schema.get("parent_col")
                and "subgroup_label" in l_schema["cols"]
                and "comp_key" in l_schema["cols"]
                and "half_no" in l_schema["cols"]
            )

            for item in prev["to_create"]:
                if selected_class_ids is not None and int(item["class_id"]) not in selected_class_ids:
                    continue
                sid = int(item["subject_id"])
                cid = item["class_id"]
                hrs = item["hours"]
                tid1, tid2 = _teacher_pair(sid)
                is_div = int(item.get("has_groups") or 0) == 1

                if not (is_div and can_divide):
                    _ins_load_row(cid, sid, hrs, tid1, source="plan")
                    created_count += 1
                    if tid1 is None:
                        unassigned_count += 1
                    continue

                # Делящийся предмет: родитель (полные общие часы) + две половинки,
                # у каждой свой педагог (как при split_load).
                comp_label = "Общий"
                parent_id = _ins_load_row(cid, sid, hrs, None, source="plan", comp_key=comp_label)
                created_count += 1
                if tid1 is None and tid2 is None:
                    unassigned_count += 1
                _ins_load_row(cid, sid, 0, tid1, source="plan", parent_id=parent_id,
                              subgroup_label=f"{comp_label}, 1-я половина", comp_key=comp_label, half_no=1)
                _ins_load_row(cid, sid, 0, tid2, source="plan", parent_id=parent_id,
                              subgroup_label=f"{comp_label}, 2-я половина", comp_key=comp_label, half_no=2)

            for item in prev["to_update"]:
                if selected_class_ids is not None and int(item["class_id"]) not in selected_class_ids:
                    continue
                sid = int(item["subject_id"])
                set_parts = [f"{l_schema['hours_col']} = ?"]
                vals = [item["new_hours"]]
                if l_schema["groups_col"]:
                    set_parts.append(f"{l_schema['groups_col']} = ?")
                    vals.append(item["has_groups"])
                st = subject_teachers.get(sid)
                st_tid = st[0] if isinstance(st, (list, tuple)) and len(st) > 0 else (st if not isinstance(st, (list, tuple)) else None)
                if st_tid is not None and l_schema["cols"].get("teacher_id") is not None:
                    set_parts.append("teacher_id = ?")
                    vals.append(st_tid)
                vals.append(item["load_id"])
                conn.execute(
                    f"UPDATE loads SET {', '.join(set_parts)} WHERE {l_schema['id_col']} = ?",
                    vals,
                )
                updated_count += 1

            for item in prev["manual_conflicts"]:
                if selected_class_ids is not None and int(item["class_id"]) not in selected_class_ids:
                    continue
                lid = item["load_id"]
                choice = conflict_choices.get(str(lid), "manual")
                if choice == "plan":
                    set_parts = [f"{l_schema['hours_col']} = ?"]
                    vals = [item["plan_hours"]]
                    if l_schema["groups_col"]:
                        set_parts.append(f"{l_schema['groups_col']} = ?")
                        vals.append(item["has_groups"])
                    vals.append(lid)
                    conn.execute(
                        f"UPDATE loads SET {', '.join(set_parts)} WHERE {l_schema['id_col']} = ?",
                        vals,
                    )
                    updated_count += 1

            if delete_load_ids:
                valid_del = [
                    d["load_id"] for d in prev["to_delete"]
                    if d["load_id"] in delete_load_ids
                    and (selected_class_ids is None or int(d["class_id"]) in selected_class_ids)
                ]
                if valid_del:
                    ph = ",".join("?" for _ in valid_del)
                    cur = conn.execute(
                        f"DELETE FROM loads WHERE {l_schema['id_col']} IN ({ph})",
                        valid_del,
                    )
                    deleted_count = cur.rowcount if cur.rowcount is not None else len(valid_del)

            conn.commit()
            # КЧ3: «применить план к параллели» может назначить классного руководителя выбранным классам.
            if homeroom_teacher_id is not None:
                try:
                    target_ids = (
                        list(selected_class_ids)
                        if selected_class_ids is not None
                        else [int(r[0]) for r in conn.execute("SELECT id FROM classes WHERE grade = ?", (grade_int,)).fetchall()]
                    )
                    if target_ids and hasattr(self, "_apply_homeroom_to_classes"):
                        self._apply_homeroom_to_classes(conn, homeroom_teacher_id, target_ids)
                    conn.commit()
                except Exception:
                    pass
            return {
                "ok": True,
                "created": created_count,
                "updated": updated_count,
                "deleted": deleted_count,
                "unassigned": unassigned_count,
                "homeroom_teacher_id": homeroom_teacher_id,
            }
        finally:
            if should_close:
                conn.close()

    def _teachers_with_hours_for_subject(self, conn, subject_id):
        sid = int(subject_id)
        t_cols = self._table_columns(conn, "teachers")
        if not t_cols:
            return []

        hours_by_teacher = {}
        l_schema = self._loads_schema(conn)
        if l_schema and l_schema.get("teacher_col") and l_schema.get("hours_col"):
            t_col = l_schema["teacher_col"]
            h_col = l_schema["hours_col"]
            parent_filter = (
                f"WHERE {t_col} IS NOT NULL AND NOT EXISTS ("
                f"SELECT 1 FROM loads ch WHERE ch.{l_schema['parent_col']} = loads.{l_schema['id_col']}"
                f")"
                if l_schema.get("parent_col")
                else f"WHERE {t_col} IS NOT NULL"
            )
            for hr in conn.execute(
                f"SELECT {t_col} AS tid, COALESCE(SUM({h_col}), 0) AS hrs FROM loads {parent_filter} GROUP BY {t_col}"
            ).fetchall():
                tid_val = hr[0] if not isinstance(hr, sqlite3.Row) else hr["tid"]
                hrs_val = hr[1] if not isinstance(hr, sqlite3.Row) else hr["hrs"]
                if tid_val is not None:
                    hours_by_teacher[int(tid_val)] = int(hrs_val or 0)

        tables = {
            r[0] if not isinstance(r, sqlite3.Row) else r["name"]
            for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()
        }
        link_table = next((c for c in ("teacher_subjects", "subject_teachers", "teacher_subject") if c in tables), None)

        if link_table:
            l_cols = self._table_columns(conn, link_table)
            lt_col = "teacher_id" if "teacher_id" in l_cols else next(iter(l_cols.keys()))
            ls_col = "subject_id" if "subject_id" in l_cols else list(l_cols.keys())[1]
            rows = conn.execute(
                f"""
                SELECT DISTINCT t.id, t.name
                FROM teachers t
                JOIN {link_table} ts ON ts.{lt_col} = t.id
                WHERE ts.{ls_col} = ?
                ORDER BY t.name COLLATE NOCASE ASC
                """,
                (sid,),
            ).fetchall()
        else:
            rows = conn.execute("SELECT id, name FROM teachers ORDER BY name COLLATE NOCASE ASC").fetchall()

        result = []
        for r in rows:
            tid = int(r[0] if not isinstance(r, sqlite3.Row) else r["id"])
            tname = r[1] if not isinstance(r, sqlite3.Row) else r["name"]
            cur_h = hours_by_teacher.get(tid, 0)
            result.append({
                "id": tid,
                "name": tname,
                "current_hours": cur_h,
                "label": f"{tname} (сейчас {cur_h} ч)",
            })
        return result

    def get_apply_plan_dialog_data(self, grade):
        grade_int = int(grade)
        conn, should_close = self._plan_conn()
        try:
            classes, plan_rows = self._get_grade_classes_and_plan(conn, grade_int)
            subject_configs = []
            for p in plan_rows:
                sid = int(p["subject_id"])
                teachers = self._teachers_with_hours_for_subject(conn, sid)
                is_div = int(p["has_groups"] or 0) == 1

                def _defaults(ts):
                    if len(ts) == 1:
                        return ts[0]["id"], "single"
                    if len(ts) > 1:
                        return None, "choose"
                    return None, "none"

                default_tid, mode = _defaults(teachers)
                cfg = {
                    "subject_id": sid,
                    "subject_name": p["subject_name"],
                    "hours_per_week": int(p["hours_per_week"] or 0),
                    "has_groups": int(p["has_groups"] or 0),
                    "dividing": is_div,
                    "teachers": teachers,
                    "default_teacher_id": default_tid,
                    "mode": mode,
                }
                if is_div:
                    d1, m1 = _defaults(teachers)
                    d2, m2 = _defaults(teachers)
                    cfg["default_teacher_id_half1"] = d1
                    cfg["default_teacher_id_half2"] = d2
                    cfg["mode_half1"] = m1
                    cfg["mode_half2"] = m2
                subject_configs.append(cfg)

            preview = self.preview_apply_plan_to_grade(grade_int)
            return {
                "ok": True,
                "grade": grade_int,
                "classes": classes,
                "subjects": subject_configs,
                "preview": preview if preview.get("ok") else None,
                "preview_error": None if preview.get("ok") else preview.get("error"),
            }
        finally:
            if should_close:
                conn.close()