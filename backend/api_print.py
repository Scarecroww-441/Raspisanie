"""Сокращения предметов для экспорта в Excel (бывший модуль «Печать», П6.1).

П-2: раздел «Печать» вырезан по решению Влада (печать/PDF не нужны — главный и
достаточный экспорт это Excel). От модуля осталась единственная точка правды
словаря сокращений предметов (PRINT_SUBJECT_SHORT / print_subject_short), которую
импортирует backend/export_xlsx.py — экспорт НЕ трогаем. Методы печати удалены;
api.py больше не подключает модуль к Backend.
"""

from __future__ import annotations

import re
from typing import Dict


# Э2: единая функция сокращения предметов для экспорта в Excel — единственная точка
# правды словаря сокращений на Python. export_xlsx импортирует `print_subject_short`,
# НЕ копируя словарь.
PRINT_SUBJECT_SHORT: Dict[str, str] = {
    "математика": "Матема.", "русский язык": "Рус.яз.", "русский": "Рус.яз.",
    "английский язык": "Анг.яз.", "английский": "Анг.яз.", "англ. яз.": "Анг.яз.",
    "физкультура": "Физ-ра", "физическая культура": "Физ-ра",
    "литература": "Литер.", "биология": "Биол.", "география": "Геогр.",
    "информатика": "Информ.", "обществознание": "Обществ.", "история": "История",
}

_ABBREV_RE = re.compile(r"^[А-ЯЁA-Z0-9]+$")


def print_subject_short(name: object) -> str:
    """Сократить предмет: словарь → аббревиатура/короткое как есть → первые 7 + точка."""
    raw = str(name or "").strip()
    if not raw:
        return "Урок"
    low = raw.lower()
    if low in PRINT_SUBJECT_SHORT:
        return PRINT_SUBJECT_SHORT[low]
    if len(raw) <= 8 and _ABBREV_RE.match(raw):
        return raw
    if len(raw) > 7:
        return raw[:7] + "."
    return raw