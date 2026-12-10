/**
 * Парсер характеристик изделий (cat.characteristics).
 * 
 * Преобразует сырые данные из MDM в структурированный формат для построителя.
 * Функциональный двойник $p.brusnika.doc_production_content и связанных функций.
 * 
 * Вход: объект характеристики с полями coordinates[], constructions[], 
 *       specification[], glasses[], cnn_elmnts[]
 * Выход: структурированные данные (профили, стёкла, фурнитура, и т.д.)
 */

/**
 * @typedef {Object} ParsedCharacteristic
 * @property {string} ref
 * @property {string} name
 * @property {number} width — ширина изделия, мм
 * @property {number} height — высота изделия, мм
 * @property {number} area — площадь, м²
 * @property {number} weight — вес, кг
 * @property {Array<ParsedProfile>} profiles — профили
 * @property {Array<ParsedGlass>} glasses — стеклопакеты
 * @property {Array<ParsedHardware>} hardware — фурнитура
 * @property {Array<ParsedElement>} shtapiks — штапики
 * @property {Array<ParsedElement>} arms — армирование
 * @property {Array<Object>} constructions — конструкции
 * @property {string} [svg] — готовый SVG эскиз
 */

/**
 * @typedef {Object} ParsedProfile
 * @property {number} elm — номер элемента
 * @property {string} elmType — тип элемента (Рама, Створка, Импост, ...)
 * @property {string} nomRef — ref номенклатуры
 * @property {string} nomName — наименование
 * @property {string} clrRef — ref цвета
 * @property {number} len — длина, мм
 * @property {number} qty — количество
 * @property {string} orientation — ориентация (Вертикальная/Горизонтальная)
 * @property {string} pos — позиция (Лев/Прав/Верх/Низ)
 * @property {number} alp1 — угол реза 1
 * @property {number} alp2 — угол реза 2
 */

/**
 * @typedef {Object} ParsedGlass
 * @property {number} elm — номер элемента
 * @property {string} formula — формула стеклопакета
 * @property {number} width — ширина, мм
 * @property {number} height — высота, мм
 * @property {number} area — площадь, м²
 * @property {number} thickness — толщина, мм
 * @property {boolean} isSandwich — сэндвич-панель
 */

/**
 * Разобрать характеристику изделия.
 * @param {Object} char — объект cat.characteristics с вложенными массивами
 * @param {Map} [nomMap] — кэш номенклатуры (ref → {name, article, elm_type})
 * @returns {ParsedCharacteristic}
 */
export function parseCharacteristic(char, nomMap = null) {
  const coords = char.coordinates || [];
  const specs = char.specification || [];
  const glasses = char.glasses || [];
  const constructions = char.constructions || [];
  
  // Определяем габариты из первой конструкции
  const mainCnstr = constructions.find(c => c.cnstr === 1) || constructions[0] || {};
  const width = mainCnstr.x || char.x || 0;
  const height = mainCnstr.y || char.y || 0;
  const area = char.s || (width * height / 1e6);
  
  // Группируем спецификацию по элементам
  const specByElm = new Map();
  for (const spec of specs) {
    if (!specByElm.has(spec.elm)) specByElm.set(spec.elm, []);
    specByElm.get(spec.elm).push(spec);
  }
  
  // Извлекаем профили
  const profiles = [];
  const shtapiks = [];
  const arms = [];
  
  for (const coord of coords) {
    const elmSpecs = specByElm.get(coord.elm) || [];
    
    for (const spec of elmSpecs) {
      const nomInfo = nomMap?.get(spec.nom) || {};
      const elmType = coord.elm_type || nomInfo.elm_type || '';
      
      const element = {
        elm: coord.elm,
        elmType,
        nomRef: spec.nom,
        nomName: nomInfo.name || '',
        clrRef: spec.clr || coord.clr || '',
        len: Math.round((spec.len || 0) * 1000), // м → мм
        qty: spec.qty || 1,
        orientation: coord.orientation || '',
        pos: coord.pos || '',
        alp1: spec.alp1 || 0,
        alp2: spec.alp2 || 0,
        width: spec.width ? Math.round(spec.width * 1000) : 0,
      };
      
      // Классифицируем по типу
      if (elmType === 'Штапик') {
        shtapiks.push(element);
      } else if (nomInfo.grouping === 'Армирование' || elmType === 'Армирование') {
        arms.push(element);
      } else if (['Рама', 'Створка', 'Импост', 'Штульп', 'Порог', 'Соединитель', 'Добор', 'Размер'].includes(elmType)) {
        profiles.push(element);
      }
    }
  }
  
  // Извлекаем стеклопакеты
  const parsedGlasses = [];
  for (const glass of glasses) {
    const coord = coords.find(c => c.elm === glass.elm);
    const w = glass.width || (coord ? Math.abs((coord.x2 || 0) - (coord.x1 || 0)) : 0);
    const h = glass.height || (coord ? Math.abs((coord.y2 || 0) - (coord.y1 || 0)) : 0);
    
    parsedGlasses.push({
      elm: glass.elm,
      formula: glass.formula || '',
      width: Math.round(w),
      height: Math.round(h),
      area: glass.s || (w * h / 1e6),
      thickness: glass.thickness || 0,
      isSandwich: glass.is_sandwich || false,
      clrRef: coord?.clr || '',
      insetRef: coord?.inset || '',
    });
  }
  
  // Извлекаем фурнитуру из конструкций
  const hardware = [];
  for (const cnstr of constructions) {
    if (cnstr.furn && cnstr.furn !== '00000000-0000-0000-0000-000000000000') {
      hardware.push({
        cnstr: cnstr.cnstr,
        furnRef: cnstr.furn,
        kind: cnstr.kind || 0,
      });
    }
  }
  
  return {
    ref: char.ref,
    name: char.name || '',
    width,
    height,
    area: Number(area.toFixed(4)),
    weight: char.weight || 0,
    profiles,
    glasses: parsedGlasses,
    hardware,
    shtapiks,
    arms,
    constructions,
    svg: char.svg || null,
    sysRef: char.sys || null,
    ownerRef: char.owner || null,
  };
}

/**
 * Сводная информация по характеристике (для UI).
 * @param {ParsedCharacteristic} parsed
 */
export function characteristicSummary(parsed) {
  return {
    ref: parsed.ref,
    name: parsed.name,
    dimensions: `${parsed.width}×${parsed.height} мм`,
    area: `${parsed.area} м²`,
    weight: `${parsed.weight} кг`,
    profilesCount: parsed.profiles.length,
    glassesCount: parsed.glasses.length,
    hasSvg: !!parsed.svg,
  };
}

/**
 * Загрузить характеристику с полными данными через API.
 * @param {string} baseUrl
 * @param {string} cookie
 * @param {string} ref
 * @returns {Promise<ParsedCharacteristic|null>}
 */
export async function fetchAndParseCharacteristic(baseUrl, cookie, ref) {
  try {
    const res = await fetch(`${baseUrl}/api/characteristics/${encodeURIComponent(ref)}`, {
      headers: { cookie },
    });
    if (!res.ok) return null;
    const data = await res.json();
    if (!data.ok || !data.characteristic) return null;
    return parseCharacteristic(data.characteristic);
  } catch {
    return null;
  }
}
