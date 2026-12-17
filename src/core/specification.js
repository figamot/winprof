/**
 * Спецификация: материалы, работы и стоимость.
 *
 * Вход — геометрия изделия и каталоги (профили, фурнитура, заполнения).
 * Выход — строки спецификации в целых копейках + итоги + проверки.
 */

import { multiply, sumCents, applyPercent, roundToStep } from './money.js';

/**
 * @typedef {object} Catalog
 * @property {Record<string, {id: string, name: string, pricePerMeter: number, weightPerMeter: number, article?: string}>} profiles — цены в копейках за метр
 * @property {Record<string, {id: string, name: string, pricePerItem: number, maxSashWidth?: number, maxSashHeight?: number, maxSashWeight?: number}>} hardware
 * @property {Record<string, {id: string, name: string, pricePerM2: number, weightPerM2: number}>} glazing
 */

/**
 * Подобрать комплект фурнитуры по размеру и весу створки.
 * Правило: минимальный подходящий комплект по возрастанию цены.
 */
export function pickHardware(panels, catalog, fixedHardwareId = null) {
  const kits = Object.values(catalog.hardware).filter((h) => h.pricePerItem !== undefined);
  const result = [];
  const problems = [];

  // Фурнитура, заданная в шаблоне изделия, имеет приоритет над автоподбором:
  // в референсе она указана явно в constructions[].furn.
  const fixed = fixedHardwareId ? catalog.hardware[fixedHardwareId] : null;

  for (const panel of panels.filter((p) => p.isSash)) {
    const weight = estimateSashWeight(panel, catalog);
    if (fixed) {
      result.push({ panel: panel.id, hardware: fixed, qty: 1, weight });
      continue;
    }
    const candidates = kits.filter((h) => {
      const okW = !h.maxSashWidth || panel.sashWidth <= h.maxSashWidth;
      const okH = !h.maxSashHeight || panel.sashHeight <= h.maxSashHeight;
      const okM = !h.maxSashWeight || weight <= h.maxSashWeight;
      return okW && okH && okM;
    });
    if (candidates.length === 0) {
      problems.push({
        code: 'hardware_not_found',
        panel: panel.id,
        message: `Нет фурнитуры для створки ${panel.sashWidth}×${panel.sashHeight} мм, вес ≈ ${weight.toFixed(2)} кг`,
      });
      result.push({ panel: panel.id, hardware: null, qty: 1, weight });
      continue;
    }
    candidates.sort((a, b) => a.pricePerItem - b.pricePerItem);
    result.push({ panel: panel.id, hardware: candidates[0], qty: 1, weight });
  }
  return { kits: result, problems };
}

/**
 * Комплект фурнитуры строго по ссылке из схемы — без автоподбора.
 *
 * Нужен, когда схема конструктора известна: состав фурнитуры в ней задан
 * явно, а «ничего не задано» — это осознанный выбор пользователя, а не
 * повод подставить первый подходящий комплект. Без ссылки строк фурнитуры
 * не будет вовсе, и спецификация сойдётся с чертежом («Без фурнитуры»).
 *
 * @param {object[]} panels
 * @param {object} catalog
 * @param {string|null} fixedHardwareId
 * @returns {{kits: object[], problems: object[]}}
 */
export function pickExplicitHardware(panels, catalog, fixedHardwareId = null) {
  const fixed = fixedHardwareId ? catalog.hardware[fixedHardwareId] : null;
  if (!fixed) return { kits: [], problems: [] };
  const kits = [];
  for (const panel of panels.filter((p) => p.isSash)) {
    kits.push({ panel: panel.id, hardware: fixed, qty: 1, weight: estimateSashWeight(panel, catalog) });
  }
  return { kits, problems: [] };
}

/** Оценка веса створки: профиль по периметру + заполнение */
export function estimateSashWeight(panel, catalog) {
  const glazing = catalog.glazing[panel.glazingType] ?? null;
  const glazingWeight = glazing ? glazing.weightPerM2 * panel.glazingAreaM2 : 0;
  const profileDensity = 1.6; // кг/м погонный, разумная оценка для ПВХ
  const profileMeters = (2 * (panel.sashWidth + panel.sashHeight)) / 1000;
  return glazingWeight + profileMeters * profileDensity;
}

/**
 * Построить спецификацию.
 *
 * @param {object} geom — результат computeGeometry
 * @param {Catalog} catalog
 * @param {object} [opts]
 * @param {Record<string, string>} [opts.glazingByPanel] — panelId → glazingType (по умолчанию 'std-2')
 * @param {Record<string, string>} [opts.profileByPart] — 'frame'|'sash'|'mullion'|'bead' → профиль
 * @param {object} [opts.pricing] — { discountPercent, markupPercent, priceGroupMultiplier, roundingStepCents }
 */
export function buildSpecification(geom, catalog, opts = {}) {
  const lines = [];
  const warnings = [];
  const glazingByPanel = opts.glazingByPanel ?? {};
  // Реальные UUID материалов из координат шаблона MDM (приоритетный источник).
  // В референсе каждый профиль ссылается на cat_nom через поле nom.
  const materialByPart = opts.materialByPart ?? {};
  const profileIds = {
    frame: materialByPart.frame ?? opts.profileByPart?.frame ?? 'frame',
    sash: materialByPart.sash ?? opts.profileByPart?.sash ?? 'sash',
    mullion: materialByPart.mullion ?? opts.profileByPart?.mullion ?? 'mullion',
    bead: materialByPart.bead ?? opts.profileByPart?.bead ?? 'bead',
  };

  // Артикул поставщика по умолчанию пуст: он есть только у строк, чей материал
  // пришёл из номенклатуры с заполненной характеристикой. Строки без него
  // (доборы, ручки, спецификации профилей) остаются с пустым значением, а не
  // с унаследованным от соседней строки.
  const push = (line) => lines.push({
    articleSupplier: '',
    ...line,
    sum: multiply(line.unitPrice, line.qty),
  });

  // 1. Рама
  // Периметр может стать нулевым, если всё элементы рамы удалены с чертежа:
  // строка без материала в спецификации не нужна.
  const frameProfile = pick(catalog, 'profiles', profileIds.frame, warnings, 'frame');
  if (frameProfile && geom.frame.perimeter > 0) {
    push({
      kind: 'profile', article: frameProfile.article, articleSupplier: frameProfile.articleSupplier || '', name: frameProfile.name,
      unit: 'м', qty: geom.frame.perimeter / 1000, unitPrice: frameProfile.pricePerMeter,
      note: 'рама по периметру',
    });
  }

  // 2. Створки
  const sashPanels = geom.panels.filter((p) => p.isSash);
  if (sashPanels.length) {
    const sashProfile = pick(catalog, 'profiles', profileIds.sash, warnings, 'sash');
    const totalPerimeter = sashPanels.reduce(
      (s, p) => s + (p.sashProfileMm ?? 2 * (p.sashWidth + p.sashHeight)), 0);
    if (sashProfile && totalPerimeter > 0) {
      // Расход профиля створок — сумма длин их четырёх деталей по срезу.
      // Отдельная формула 2×(w+h) осталась запасным вариантом: она верна
      // только для стыка на ус, а при прямом угле короткие детали короче
      // на две ширины профиля.
      push({
        kind: 'profile', article: sashProfile.article, articleSupplier: sashProfile.articleSupplier || '', name: sashProfile.name,
        unit: 'м', qty: totalPerimeter / 1000, unitPrice: sashProfile.pricePerMeter,
        note: `створки: ${sashPanels.length} шт`,
      });
    }
  }

  // 3. Импосты
  if (geom.mullions.length) {
    const mullionProfile = pick(catalog, 'profiles', profileIds.mullion, warnings, 'mullion');
    if (mullionProfile) {
      const total = geom.mullions.reduce((s, m) => s + m.length, 0);
      push({
        kind: 'profile', article: mullionProfile.article, articleSupplier: mullionProfile.articleSupplier || '', name: mullionProfile.name,
        unit: 'м', qty: total / 1000, unitPrice: mullionProfile.pricePerMeter,
        note: `импосты: ${geom.mullions.length} шт`,
      });
    }
  }

  // 4. Штапик по всем заполнениям
  const beadProfile = catalog.profiles[profileIds.bead];
  if (beadProfile) {
    // Если сервер посчитал фактические полосы штапика, берём их: иначе
    // удаление отдельного штапика не уменьшило бы его материал.
    const totalBead = Number.isFinite(geom.bead?.lenMm)
      ? geom.bead.lenMm
      : geom.panels.reduce((s, p) => s + 2 * (p.glazingWidth + p.glazingHeight), 0);
    // Штапик мог быть снят с чертежа целиком — тогда материала нет.
    if (totalBead > 0) {
      push({
        kind: 'profile', article: beadProfile.article, articleSupplier: beadProfile.articleSupplier || '', name: beadProfile.name,
        unit: 'м', qty: totalBead / 1000, unitPrice: beadProfile.pricePerMeter,
        note: 'штапик по заполнениям',
      });
    }
  } else {
    warnings.push({ code: 'bead_profile_missing', message: `Профиль штапика "${profileIds.bead}" не найден в каталоге` });
  }

  // 5. Заполнения
  for (const panel of geom.panels) {
    // Стекло удалено с чертежа — заполнения у этой полости нет.
    if (!(panel.glazingAreaM2 > 0)) continue;
    const gid = glazingByPanel[panel.id] ?? 'std-2';
    const glazing = catalog.glazing[gid];
    if (!glazing) {
      warnings.push({ code: 'glazing_missing', panel: panel.id, message: `Заполнение "${gid}" не найдено` });
      continue;
    }
    push({
      kind: 'glazing', article: glazing.article, articleSupplier: glazing.articleSupplier || '', name: glazing.name,
      unit: 'м²', qty: round3(panel.glazingAreaM2), unitPrice: glazing.pricePerM2,
      // Размеры — в целых миллиметрах: в раскройной ведомости дробные
      // «932.268×2437» читать нельзя, а станок всё равно режет по целым.
      note: `${Math.round(panel.glazingWidth)}×${Math.round(panel.glazingHeight)} мм, ${panel.id}`,
      meta: {
        panel: panel.id,
        width: Math.round(panel.glazingWidth),
        height: Math.round(panel.glazingHeight),
      },
    });
  }

  // 6. Фурнитура — из шаблона (constructions[].furn), без автоподбора
  //
  // Автоподбор (`pickHardware` без явной ссылки) остаётся только для схем,
  // собранных без конструктора: там панели приходят готовым списком и
  // задавать фурнитуру негде. Если же схема конструктора известна и ни одна
  // створка фурнитурой не оснащена, подбирать её нельзя: пользователь снял
  // комплект сознательно, и чертёж пишет такую створку «Без фурнитуры».
  // Иначе в спецификации висела строка комплекта, которого на чертеже нет.
  const panelsWithGlazing = geom.panels.map((p) => ({ ...p, glazingType: glazingByPanel[p.id] ?? 'std-2' }));
  const hw = opts.hardwareFromSchema
    ? pickExplicitHardware(panelsWithGlazing, catalog, opts.hardwareId ?? null)
    : pickHardware(panelsWithGlazing, catalog, opts.hardwareId ?? null);
  for (const kit of hw.kits) {
    if (!kit.hardware) continue;
    // Панель нужна, чтобы развернуть комплект в состав деталей: набор
    // фурнитуры выбирает варианты по габаритам створки и её весу. Без этих
    // данных строка осталась бы одной позицией «комплект».
    const panel = panelsWithGlazing.find((p) => p.id === kit.panel) ?? null;
    push({
      kind: 'hardware', article: kit.hardware.article, articleSupplier: kit.hardware.articleSupplier || '', name: kit.hardware.name,
      unit: 'компл', qty: kit.qty, unitPrice: kit.hardware.pricePerItem,
      note: `створка ${kit.panel}, вес ≈ ${kit.weight.toFixed(1)} кг`,
      meta: {
        hardwareId: kit.hardware.id,
        panelId: kit.panel,
        sashWidth: panel?.sashWidth ?? null,
        sashHeight: panel?.sashHeight ?? null,
        weight: kit.weight,
      },
    });
    // В референсе у комплектов фурнитуры нет ни цены, ни состава, поэтому
    // строка может оказаться нулевой. Это не ошибка расчёта — предупреждаем.
    if (!kit.hardware.pricePerItem) {
      warnings.push({
        code: 'price_missing',
        part: 'hardware',
        message: `Цена фурнитуры «${kit.hardware.name}» не задана в справочнике`,
      });
    }
  }
  warnings.push(...hw.problems);

  // 7. Приставные профили: добор, эркер, соединитель рам.
  // Крепятся к стороне рамы, длина равна длине стороны, поэтому считаются
  // погонными метрами — как обычные профили. Накладка эркера приходит сюда же
  // отдельной позицией: это другой материал.
  for (const a of opts.attachments ?? []) {
    push({
      kind: 'attach',
      article: a.article || '',
      articleSupplier: a.articleSupplier || '',
      name: a.name,
      unit: 'м',
      qty: round3((a.lenMm || 0) / 1000),
      unitPrice: a.priceCents ?? 0,
      note: a.height
        ? `${a.elmType} ${a.height} мм, сторона «${a.side}»`
        : `${a.elmType}, сторона «${a.side}»`,
    });
  }

  // 8. Ручки — отдельная деталь от фурнитуры: фурнитура даёт механизм
  // (петли, запоры, приводы), ручка — то, что видно на эскизе и что заказывают
  // отдельной позицией. Считаем по моделям: одна строка на модель, количество —
  // сколько створок этой моделью оснащено.
  for (const h of opts.handles ?? []) {
    push({
      kind: 'handle',
      article: h.article || '',
      articleSupplier: h.articleSupplier || '',
      name: h.name,
      unit: 'шт',
      qty: h.qty ?? 1,
      unitPrice: h.priceCents ?? 0,
      note: h.note || (h.sashes?.length ? `створки: ${h.sashes.join(', ')}` : ''),
    });
    // У элементов визуализации (откуда берутся модели ручек) цены нет —
    // это справочник оформления, а не номенклатура. Предупреждаем, чтобы
    // нулевая строка не выглядела ошибкой расчёта.
    if (!h.priceCents) {
      warnings.push({
        code: 'price_missing',
        part: 'handle',
        message: `Цена ручки «${h.name}» не задана в базе`,
      });
    }
  }

  // 8. Спецификации профилей: сопутствующие материалы, привязанные к
  // конкретному профилю (уплотнитель по длине, крепёж с шагом, заглушки).
  // Считаются в момент расчёта изделия, потому что количество зависит от
  // длины профиля, а она меняется вместе с габаритом окна.
  for (const extra of opts.profileSpecs ?? []) {
    if (!(extra.qty > 0)) continue;
    push({
      kind: extra.kind || 'profile-extra',
      article: extra.article || '',
      articleSupplier: extra.articleSupplier || '',
      name: extra.name,
      unit: extra.unit || 'шт',
      qty: extra.qty,
      unitPrice: extra.unitPrice ?? 0,
      note: extra.note || '',
    });
  }

  // 9. Стоимость
  const subtotal = sumCents(lines.map((l) => l.sum));
  const pricing = {
    discountPercent: opts.pricing?.discountPercent ?? 0,
    markupPercent: opts.pricing?.markupPercent ?? 0,
    priceGroupMultiplier: opts.pricing?.priceGroupMultiplier ?? 1,
    roundingStepCents: opts.pricing?.roundingStepCents ?? 0,
  };

  let total = Math.round(subtotal * pricing.priceGroupMultiplier);
  total = applyPercent(total, pricing.markupPercent);
  total = applyPercent(total, -pricing.discountPercent);
  if (pricing.roundingStepCents > 0) total = roundToStep(total, pricing.roundingStepCents);

  const glazingArea = geom.panels.reduce((s, p) => s + p.glazingAreaM2, 0);

  return {
    lines,
    subtotal,
    total,
    pricing,
    totals: {
      glazingAreaM2: round2(glazingArea),
      // Площадь изделия — до трёх знаков после запятой. Габарит в мм целый,
      // поэтому произведение делится на 1e6 точно; округляем уже результат,
      // чтобы в заказе не было длинных дробей вроде 2.2496.
      productAreaM2: round3((geom.outer.width * geom.outer.height) / 1e6),
      panels: geom.panels.length,
      sashes: geom.panels.filter((p) => p.isSash).length,
    },
    warnings,
  };
}

function pick(catalog, group, id, warnings, part) {
  const item = catalog[group]?.[id];
  if (!item) {
    warnings.push({ code: 'catalog_missing', part, message: `Профиль "${id}" (${part}) не найден` });
    return null;
  }
  return item;
}

const round2 = (v) => Math.round(v * 100) / 100;
const round3 = (v) => Math.round(v * 1000) / 1000;
