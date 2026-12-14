window.__loadMarks = window.__loadMarks || []; window.__loadMarks.push('pair_mode_checks.js'); console.log('[LOAD] pair_mode_checks.js executed');
/**
 * Живая проверка одновременности половинок одной нагрузки в сетке.
 * Если половинки родительской нагрузки стоят в разных (day, slot) — жёлтое предупреждение «Уточнить».
 *
 * @param {Object} params
 * @param {Array<Object>} params.loads - все нагрузки класса [{ id, parent_load_id, subject_id, subject_name }]
 * @param {Array<Object>} params.placements - размещения класса [{ day, slot, load_id }]
 * @returns {Array<Object>} список предупреждений [{ level: 'warn', code, text, parent_load_id, subject_id, slots }]
 */
function evaluateSimultaneousHalvesWarnings({ loads = [], placements = [] }) {
  const warnings = [];
  const loadById = new Map();
  const halvesByParent = new Map();

  for (const l of loads) {
    if (l.id == null) continue;
    const id = Number(l.id);
    loadById.set(id, l);
    if (l.parent_load_id != null) {
      const pid = Number(l.parent_load_id);
      if (!halvesByParent.has(pid)) halvesByParent.set(pid, []);
      halvesByParent.get(pid).push(id);
    }
  }

  for (const [parentId, halfIds] of halvesByParent.entries()) {
    if (halfIds.length < 2) continue;
    const halfSet = new Set(halfIds);
    const parentObj = loadById.get(parentId) || {};
    const subjName = parentObj.subject_name || `Предмет #${parentObj.subject_id ?? ''}`;

    // Собираем по каждой половинке множество слотов вида "day::slot"
    const slotsByHalf = halfIds.map(hid => {
      const set = new Set();
      for (const p of placements) {
        if (p.load_id != null && Number(p.load_id) === hid) {
          set.add(`${String(p.day)}::${Number(p.slot)}`);
        }
      }
      return set;
    });

    // Объединение всех слотов, где встречается хотя бы одна половинка
    const unionSlots = new Set();
    for (const s of slotsByHalf) {
      for (const key of s) unionSlots.add(key);
    }

    // Проверяем: каждый слот, где есть хотя бы одна половинка, должен содержать все половинки
    const mismatchedKeys = [];
    for (const key of unionSlots) {
      const presentInAll = slotsByHalf.every(s => s.has(key));
      if (!presentInAll) {
        mismatchedKeys.push(key);
      }
    }

    if (mismatchedKeys.length > 0) {
      const parsedSlots = mismatchedKeys.map(k => {
        const [day, slot] = k.split('::');
        return { day, slot: Number(slot) };
      });
      warnings.push({
        level: 'warn',
        code: 'HALVES_NOT_SIMULTANEOUS',
        text: `Половины должны идти одновременно (${subjName})`,
        parent_load_id: parentId,
        half_load_ids: halfIds,
        subject_id: parentObj.subject_id ?? null,
        slots: parsedSlots
      });
    }
  }

  return warnings;
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = {
    ...(typeof evaluatePairModeWarnings === 'function' ? { evaluatePairModeWarnings } : {}),
    evaluateSimultaneousHalvesWarnings
  };
}
console.log('[LOAD] pair_mode_checks.js done');