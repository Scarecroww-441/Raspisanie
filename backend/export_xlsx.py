"""Экспорт расписания школы в Excel (.xlsx).

Книга с листами ступеней школьной сетки по эталону завуча: «1-4», «5-6», «7-8», «9-11»
(У12: начальная школа 1-4 — отдельным листом, единообразно со старшими ступенями),
затем личные виды «Нагрузка» и «Кабинеты». Ступень без классов — лист не создаётся;
порядок листов именно такой. Единственная точка правды для имени файла:
«Расписание_<имя школы>.xlsx», запрещённые для файловой системы символы в имени
школы заменяются на «-». Имя и папку сохранения выбирает пользователь через системный
диалог «Сохранить как» (pywebview create_file_dialog, SAVE_DIALOG); при недоступности
окна pywebview (headless/тесты) файл пишется рядом с файлом школы (в том же каталоге).
"""

from __future__ import annotations

import re
import traceback
import errno
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple, Union

from openpyxl import Workbook
from openpyxl.styles import Alignment, Border, Font, PatternFill, Side
from openpyxl.utils import get_column_letter, range_boundaries
from openpyxl.worksheet.properties import PageSetupProperties

from backend.api_print import print_subject_short
from backend.db import DEFAULT_STUDY_DAYS, DEFAULT_MAX_LESSONS_1, reuse_school_conn

# Э2: сокращения предметов — единственная точка правды в печатной функции
# (backend.api_print.print_subject_short). Здесь импорт, НЕ копия словаря.
short_subject = print_subject_short

# Запрещённые символы файловой системы Windows в имени файла.
_FORBIDDEN_RE = re.compile(r'[<>:"/\\|?*\x00-\x1f]')


def sanitize_school_name(name: str) -> str:
    """Заменяет запрещённые для файловой системы символы в имени школы на «-»."""
    cleaned = _FORBIDDEN_RE.sub("-", str(name or "").strip())
    return cleaned or "Школа"


def _school_name_of(school: object) -> str:
    """Достаёт название школы из объекта (Backend с get_school_name или dict)."""
    if school is None:
        return ""
    if hasattr(school, "get_school_name"):
        try:
            return str(school.get_school_name() or "")
        except Exception:
            return ""
    if isinstance(school, dict):
        return str(school.get("school_name") or "")
    return ""


def _school_dir_of(school: object) -> Optional[Path]:
    """Каталог файла школы (куда класть экспорт), либо None."""
    if school is None:
        return None
    raw = None
    if hasattr(school, "current_school_path"):
        raw = getattr(school, "current_school_path", None)
    elif isinstance(school, dict):
        raw = school.get("file_path") or school.get("path")
    if not raw:
        return None
    p = Path(str(raw))
    parent = p.parent if p.parent.exists() else Path.cwd()
    return parent


def _is_file_locked_error(exc: BaseException) -> bool:
    """Признак «файл занят/нет доступа» (открыт в Excel, read-only и т.п.) для вежливого сообщения."""
    if isinstance(exc, PermissionError):
        return True
    if isinstance(exc, OSError):
        code = getattr(exc, "errno", None)
        if code in (errno.EACCES, errno.EPERM, errno.EBUSY, errno.ENOTEMPTY):
            return True
    low = str(exc).lower()
    return ("permission denied" in low) or ("отказано в доступе" in low) or ("файл занят" in low) \
        or ("[errno 13]" in low) or ("[errno 32]" in low) or ("[errno 33]" in low)


# Э3: лист ступени «5-6» — школьная сетка по эталону завуча.
# Классы ступени колонками (по 2 узкие колонки: предмет, кабинет), дни блоками строк,
# только урочные строки 1..N (N = max(max_lessons_1, max_lessons_2)), без физических
# номеров слотов/стыков/подписей смен. Кабинет не назначен — пусто; учителей в ячейках нет.
DAY_FULL: Dict[str, str] = {
    "Пн": "Понедельник", "Вт": "Вторник", "Ср": "Среда", "Чт": "Четверг",
    "Пт": "Пятница", "Сб": "Суббота", "Вс": "Воскресенье",
}


def _day_full(label: object) -> str:
    return DAY_FULL.get(str(label or "").strip(), str(label or ""))


def _short_subject_for(load_by_id: Dict[int, Dict[str, Any]], lesson: Dict[str, Any]) -> str:
    """Сокращённое имя предмета урока: из нагрузки (short_name→subject_name) либо подписи произвольного урока."""
    lid = lesson.get("load_id")
    if lid is not None and lid in load_by_id:
        ld = load_by_id[lid]
        name = str(ld.get("short_name") or ld.get("subject_name") or "").strip()
        if name:
            return short_subject(name)
    t = str(lesson.get("lesson_title") or "").strip()
    return short_subject(t) if t else ""


def _row_of_slot(cls: Dict[str, Any], slot: int, shift2_start: Optional[int]) -> int:
    """Номер урочной строки дня для физического слота класса (без шкалы смен)."""
    shift = int(cls.get("shift") or 1)
    if shift == 2 and shift2_start:
        try:
            return max(1, slot - int(shift2_start) + 1)
        except Exception:
            return max(1, slot)
    return max(1, slot)


# Э4: состав книги — листы ступеней в порядке 1-4 (У12: начальная школа), 5-6, 7-8, 9-11 (листы
# Нагрузка/Кабинеты добавятся позже). Ступень без классов — лист не создаётся. Лист-заглушка «Sheet»
# из каркаса (Э1) удаляется, когда появились настоящие листы ступеней.
STAGE_SHEETS: List[Tuple[str, Tuple[int, ...]]] = [
    ("1-4", (1, 2, 3, 4)),
    ("5-6", (5, 6)),
    ("7-8", (7, 8)),
    ("9-11", (9, 10, 11)),
]


def _stage_classes(data: Dict[str, Any], stage_parallels) -> List[Dict[str, Any]]:
    """Классы ступени: классы, чья параллель входит в stage_parallels (состав ступени)."""
    return [c for c in data.get("classes", []) if c.get("parallel") in stage_parallels]


def default_export_path(school: object, grid_name: Optional[str] = None) -> Optional[Path]:
    """Путь «рядом с файлом школы»: <каталог школы>/Расписание_<имя школы>.xlsx."""
    if school is None:
        return None
    dir_path = _school_dir_of(school)
    if dir_path is None:
        return None
    name = _school_name_of(school).strip() or "Школа"
    gn = grid_name
    if not gn:
        try:
            gi = school.get_school_info() if hasattr(school, "get_school_info") else None
            if isinstance(gi, dict):
                g = str(gi.get("active_grid_name") or "").strip()
                if g: gn = g
        except Exception:
            gn = ""
    base = f"Расписание_{sanitize_school_name(name)}"
    if gn:
        base += f" [Сетка {gn}]"
    filename = base + ".xlsx"
    return dir_path / filename


def export_xlsx(school: object, path: Union[str, Path], grid_id: Optional[int] = None) -> Path:
    """Создаёт книгу .xlsx с листами ступеней 1-4/5-6/7-8/9-11 (школьная сетка по эталону завуча) и сохраняет в path.
    grid_id: выбранная сетка (печать/экспорт ВЫБРАННОЙ сетки); None — активная."""
    file_path = Path(str(path or "").strip())
    if not file_path.parent.exists():
        file_path.parent.mkdir(parents=True, exist_ok=True)
    if file_path.suffix.lower() != ".xlsx":
        file_path = file_path.with_suffix(".xlsx")

    data = collect_school_data(school, grid_id)
    grid_name = str(data.get("grid_name") or "").strip() or "По умолчанию"
    gname_tag = grid_name
    wb = Workbook()
    default_ws = wb.active
    real_sheets: List[object] = []
    def _sheet_title(base: str) -> str:
        if gname_tag:
            cand = base + " · " + gname_tag
            if len(cand) <= 31: return cand
            cut = 31 - len(base) - 3
            if cut > 1: return base + " · " + gname_tag[:cut]
        return base
    for stage_label, stage_parallels in STAGE_SHEETS:
        if not _stage_classes(data, stage_parallels):
            continue  # ступень без классов — лист не создаётся
        if not real_sheets and default_ws is not None:
            ws = default_ws  # первый настоящий лист переиспользует лист-заглушку каркаса
        else:
            ws = wb.create_sheet(_sheet_title(stage_label))
        ws.title = _sheet_title(stage_label)
        write_stage_sheet(ws, data, stage_label, stage_parallels)
        real_sheets.append(ws)
    # Э6: лист «Нагрузка» (педагоги строками, дни × физические слоты стыковой шкалы) —
    # после листов ступеней. Создаётся, когда в школе есть педагоги; пустые слоты не удаляются.
    if data.get("teachers"):
        if not real_sheets and default_ws is not None:
            nws = default_ws
        else:
            nws = wb.create_sheet("Нагрузка")
        nws.title = "Нагрузка"
        write_nagruzka_sheet(nws, data)
        real_sheets.append(nws)
    # Э7: лист «Кабинеты» (педагоги строками + столбец «Каб.», дни × физические слоты
    # стыковой шкалы, кабинетная арифметика в ячейках) — после листа «Нагрузка».
    # Создаётся, когда в школе есть педагоги; пустые слоты не удаляются.
    if data.get("teachers"):
        if not real_sheets and default_ws is not None:
            rws = default_ws
        else:
            rws = wb.create_sheet("Кабинеты")
        rws.title = "Кабинеты"
        write_rooms_sheet(rws, data)
        real_sheets.append(rws)
    # лист-заглушка «Sheet» из каркаса удаляется, когда появились настоящие листы
    if real_sheets and default_ws is not None and default_ws not in real_sheets:
        try:
            wb.remove(default_ws)
        except Exception:
            pass
    # Э9: гарантия «повторный экспорт без дублей листов» — убираем листы с
    # повторяющимися именами (защита от накопления при повторной записи), первый оставляем.
    _dedup_sheet_names(wb)
    wb.save(str(file_path))
    return file_path


def _dedup_sheet_names(wb) -> None:
    """Оставляет по одному листу на каждое имя (первый встреченный), остальные удаляет."""
    seen = set()
    for ws in list(getattr(wb, "worksheets", [])):
        t = getattr(ws, "title", None) or ""
        if t in seen:
            try:
                wb.remove(ws)
            except Exception:
                pass
        else:
            seen.add(t)


# Э2: стили обвязки. Calibri 10; тонкие чёрные границы; полужирная шапка;
# «без цвета» — ни одной заливки во всей книге (fill всегда PatternFill(fill_type=None)).
_FONT_CALIBRI_10 = Font(name="Calibri", size=10)
_FONT_BOLD_10 = Font(name="Calibri", size=10, bold=True)
_FILL_NONE = PatternFill(fill_type=None)
_THIN_SIDE = Side(style="thin", color="FF000000")
_THIN_BORDER = Border(left=_THIN_SIDE, right=_THIN_SIDE, top=_THIN_SIDE, bottom=_THIN_SIDE)
# Э11: толстая сторона границы (в ~2-3 раза толще тонкой) — для рамки шапки, рамок
# вокруг блоков дней (ступени), вертикальных разделителей между днями (Нагрузка/Кабинеты),
# рамки вокруг строки классруков. Остальные линии остаются тонкими.
_THICK_SIDE = Side(style="thick", color="FF000000")
_THICK_BORDER = Border(left=_THICK_SIDE, right=_THICK_SIDE, top=_THICK_SIDE, bottom=_THICK_SIDE)
# Э10: пара «предмет+кабинет» — границы только по внешним краям пары, внутренняя
# вертикальная граница между предметом и кабинетом НЕ рисуется (визуально одна ячейка).
_SIDE_NONE = Side(style=None)
_PAIR_LEFT = Border(left=_THIN_SIDE, right=_SIDE_NONE, top=_THIN_SIDE, bottom=_THIN_SIDE)
_PAIR_RIGHT = Border(left=_SIDE_NONE, right=_THIN_SIDE, top=_THIN_SIDE, bottom=_THIN_SIDE)
# Э10v3: суммарная ширина пары 8.91 + 3.00 = 11.91 символа; цель подгонки кабинета к правому краю.
_PAIR_CELL_CHARS = 12


def calibri_font(bold: bool = False) -> Font:
    """Шрифт Calibri 10 (обычный или полужирный для шапки)."""
    return _FONT_BOLD_10 if bold else _FONT_CALIBRI_10


def write_cell(ws, coord, value, *, bold: bool = False, border: bool = False,
               align=None, wrap: bool = False, rotate: int = 0) -> object:
    """Записать ячейку со стилем одним вызовом. «Без цвета»: заливка не ставится."""
    cell = ws[coord]
    cell.value = value
    cell.font = calibri_font(bold)
    cell.border = _THIN_BORDER if border else Border()
    cell.fill = _FILL_NONE
    if align is not None or wrap or rotate:
        cell.alignment = Alignment(horizontal=align, vertical="center",
                                   wrap_text=wrap, textRotation=int(rotate) if rotate else 0)
    return cell


def merge_range_with_border(ws, cell_range: str, value, *, bold: bool = False,
                            align=None, wrap: bool = False, border: bool = True,
                            rotate: int = 0) -> object:
    """merge-диапазон с границами на каждой ячейке диапазона и «без цвета»."""
    ws.merge_cells(cell_range)
    first = cell_range.split(":")[0].strip()
    write_cell(ws, first, value, bold=bold, border=False, align=align, wrap=wrap, rotate=rotate)
    min_c, min_r, max_c, max_r = range_boundaries(cell_range)
    if border:
        for r in range(min_r, max_r + 1):
            for c in range(min_c, max_c + 1):
                cc = ws.cell(row=r, column=c)
                cc.border = _THIN_BORDER
                cc.fill = _FILL_NONE
                if cc.font is None:
                    cc.font = _FONT_CALIBRI_10
    return ws[first]


def _merged_toplefts(ws):
    """Координаты (row, col) верхних-левых ячеек всех merge-диапазонов листа."""
    out = {}
    ranges = getattr(getattr(ws, "merged_cells", None), "ranges", None) or []
    for mr in ranges:
        try:
            mc, mr_, mxc, mxr = range_boundaries(str(mr))
        except Exception:
            continue
        out.setdefault((mr_, mc), []).append((mxr, mxc))
    return out


def _thick_outer(ws, cell_range: str) -> None:
    """Э11: толстая рамка по ВНЕШНЕМУ периметру диапазона; внутренние границы не трогает.

    openpyxl >=3.1 при сохранении дропает границы не-верхне-левых ячеек merge-диапазонов,
    поэтому для нижней/правой кромки, приходящейся на merge, дополнительно утолщаем
    соответствующие стороны на верхне-левой ячейке merge (она сохраняется).
    """
    min_c, min_r, max_c, max_r = range_boundaries(cell_range)
    tl = _merged_toplefts(ws)
    for r in range(min_r, max_r + 1):
        for c in range(min_c, max_c + 1):
            prev = ws.cell(row=r, column=c).border
            ws.cell(row=r, column=c).border = Border(
                left=_THICK_SIDE if c == min_c else prev.left,
                right=_THICK_SIDE if c == max_c else prev.right,
                top=_THICK_SIDE if r == min_r else prev.top,
                bottom=_THICK_SIDE if r == max_r else prev.bottom,
            )
    # фолбэк для кромок merge-диапазонов: верхне-левая ячейка merge — единственное, что сохраняется
    for (mr_, mc), spans in tl.items():
        if not (min_r <= mr_ <= max_r and min_c <= mc <= max_c):
            continue
        for (mxr, mxc) in spans:
            cl = ws.cell(row=mr_, column=mc)
            prev = cl.border
            extra_left = prev.left
            extra_right = prev.right
            extra_top = prev.top
            extra_bottom = prev.bottom
            if mc == min_c:
                extra_left = _THICK_SIDE
            if mxc == max_c:
                extra_right = _THICK_SIDE
            if mr_ == min_r:
                extra_top = _THICK_SIDE
            if mxr == max_r:
                extra_bottom = _THICK_SIDE
            if (extra_left, extra_right, extra_top, extra_bottom) != (prev.left, prev.right, prev.top, prev.bottom):
                cl.border = Border(left=extra_left, right=extra_right, top=extra_top, bottom=extra_bottom)


def _thick_vsep(ws, col: int, row_start: int, row_end: int) -> None:
    """Э11: толстая вертикальная линия-разделитель в колонке col на строках row_start..row_end."""
    for r in range(row_start, row_end + 1):
        prev = ws.cell(row=r, column=col).border
        ws.cell(row=r, column=col).border = Border(left=_THICK_SIDE, right=prev.right, top=prev.top, bottom=prev.bottom)


def _thick_col_right(ws, col: int, row_start: int, row_end: int) -> None:
    """Э11v2: толстая вертикальная линия по ПРАВОМУ краю колонки col на строках row_start..row_end."""
    for r in range(row_start, row_end + 1):
        prev = ws.cell(row=r, column=col).border
        ws.cell(row=r, column=col).border = Border(left=prev.left, right=_THICK_SIDE, top=prev.top, bottom=prev.bottom)


def set_col_widths(ws, widths) -> None:
    """Задание ширины колонок: {<letter|int>: width}."""
    for col, w in widths.items():
        letter = col if isinstance(col, str) else get_column_letter(int(col))
        ws.column_dimensions[letter].width = w


def _apply_page_setup(ws) -> None:
    """Э8: параметры печати КАЖДОГО листа — альбомная ориентация, вписать по
    ширине (fitToWidth=1, fitToHeight=0), узкие поля. fitToPage включает сам
    режим «вписать» (иначе fitToWidth/fitToHeight игнорируются)."""
    try:
        ws.page_setup.orientation = "landscape"
        ws.page_setup.paperSize = 9  # A4
        ws.page_setup.scale = None
        ws.page_setup.fitToWidth = 1
        ws.page_setup.fitToHeight = 0
    except Exception:
        pass
    try:
        pr = ws.sheet_properties.pageSetUpPr
        if pr is None:
            pr = PageSetupProperties()
        pr.fitToPage = True
        ws.sheet_properties.pageSetUpPr = pr
    except Exception:
        try:
            ws.sheet_properties.pageSetUpPr = PageSetupProperties(fitToPage=True)
        except Exception:
            pass
    try:
        ws.page_margins.left = 0.5
        ws.page_margins.right = 0.5
        ws.page_margins.top = 0.5
        ws.page_margins.bottom = 0.5
        ws.page_margins.header = 0
        ws.page_margins.footer = 0
    except Exception:
        pass


def _homeroom_footer_value(cls: Dict[str, Any]) -> str:
    """Э5: ФИО классрука класса — резолвнутое (единая точка: get_classes JOIN classes↔teachers).
    Сырой маркер «класс.рук.» наружу не выходит; у класса без классрука — прочерк «-»."""
    name = str(cls.get("homeroom_teacher_name") or "").strip()
    if not name or "класс.рук" in name.lower():
        return "-"
    return name


# Э2: дробь делений — единая точка склейки «/» без пробелов вокруг слэша.
def join_fraction(parts) -> str:
    """Части строго через «/», без пробелов вокруг слэша (В30/Э2)."""
    return "/".join(str(p) for p in parts if str(p) != "")


def division_subjects_fraction(halves) -> str:
    """Предметы половин дробью; однопредметное деление — предмет один раз."""
    subs = []
    for h in halves:
        s = str(h.get("subject", "") if isinstance(h, dict) else getattr(h, "subject", "")).strip()
        if s and s not in subs:
            subs.append(s)
    if not subs:
        return ""
    return subs[0] if len(subs) == 1 else join_fraction(subs)


def division_rooms_fraction(halves) -> str:
    """Кабинеты половин дробью без пробелов: «207/206» / «301/208»."""
    rooms = []
    for h in halves:
        r = str(h.get("room", "") if isinstance(h, dict) else getattr(h, "room", "")).strip()
        if r:
            rooms.append(r)
    return join_fraction(rooms)


def format_division_cell(halves) -> str:
    """Ячейка деления: предмет один раз + кабинеты дробью.

    Однопредметное деление: «Биол. 207/206». Пары разных предметов (будущее):
    «Биол./История 301/208» (предметы дробью + кабинеты дробью, без пробелов у «/»).
    """
    s = division_subjects_fraction(halves)
    r = division_rooms_fraction(halves)
    if r:
        return f"{s} {r}".strip() if s else r
    return s


def _parallel_of(label: object) -> int:
    """Параллель = номер из имени класса: «5А» -> 5."""
    m = re.match(r"\s*(\d+)", str(label or ""))
    try:
        return int(m.group(1)) if m else 0
    except (TypeError, ValueError):
        return 0


def _safe_conn(school: object) -> Tuple[Optional[object], bool]:
    try:
        return reuse_school_conn(school)
    except Exception:
        return None, False


def collect_school_data(school: object, grid_id: Optional[int] = None) -> Dict[str, Any]:
    """Э2: единая обвязка сбора данных школы для всех листов xlsx.

    grid_id — выбранная сетка из пульта «Печать» (None = активная). Фильтр уроков и подпись
    имени сетки идут по grid_id — печать/экспорт ВЫБРАННОЙ сетки, не только активной."""
    info = (school.get_school_info() if hasattr(school, "get_school_info") else {}) or {}
    if hasattr(school, "current_school_path") and getattr(school, "current_school_path"):
        conn2 = None
        try:
            conn2, _c = _safe_conn(school)
            if conn2:
                if grid_id is not None:
                    _r = conn2.execute("SELECT name FROM grids WHERE id = ?", (int(grid_id),)).fetchone()
                else:
                    _r = conn2.execute(
                        "SELECT g.name FROM grids g WHERE g.id = (SELECT COALESCE(CAST(value AS INTEGER), 1) FROM settings WHERE key = 'active_grid_id')"
                    ).fetchone()
                if _r and _r[0]:
                    info = dict(info); info["active_grid_name"] = str(_r[0]).strip()
        except Exception:
            pass
        finally:
            try:
                if conn2 and _c: conn2.close()
            except Exception:
                pass
    classes_raw = (school.get_classes() if hasattr(school, "get_classes") else []) or []
    classes: List[Dict[str, Any]] = []
    by_id: Dict[int, Dict[str, Any]] = {}
    for c in classes_raw:
        label = str(c.get("label") or f"{c.get('parallel')}{c.get('letter') or ''}" or "")
        par = _parallel_of(c.get("parallel") if c.get("parallel") is not None else label)
        cls = {"id": int(c["id"]), "parallel": par, "letter": str(c.get("letter") or ""),
               "label": label, "shift": c.get("shift"),
               "homeroom_teacher_id": c.get("homeroom_teacher_id"),
               "homeroom_teacher_name": str(c.get("homeroom_teacher_name") or "")}
        classes.append(cls)
        by_id[cls["id"]] = cls
    classes.sort(key=lambda x: (x["parallel"], x["letter"], x["id"]))

    loads: List[Dict[str, Any]] = []
    if hasattr(school, "get_loads"):
        for cid in sorted(by_id):
            try:
                rows = school.get_loads(cid) or []
            except Exception:
                rows = []
            for l in rows:
                d = int(l.get("class_id") or 0)
                loads.append({"id": int(l["id"]) if l.get("id") is not None else None,
                              "class_id": d, "subject_id": int(l["subject_id"]) if l.get("subject_id") is not None else None,
                              "subject_name": str(l.get("subject_name") or ""), "short_name": str(l.get("short_name") or ""),
                              "teacher_id": l.get("teacher_id"),
                              "teacher_name": str(l.get("teacher_name") or ""),  # резолв «класс.рук.» -> фамилия
                              "hours": int(l.get("hours") or 0), "parent_load_id": l.get("parent_load_id"),
                              "is_half": l.get("parent_load_id") is not None, "subgroup_label": str(l.get("subgroup_label") or ""),
                              "class_label": by_id.get(d, {}).get("label", ""), "parallel": by_id.get(d, {}).get("parallel", 0)})

    lessons: List[Dict[str, Any]] = []
    conn, should_close = _safe_conn(school)
    try:
        if conn:
            try:
                for r in conn.execute("SELECT ls.load_id, ls.day, ls.slot, ls.room_id, COALESCE(r.name,'') AS room_name,"
                                      " COALESCE(ls.lesson_title,'') AS lesson_title, COALESCE(ls.lesson_teacher,'') AS lesson_teacher,"
                                      " COALESCE(ls.lesson_class_id,0) AS lesson_class_id FROM lessons ls"
                                      " LEFT JOIN rooms r ON r.id=ls.room_id"
                                      " WHERE ls.grid_id = COALESCE(?, (SELECT COALESCE(CAST(value AS INTEGER), 1) FROM settings WHERE key = 'active_grid_id'))"
                                      " ORDER BY ls.day ASC, ls.slot ASC, ls.id ASC", (grid_id,)
                                      ).fetchall():
                    lessons.append({"load_id": int(r[0]) if r[0] is not None else None, "day": int(r[1]), "slot": int(r[2]),
                                    "room_id": int(r[3]) if r[3] is not None else None, "room_name": r[4] or "",
                                    "lesson_title": r[5] or "", "lesson_teacher": r[6] or "", "lesson_class_id": int(r[7]) or 0})
            except Exception:
                lessons = []
    finally:
        if should_close and conn:
            conn.close()

    rooms: List[Dict[str, Any]] = []
    try:
        for r in (school.get_rooms() if hasattr(school, "get_rooms") else []) or []:
            rooms.append({"id": int(r["id"]), "name": str(r.get("name") or "")})
    except Exception:
        rooms = []

    teachers: List[Dict[str, Any]] = []
    try:
        for t in (school.get_teachers() if hasattr(school, "get_teachers") else []) or []:
            teachers.append({"id": int(t["id"]), "name": str(t.get("name") or "")})
    except Exception:
        teachers = []

    teacher_rooms: Dict[str, List[int]] = {}
    conn2, should_close2 = _safe_conn(school)
    try:
        if conn2:
            try:
                for tr in conn2.execute("SELECT teacher_id, room_id FROM teacher_rooms ORDER BY teacher_id ASC, room_id ASC").fetchall():
                    teacher_rooms.setdefault(str(int(tr[0])), []).append(int(tr[1]))
            except Exception:
                pass
    finally:
        if should_close2 and conn2:
            conn2.close()

    subjects: List[Dict[str, Any]] = []
    try:
        for s in (school.get_subjects() if hasattr(school, "get_subjects") else []) or []:
            subjects.append({"id": int(s["id"]), "name": str(s.get("name") or ""), "short_name": str(s.get("short_name") or "")})
    except Exception:
        subjects = []

    return {"school_name": str(info.get("school_name") or _school_name_of(school) or "Школа"),
            "grid_name": str(info.get("active_grid_name") or "По умолчанию"),
            "study_days": info.get("study_days"), "max_lessons_1": info.get("max_lessons_1"),
            "max_lessons_2": info.get("max_lessons_2"), "shift2_start": info.get("shift2_start"),
            "classes": classes, "loads": loads, "lessons": lessons, "rooms": rooms,
            "room_names": {r["id"]: r["name"] for r in rooms}, "teacher_rooms": teacher_rooms,
            "subjects": subjects, "homeroom_by_class": {c["id"]: c["homeroom_teacher_name"] for c in classes},
            "teachers": teachers}


def write_stage_sheet(ws, data: Dict[str, Any], stage_label: str, stage_parallels) -> None:
    """Заполняет лист школьной сетки ступени (например «5-6», параллели 5 и 6).

    Колонки: узкая «№», затем для каждого класса ступени две узкие колонки (предмет, кабинет).
    Шапка: имя класса merge на обе колонки (полужирно), над «№» — пустая угловая ячейка.
    Строки: дни по порядку блоками; имя дня merge на все строки дня в колонке слева (полужирно).
    Тело: только урочные строки 1..N (N = max(max_lessons_1, max_lessons_2)); номер строки =
    порядковый номер урока дня (без физических номеров слотов/стыков/подписей смен).
    Ячейка предмета — сокращённое имя; ячейка кабинета — номер/имя (кабинет дробью «207/206»
    без пробелов для однопредметного деления); учителей в ячейках нет.
    День без уроков у всех классов листа не выводится; класс без уроков — колонки с пустыми ячейками.
    """
    classes = [c for c in data.get("classes", []) if c.get("parallel") in stage_parallels]
    classes.sort(key=lambda c: (c.get("parallel") or 0, str(c.get("letter") or ""), c.get("id") or 0))
    class_ids = [int(c["id"]) for c in classes]
    class_ids_set = set(class_ids)
    class_by_id = {int(c["id"]): c for c in classes}
    load_by_id = {int(l["id"]): l for l in data.get("loads", []) if l.get("id") is not None}

    max1 = int(data.get("max_lessons_1") or 0) or DEFAULT_MAX_LESSONS_1
    max2 = int(data.get("max_lessons_2") or 0)
    n_rows = max(max1, max2)
    if n_rows < 1:
        n_rows = 1
    shift2_start = data.get("shift2_start")
    study_days = data.get("study_days") or list(DEFAULT_STUDY_DAYS)

    from collections import defaultdict
    cell_map = defaultdict(list)  # (class_id, day, row) -> [(short_subject, room_name), ...]; row = урочная строка дня (см. _row_of_slot)
    day_has_lesson = defaultdict(set)
    for ls in data.get("lessons", []) or []:
        lid = ls.get("load_id")
        cid = None
        if lid is not None and lid in load_by_id:
            cid = int(load_by_id[lid].get("class_id") or 0)
        else:
            cid = int(ls.get("lesson_class_id") or 0)
        if cid not in class_ids_set:
            continue
        day = int(ls.get("day") or 0)
        slot = int(ls.get("slot") or 0)
        if day < 1 or slot < 1:
            continue
        cls = class_by_id.get(cid)
        row_idx = _row_of_slot(cls, slot, shift2_start) if cls is not None else slot
        sub = _short_subject_for(load_by_id, ls)
        room = str(ls.get("room_name") or "").strip()
        cell_map[(cid, day, row_idx)].append((sub, room))
        day_has_lesson[day].add(cid)

    # --- Шапка (строка 1): пустая угловая ячейка над «№», «№», имена классов merge на 2 колонки (полужирно) ---
    write_cell(ws, "A1", "", border=True)  # пустая угловая ячейка над «№»
    write_cell(ws, "B1", "№", bold=True, border=True, align="center")
    for i, cls in enumerate(classes):
        c1 = 3 + 2 * i
        c2 = c1 + 1
        rng = f"{get_column_letter(c1)}1:{get_column_letter(c2)}1"
        merge_range_with_border(ws, rng, str(cls.get("label") or ""), bold=True, align="center")
        # Э10: в шапке тоже без внутренней вертикальной границы пары (визуально одна ячейка)
        ws.cell(row=1, column=c1).border = _PAIR_LEFT
        ws.cell(row=1, column=c2).border = _PAIR_RIGHT
    last_col = 2 + 2 * len(classes)
    last_letter = get_column_letter(last_col)
    # Э11: толстая рамка шапки (периметр строки 1) + толстая нижняя граница шапки
    _thick_outer(ws, f"A1:{last_letter}1")

    # --- Тело: дни блоками строк (начиная со строки 2) ---
    row_excel = 2  # первая строка тела (после строки шапки)
    for d_idx, d_label in enumerate(study_days):
        day_num = d_idx + 1
        if day_num not in day_has_lesson:
            continue  # день без уроков у классов листа не выводится
        day_start = row_excel
        for r in range(1, n_rows + 1):
            if r == 1:
                rng = f"A{day_start}:A{day_start + n_rows - 1}"
                # Э11: имя дня повёрнуто вертикально (textRotation 90, чтение снизу вверх),
                # по центру блока дня; колонка дня узкая — под повёрнутое слово
                merge_range_with_border(ws, rng, _day_full(d_label), bold=True, align="center", rotate=90)
            write_cell(ws, f"B{row_excel}", r, border=True, align="center", bold=True)
            for i, cls in enumerate(classes):
                cid = int(cls["id"])
                halves = cell_map.get((cid, day_num, r), [])
                subs = []
                for s, _ in halves:
                    if s and s not in subs:
                        subs.append(s)
                rooms = []
                for _, rm in halves:
                    if rm and rm not in rooms:
                        rooms.append(rm)
                subj_val = subs[0] if len(subs) == 1 else join_fraction(subs)
                room_val = join_fraction(rooms)
                # Э10v3: пара «предмет+кабинет» — ОДНА ячейка (merge на две колонки класса).
                # Предмет по левому краю, кабинет по правому краю той же ячейки: кабинет
                # дотягивается пробелами до суммарной ширины пары (~11,91 → цель 12 символов).
                # Внутренней вертикальной границы нет физически (это одна ячейка). Перенос не нужен.
                pc1 = 3 + 2 * i
                pc2 = pc1 + 1
                sv = subj_val or ""
                rv = room_val or ""
                if rv:
                    pads = max(1, _PAIR_CELL_CHARS - len(sv) - len(rv))
                    text = (sv + " " * pads + rv).rstrip()
                else:
                    text = sv
                rng = f"{get_column_letter(pc1)}{row_excel}:{get_column_letter(pc2)}{row_excel}"
                merge_range_with_border(ws, rng, text, align="left", wrap=False)
            row_excel += 1
        # Э11: толстая рамка вокруг блока дня (ступень) — после записи строк тела дня
        _thick_outer(ws, f"A{day_start}:{last_letter}{day_start + n_rows - 1}")

    # --- Оформление: узкие колонки, фиксированная высота строк тела, границы ---
    # Э11: колонка дня (A) — узкая, под повёрнутое вертикально имя дня
    ws.column_dimensions["A"].width = 2   # колонка имени дня (день вертикально — след. задача)
    ws.column_dimensions["B"].width = 2   # «№»
    for i in range(len(classes)):
        # Э10v2: ширина пары СУММАРНО ~11,91 символа (предмет ~8,91 + кабинет ~3,00), НЕ шире
        ws.column_dimensions[get_column_letter(3 + 2 * i)].width = 8.91
        ws.column_dimensions[get_column_letter(4 + 2 * i)].width = 3.0
    ws.freeze_panes = "C2"

    # --- Э5: строка классных руководителей сразу под последним днём листа ступени ---
    # под колонками каждого класса — резолвнутое ФИО классрука (merge на две колонки
    # класса), у класса без классрука — прочерк «-». Э10: слово «Кл.рук.» убрано —
    # под «№» пустая ячейка (merge A:B сохранён для сетки), только фамилии/прочерки.
    hr_row = row_excel
    merge_range_with_border(ws, f"A{hr_row}:B{hr_row}", "", align="center")
    for i, cls in enumerate(classes):
        c1 = 3 + 2 * i
        c2 = c1 + 1
        rng = f"{get_column_letter(c1)}{hr_row}:{get_column_letter(c2)}{hr_row}"
        val = _homeroom_footer_value(cls)
        # Э10v4: фамилии/прочерки классруков — полужирно
        merge_range_with_border(ws, rng, val, align="center", wrap=True, bold=True)
        # Э10: без внутренней вертикальной границы пары в строке классруков
        ws.cell(row=hr_row, column=c1).border = _PAIR_LEFT
        ws.cell(row=hr_row, column=c2).border = _PAIR_RIGHT
    # Э10v2: высоту строки не задаём — Excel сам подгоняет под перенос текста
    # (ws.row_dimensions[hr_row].height убран)
    # Э11: толстая рамка вокруг строки классруков
    _thick_outer(ws, f"A{hr_row}:{last_letter}{hr_row}")
    row_excel = hr_row + 1
    _apply_page_setup(ws)


# Э6: лист «Нагрузка» по эталону Пример.xlsx — педагоги строками, дни колонками,
# двухъярусная шапка (метка дня merge на все колонки дня / номера слотов), физическая
# шкала со стыковыми колонками «s|k» (s — физический слот, k = номер урока 2-й смены),
# в ячейке ТОЛЬКО класс. Кабинетного столбца нет. Сетка колонок одинаковая у всех
# педагогов; пустые слоты не удаляются. Calibri 10, тонкие границы, полужирная шапка,
# без цвета.
def _nagruzka_day_columns(data: Dict[str, Any]) -> List[Dict[str, Any]]:
    """Список колонок одного дня физической шкалы: [{slot, label, kind}]. kind: 1|splice|2."""
    max1 = int(data.get("max_lessons_1") or 0) or DEFAULT_MAX_LESSONS_1
    max2 = int(data.get("max_lessons_2") or 0)
    raw_s2 = data.get("shift2_start")
    s2 = int(raw_s2) if (max2 > 0 and raw_s2 not in (None, "", "None", "null")) else None
    cols: List[Dict[str, Any]] = []
    if s2 is not None and max2 > 0:
        ov_end = min(max1, s2 + max2 - 1)
        splice = list(range(s2, ov_end + 1)) if ov_end >= s2 else []
        for n in range(1, s2):
            cols.append({"slot": n, "label": str(n), "kind": "1"})
        for s in splice:
            k = s - s2 + 1
            cols.append({"slot": s, "label": f"{s}|{k}", "kind": "splice"})
        start_k = len(splice) + 1
        for k in range(start_k, max2 + 1):
            slot = s2 + k - 1
            cols.append({"slot": slot, "label": str(k), "kind": "2"})
    else:
        for n in range(1, max1 + 1):
            cols.append({"slot": n, "label": str(n), "kind": "1"})
    return cols


def _nagruzka_teacher_id(lesson: Dict[str, Any], loads_by_id: Dict[int, Dict[str, Any]],
                         tname_to_id: Dict[str, int]) -> Optional[int]:
    """Э6: единая точка резолва педагога урока (нагрузка→teacher_id уже резолвнут в get_loads;
    «класс.рук.» без назначенного классрука → None; фолбэк по lesson_teacher по имени)."""
    lid = lesson.get("load_id")
    tid = None
    if lid is not None and lid in loads_by_id:
        tid = loads_by_id[lid].get("teacher_id")
    if tid is None:
        lt = str(lesson.get("lesson_teacher") or "").strip().lower()
        if lt in tname_to_id:
            tid = tname_to_id[lt]
    return int(tid) if tid is not None else None


def _personal_block(ws, teachers, cols, day_specs, start_row, grid_base,
                    cell_fn, fixed_b_fn=None) -> int:
    """Э12: одна горизонтальная полоса личного листа (Нагрузка/Кабинеты) — двухъярусная
    шапка (А=Учитель merge; B=Каб. merge для Кабинетов; метки дней merge на колонки дня;
    номера слотов / стыковые «s|k» во второй строке шапки) + строки педагогов в том же
    порядке. Толстая рамка шапки (Э11) и толстые вертикальные разделители между днями
    рисуются здесь же — для каждой полосы, включая нижнюю (Э12). Возвращает строку сразу
    за последней строкой тела полосы (пустая строка-разделитель под полосой не заполняется)."""
    n_cols = len(cols)
    n_teachers = len(teachers)
    header_top = start_row
    header_bot = start_row + 1
    body_first = header_bot + 1
    body_last = body_first + n_teachers - 1

    merge_range_with_border(ws, f"A{header_top}:A{header_bot}", "Учитель", bold=True, align="center")
    if fixed_b_fn is not None:
        merge_range_with_border(ws, f"B{header_top}:B{header_bot}", "Каб.", bold=True, align="center")
    for b_idx, (day_num, label) in enumerate(day_specs):
        c1 = grid_base + b_idx * n_cols
        c2 = c1 + n_cols - 1
        rng = f"{get_column_letter(c1)}{header_top}:{get_column_letter(c2)}{header_top}"
        merge_range_with_border(ws, rng, str(label), bold=True, align="center")
    for b_idx, (day_num, label) in enumerate(day_specs):
        for c_idx, col in enumerate(cols):
            cc = grid_base + b_idx * n_cols + c_idx
            write_cell(ws, f"{get_column_letter(cc)}{header_bot}", col["label"], bold=True, border=True,
                       align="center", wrap=True)
    ws.row_dimensions[header_top].height = 16

    for t_idx, t in enumerate(teachers):
        r = body_first + t_idx
        t_id = int(t["id"])
        write_cell(ws, f"A{r}", str(t.get("name") or ""), border=True, bold=True)
        if fixed_b_fn is not None:
            write_cell(ws, f"B{r}", fixed_b_fn(t_id), border=True, align="center", bold=True)
        for b_idx, (day_num, label) in enumerate(day_specs):
            for c_idx, col in enumerate(cols):
                slot = int(col["slot"])
                cc = grid_base + b_idx * n_cols + c_idx
                write_cell(ws, f"{get_column_letter(cc)}{r}", cell_fn(t_id, day_num, slot),
                           border=True, align="center", wrap=False)

    last_col = grid_base - 1 + len(day_specs) * n_cols
    last_letter = get_column_letter(last_col)
    _thick_outer(ws, f"A{header_top}:{last_letter}{header_bot}")
    for d in range(1, len(day_specs)):
        _thick_vsep(ws, grid_base + d * n_cols, header_top, body_last)
    # Э11v2: толстая вертикальная линия справа от столбцов «Учитель» (A) и «Каб.» (B)
    _thick_col_right(ws, 1, header_top, body_last)
    if fixed_b_fn is not None:
        _thick_col_right(ws, 2, header_top, body_last)
    # Э11v2: высоты строк не раздуваем — обычная высота; слотовой строке хватает места под перенос
    return body_last + 1



def write_nagruzka_sheet(ws, data: Dict[str, Any]) -> None:
    """Заполняет лист «Нагрузка»: строки = педагоги (ФИО целиком), колонки = дни × физические
    слоты стыковой шкалы; двухъярусная шапка; в ячейке только класс («7А»); кабинетного
    столбца нет. Пустые слоты не удаляются — сетка колонок одинаковая у всех педагогов."""
    teachers = data.get("teachers") or []
    if not teachers:
        return
    cls_by_id: Dict[int, str] = {}
    for c in data.get("classes", []) or []:
        try:
            cls_by_id[int(c["id"])] = str(c.get("label") or "")
        except Exception:
            pass
    loads_by_id: Dict[int, Dict[str, Any]] = {}
    for l in data.get("loads", []) or []:
        try:
            if l.get("id") is not None:
                loads_by_id[int(l["id"])] = l
        except Exception:
            pass
    tname_to_id: Dict[str, int] = {}
    for t in teachers:
        n = str(t.get("name") or "").strip().lower()
        if n:
            tname_to_id.setdefault(n, int(t["id"]))
    tids = {int(t["id"]) for t in teachers}

    cols = _nagruzka_day_columns(data)
    n_cols = len(cols)
    study_days = data.get("study_days") or list(DEFAULT_STUDY_DAYS)
    if not study_days:
        study_days = list(DEFAULT_STUDY_DAYS)
    day_count = len(study_days)

    # Э12: неделя двумя горизонтальными полосами — Пн-Вт-Ср сверху, Чт-Пт снизу ниже,
    # полный повтор двухъярусной шапки и строк педагогов в каждой полосе; между
    # полосами пустая строка-разделитель. Сетка колонок дня общая (переиспользуется).
    full_specs = [(i + 1, str(study_days[i])) for i in range(len(study_days))]
    top_specs = full_specs[:3]
    bottom_specs = full_specs[3:]

    def _nagruzka_cell(t_id, day_num, slot):
        cell_classes: List[str] = []
        for ls in data.get("lessons", []) or []:
            if int(ls.get("day") or 0) != day_num:
                continue
            if int(ls.get("slot") or 0) != slot:
                continue
            tid = _nagruzka_teacher_id(ls, loads_by_id, tname_to_id)
            if tid is None or tid not in tids:
                continue  # урок без педагога/«класс.рук.» без классрука — своей строки нет
            if tid != t_id:
                continue
            lid = ls.get("load_id")
            cid = None
            if lid is not None and lid in loads_by_id:
                cid = loads_by_id[lid].get("class_id")
            if cid is None:
                cid = ls.get("lesson_class_id")
            lab = cls_by_id.get(int(cid)) if cid is not None else None
            if lab:
                cell_classes.append(str(lab))
        seen = set()
        uniq = [x for x in cell_classes if not (x in seen or seen.add(x))]
        return "/".join(uniq)

    row = _personal_block(ws, teachers, cols, top_specs, 1, grid_base=2,
                          cell_fn=_nagruzka_cell)
    if bottom_specs:
        row += 1  # пустая строка-разделитель между полосами
        _personal_block(ws, teachers, cols, bottom_specs, row, grid_base=2,
                        cell_fn=_nagruzka_cell)

    # --- Оформление: узкие равные колонки слотов, «Учитель» не сжимается, без цвета ---
    # Э11: толстая рамка шапки и вертикальные разделители между днями рисуются внутри
    # _personal_block для каждой полосы (в т.ч. нижней) — Э11 и в нижнем блоке тоже.
    ws.column_dimensions["A"].width = 20
    last_col = 1 + len(top_specs) * n_cols
    for cc in range(2, last_col + 1):
        ws.column_dimensions[get_column_letter(cc)].width = 3
    ws.freeze_panes = "B3"
    _apply_page_setup(ws)


def _rooms_teacher_name(lesson, loads_by_id):
    """Э7: ФИО педагога урока для «Кабинетов» (резолвнутое; «класс.рук.» уже фамилия в get_loads)."""
    lid = lesson.get("load_id")
    if lid is not None and lid in loads_by_id:
        return str(loads_by_id[lid].get("teacher_name") or "")
    return str(lesson.get("lesson_teacher") or "")


def _rooms_surname(lesson, loads_by_id):
    """Э7: фамилия педагога урока (первый токен ФИО) — для «кто в его кабинете». Пусто, если нет."""
    full = _rooms_teacher_name(lesson, loads_by_id).strip()
    return full.split()[0] if full else ""


def write_rooms_sheet(ws, data):
    """Э7: лист «Кабинеты» по эталону Пример.xlsx — та же сетка, что «Нагрузка» (педагоги
    строками, дни × физические слоты стыковой шкалы, двухъярусная шапка, узкие равные слот-
    колонки, Calibri 10, тонкие границы, полужирная шапка, без цвета), плюс столбец «Каб.»
    (закреплённый кабинет педагога: номер/имя; нет закрепления — пусто) и кабинетная
    арифметика в ячейках: «+» = ведёт в своём закреплённом кабинете; номер кабинета = ведёт
    в чужом; фамилия = его кабинет занял другой (сам свободен). Приоритет собственной
    занятости: если сам ведёт в чужом и в его кабинете кто-то есть — пишется номер кабинета,
    где он сам. Логика совпадает с единой точкой core_ui.personalCellText kind='room'.
    Сетка колонок дней/слотов — НЕ копипаста: переиспользуется _nagruzka_day_columns(data).
    """
    teachers = data.get("teachers") or []
    if not teachers:
        return
    loads_by_id = {}
    for l in data.get("loads", []) or []:
        try:
            if l.get("id") is not None:
                loads_by_id[int(l["id"])] = l
        except Exception:
            pass
    tname_to_id = {}
    for t in teachers:
        n = str(t.get("name") or "").strip().lower()
        if n:
            tname_to_id.setdefault(n, int(t["id"]))
    tids = {int(t["id"]) for t in teachers}
    t_rooms = {}
    for k, v in (data.get("teacher_rooms") or {}).items():
        try:
            t_rooms[int(k)] = [int(x) for x in v]
        except Exception:
            pass
    room_names = {int(k): str(v or "") for k, v in (data.get("room_names") or {}).items()}
    own_map = {}
    for ls in data.get("lessons", []) or []:
        try:
            day = int(ls.get("day") or 0)
            slot = int(ls.get("slot") or 0)
        except Exception:
            continue
        if day < 1 or slot < 1:
            continue
        tid = _nagruzka_teacher_id(ls, loads_by_id, tname_to_id)
        rid = ls.get("room_id")
        rid = int(rid) if rid is not None else None
        row = {"room_id": rid, "room_name": str(ls.get("room_name") or "").strip(),
               "tid": tid, "surname": _rooms_surname(ls, loads_by_id)}
        if tid is not None and tid in tids:
            own_map.setdefault((tid, day, slot), []).append(row)
    occ_map = {}
    for ls in data.get("lessons", []) or []:
        try:
            day = int(ls.get("day") or 0)
            slot = int(ls.get("slot") or 0)
        except Exception:
            continue
        if day < 1 or slot < 1:
            continue
        rid = ls.get("room_id")
        rid = int(rid) if rid is not None else None
        if rid is None:
            continue
        row = {"room_id": rid, "room_name": str(ls.get("room_name") or "").strip(),
               "tid": _nagruzka_teacher_id(ls, loads_by_id, tname_to_id),
               "surname": _rooms_surname(ls, loads_by_id)}
        for t in teachers:
            t_id = int(t["id"])
            if rid in t_rooms.get(t_id, []):
                occ_map.setdefault((t_id, day, slot), []).append(row)

    def cell_text(t_id, day, slot):
        own = own_map.get((t_id, day, slot), [])
        own_in_own = [r for r in own if r["room_id"] is not None and r["room_id"] in t_rooms.get(t_id, [])]
        if own_in_own:
            return "+"
        if own:
            names = []
            seen = set()
            for r in own:
                n = r["room_name"]
                if n and n not in seen:
                    seen.add(n)
                    names.append(n)
            return " / ".join(names)
        occ_all = occ_map.get((t_id, day, slot), [])
        others = [r for r in occ_all if r["tid"] is not None and r["tid"] != t_id]
        surnames = []
        seen = set()
        for r in others:
            s = r["surname"]
            if s and s not in seen:
                seen.add(s)
                surnames.append(s)
        return " / ".join(surnames)

    cols = _nagruzka_day_columns(data)
    n_cols = len(cols)
    study_days = data.get("study_days") or list(DEFAULT_STUDY_DAYS)
    if not study_days:
        study_days = list(DEFAULT_STUDY_DAYS)
    day_count = len(study_days)
    grid_base = 3  # A=Учитель, B=Каб., сетка с C (3)

    # Э12: неделя двумя горизонтальными полосами — Пн-Вт-Ср сверху, Чт-Пт снизу ниже,
    # полный повтор двухъярусной шапки (в т.ч. «Каб.») и строк педагогов в каждой полосе.
    full_specs = [(i + 1, str(study_days[i])) for i in range(len(study_days))]
    top_specs = full_specs[:3]
    bottom_specs = full_specs[3:]

    def _fixed_b(t_id):
        return ", ".join(str(room_names.get(rid, rid)) for rid in t_rooms.get(t_id, []) if rid is not None)

    row = _personal_block(ws, teachers, cols, top_specs, 1, grid_base=grid_base,
                          cell_fn=cell_text, fixed_b_fn=_fixed_b)
    if bottom_specs:
        row += 1  # пустая строка-разделитель между полосами
        _personal_block(ws, teachers, cols, bottom_specs, row, grid_base=grid_base,
                        cell_fn=cell_text, fixed_b_fn=_fixed_b)

    # --- Оформление: узкие равные колонки слотов, «Учитель»/«Каб.» не сжимаются, без цвета ---
    # Э11: толстая рамка шапки и вертикальные разделители между днями рисуются внутри
    # _personal_block для каждой полосы (в т.ч. нижней) — Э11 и в нижнем блоке тоже.
    ws.column_dimensions["A"].width = 20
    ws.column_dimensions["B"].width = 8
    last_col = grid_base - 1 + len(top_specs) * n_cols
    for cc in range(grid_base, last_col + 1):
        ws.column_dimensions[get_column_letter(cc)].width = 3
    ws.freeze_panes = "C3"
    _apply_page_setup(ws)


class ExportMixin:
    """Кнопка «Экспорт в Excel»: сохраняет книгу рядом с файлом школы."""

    def _grid_display_name(self, grid_id=None) -> str:
        try:
            if grid_id is None:
                return str(self.get_school_info().get("active_grid_name") or "По умолчанию").strip()
            conn, sc = self._grids_conn() if hasattr(self, "_grids_conn") else (None, True)
            try:
                cur = conn.execute("SELECT name FROM grids WHERE id = ?", (int(grid_id),)).fetchone() if conn else None
                return (str(cur[0]).strip() if cur and str(cur[0]).strip() else "По умолчанию")
            finally:
                if not sc and conn: conn.close()
        except Exception:
            return "По умолчанию"

    def _export_suggested_filename(self, grid_id=None) -> str:
        """Имя файла по умолчанию: «Расписание_<имя школы> [Сетка <имя>].xlsx» (выбранной сетки)."""
        name = _school_name_of(self).strip() or "Школа"
        gn = self._grid_display_name(grid_id)
        base = f"Расписание_{sanitize_school_name(name)}"
        if gn: base += f" [Сетка {gn}]"
        return base + ".xlsx"

    def export_xlsx_file(self, grid_id=None) -> Dict[str, Any]:
        """Кнопка «Экспорт в Excel»: открывает системный диалог «Сохранить как» (pywebview),
        пользователь сам выбирает папку и имя файла (по умолчанию «Расписание_<имя школы>.xlsx»).

        Крайние случаи (Э9/Э13):
        - диалог закрыт без выбора (None/пусто) -> тихий выход, БЕЗ сообщений и ошибок
          (UI ничего не показывает, файл не создаётся);
        - файл занят (открыт в Excel, PermissionError/отказ в доступе) -> пользователю
          «Закройте файл в Excel и повторите экспорт», без traceback в UI;
        - любая другая ошибка -> в UI понятный текст с путём файла, в консоль полный traceback;
        - пустая школа / школа без уроков / класс без уроков -> файл создаётся без падения
          (ступень без классов — лист не создаётся; класс без уроков — пустые колонки);
        - повторный экспорт (в т.ч. поверх существующего файла) перезаписывает без дублей листов;
        - подтверждение перезаписи существующего файла даёт сам системный диалог;
        - запрещённые для файловой системы символы в имени школы заменяются на «-» (для
          подставляемого по умолчанию имени).
        Если окно pywebview недоступно (headless/тесты) — старое поведение: рядом с файлом школы.
        """
        if not getattr(self, "current_school_path", None):
            return {"ok": False, "error": "Файл школы не открыт"}
        path = None
        try:
            wnd = getattr(self, "_webview_window", None)
            if wnd is not None and hasattr(wnd, "create_file_dialog"):
                import webview

                result = wnd.create_file_dialog(
                    webview.FileDialog.SAVE,
                    save_filename=self._export_suggested_filename(grid_id),
                    file_types=("Excel (*.xlsx)", "All files (*.*)"),
                )
                if not result:
                    # диалог закрыт без выбора — тихо выйти, без сообщений и ошибок
                    return {"ok": False, "cancelled": True}
                first = result[0] if isinstance(result, (list, tuple)) else result
                chosen = str(first or "").strip()
                if not chosen:
                    return {"ok": False, "cancelled": True}
                path = Path(chosen)
            else:
                # окно pywebview недоступно (headless/тесты) — старое поведение
                path = default_export_path(self, grid_name=self._grid_display_name(grid_id))
                if path is None:
                    return {"ok": False, "error": "Не удалось определить путь экспорта"}
            saved = export_xlsx(self, path, grid_id)
            return {"ok": True, "path": str(saved)}
        except Exception as exc:
            # в консоль — полный traceback (для диагностики), в UI — вежливый текст без traceback
            traceback.print_exc()
            if _is_file_locked_error(exc):
                return {"ok": False, "error": "Закройте файл в Excel и повторите экспорт"}
            where = str(path) if path else "не определён"
            return {"ok": False, "error": f"Ошибка экспорта в Excel: {exc} (файл: {where})"}