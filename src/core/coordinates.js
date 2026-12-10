/**
 * Координаты чертежа (dp.builder_coordinates) — функциональный двойник референса.
 * 
 * Преобразует геометрические данные конструкции в координаты для отрисовки на чертеже.
 * Поддерживает:
 * - Внешний контур рамы
 * - Внутренние элементы (створки, импосты, заполнения)
 * - Размерные линии и выноски
 * - Маркеры элементов (ручки, петли)
 */

/**
 * @typedef {Object} DrawingCoordinates
 * @property {Object} frame — координаты рамы
 * @property {Array<Object>} panels — координаты панелей
 * @property {Array<Object>} mullions — координаты импостов
 * @property {Array<Object>} dimensions — размерные линии
 * @property {Array<Object>} markers — маркеры элементов
 */

/**
 * Вычислить координаты чертежа по геометрии изделия.
 * @param {Object} geom — результат computeGeometry
 * @param {Object} [opts]
 * @param {number} [opts.scale=0.35] — масштаб (px/mm)
 * @param {number} [opts.padding=40] — отступы
 * @param {boolean} [opts.showDimensions=true] — показывать размеры
 * @param {boolean} [opts.showMarkers=true] — показывать маркеры
 * @returns {DrawingCoordinates}
 */
export function computeDrawingCoordinates(geom, opts = {}) {
  const { scale = 0.35, padding = 40, showDimensions = true, showMarkers = true } = opts;
  
  const ox = padding;
  const oy = padding;
  const W = geom.outer.width;
  const H = geom.outer.height;
  
  // Рама
  const frame = {
    outer: {
      x: ox, y: oy,
      w: W * scale, h: H * scale,
    },
    inner: {
      x: ox + (W - geom.frame.innerWidth) / 2 * scale,
      y: oy + (H - geom.frame.innerHeight) / 2 * scale,
      w: geom.frame.innerWidth * scale,
      h: geom.frame.innerHeight * scale,
    },
  };
  
  // Панели
  const panels = geom.panels.map((p) => {
    // Вычисляем позицию панели внутри рамы
    // Упрощённо: используем row/col для сеточной раскладки
    const innerX = frame.inner.x;
    const innerY = frame.inner.y;
    
    // Для точного позиционирования нужны данные о раскладке
    // Пока используем упрощённый расчёт
    const px = innerX + (p.col - 1) * (p.sashWidth * scale + 40 * scale); // 40 = примерная ширина импоста
    const py = innerY + (p.row - 1) * (p.sashHeight * scale + 40 * scale);
    
    return {
      id: p.id,
      kind: p.kind,
      rect: {
        x: px, y: py,
        w: p.sashWidth * scale,
        h: p.sashHeight * scale,
      },
      glazing: {
        x: px + (p.sashWidth - p.glazingWidth) / 2 * scale,
        y: py + (p.sashHeight - p.glazingHeight) / 2 * scale,
        w: p.glazingWidth * scale,
        h: p.glazingHeight * scale,
      },
      isSash: p.isSash,
      hinge: p.hinge,
      opening: p.opening,
    };
  });
  
  // Импосты
  const mullions = geom.mullions.map((m) => ({
    id: m.id,
    orientation: m.orientation,
    line: {
      x1: ox + m.x * scale,
      y1: oy + m.y * scale,
      x2: m.orientation === 'vertical' 
        ? ox + m.x * scale 
        : ox + (m.x + m.length) * scale,
      y2: m.orientation === 'vertical' 
        ? oy + (m.y + m.length) * scale 
        : oy + m.y * scale,
    },
  }));
  
  // Размерные линии
  const dimensions = [];
  if (showDimensions) {
    // Горизонтальный размер (ширина)
    dimensions.push({
      type: 'horizontal',
      value: W,
      line: {
        x1: ox, y1: oy + H * scale + 18,
        x2: ox + W * scale, y2: oy + H * scale + 18,
      },
      label: {
        x: ox + W * scale / 2,
        y: oy + H * scale + 32,
      },
    });
    
    // Вертикальный размер (высота)
    dimensions.push({
      type: 'vertical',
      value: H,
      line: {
        x1: ox - 18, y1: oy,
        x2: ox - 18, y2: oy + H * scale,
      },
      label: {
        x: ox - 24,
        y: oy + H * scale / 2,
        rotate: -90,
      },
    });
  }
  
  // Маркеры (ручки, петли)
  const markers = [];
  if (showMarkers) {
    for (const p of panels) {
      if (p.isSash && p.opening !== 'none') {
        // Ручка
        const hinge = p.hinge ?? 'left';
        const handleX = hinge === 'left' 
          ? p.rect.x + p.rect.w - 8 * scale 
          : p.rect.x + 8 * scale;
        const handleY = p.rect.y + p.rect.h * 0.45;
        
        markers.push({
          type: 'handle',
          panelId: p.id,
          position: { x: handleX, y: handleY },
          mirror: hinge === 'right',
        });
        
        // Треугольник открывания
        const cx = p.rect.x + p.rect.w / 2;
        const cy = p.rect.y + p.rect.h / 2;
        const r = Math.min(p.rect.w, p.rect.h) * 0.42;
        
        let trianglePath;
        if (hinge === 'left') {
          trianglePath = `M ${p.rect.x + 4} ${p.rect.y + 4} L ${p.rect.x + r} ${cy} L ${p.rect.x + 4} ${p.rect.y + p.rect.h - 4}`;
        } else if (hinge === 'right') {
          trianglePath = `M ${p.rect.x + p.rect.w - 4} ${p.rect.y + 4} L ${p.rect.x + p.rect.w - r} ${cy} L ${p.rect.x + p.rect.w - 4} ${p.rect.y + p.rect.h - 4}`;
        }
        
        if (trianglePath) {
          markers.push({
            type: 'opening',
            panelId: p.id,
            path: trianglePath,
          });
        }
      }
    }
  }
  
  return { frame, panels, mullions, dimensions, markers };
}

/**
 * Преобразовать координаты чертежа в SVG-разметку.
 * @param {DrawingCoordinates} coords
 * @param {Object} [opts]
 * @returns {string} SVG-фрагмент
 */
export function coordinatesToSvg(coords, opts = {}) {
  const parts = [];
  
  // Рама
  parts.push(`<rect x="${coords.frame.outer.x}" y="${coords.frame.outer.y}" width="${coords.frame.outer.w.toFixed(2)}" height="${coords.frame.outer.h.toFixed(2)}" fill="#f4f7fb" stroke="#233348" stroke-width="2"/>`);
  parts.push(`<rect x="${coords.frame.inner.x.toFixed(2)}" y="${coords.frame.inner.y.toFixed(2)}" width="${coords.frame.inner.w.toFixed(2)}" height="${coords.frame.inner.h.toFixed(2)}" fill="#e8f0f9"/>`);
  
  // Панели
  for (const p of coords.panels) {
    const fill = p.isSash ? '#d6e6f7' : '#eef4fb';
    parts.push(`<rect x="${p.rect.x.toFixed(2)}" y="${p.rect.y.toFixed(2)}" width="${p.rect.w.toFixed(2)}" height="${p.rect.h.toFixed(2)}" fill="${fill}" stroke="#3d5871" stroke-width="1.2"/>`);
    parts.push(`<rect x="${p.glazing.x.toFixed(2)}" y="${p.glazing.y.toFixed(2)}" width="${p.glazing.w.toFixed(2)}" height="${p.glazing.h.toFixed(2)}" fill="#cfe3f7" stroke="#7fa3c4" stroke-width="0.8"/>`);
  }
  
  // Импосты
  for (const m of coords.mullions) {
    parts.push(`<line x1="${m.line.x1.toFixed(2)}" y1="${m.line.y1.toFixed(2)}" x2="${m.line.x2.toFixed(2)}" y2="${m.line.y2.toFixed(2)}" stroke="#233348" stroke-width="2"/>`);
  }
  
  // Размерные линии
  for (const d of coords.dimensions) {
    parts.push(`<line x1="${d.line.x1.toFixed(2)}" y1="${d.line.y1.toFixed(2)}" x2="${d.line.x2.toFixed(2)}" y2="${d.line.y2.toFixed(2)}" stroke="#8899aa" stroke-width="0.8"/>`);
    if (d.type === 'horizontal') {
      parts.push(`<text x="${d.label.x.toFixed(2)}" y="${d.label.y}" font-family="Arial, sans-serif" font-size="10" fill="#5a6b7d" text-anchor="middle">${d.value}</text>`);
    } else {
      parts.push(`<text x="${d.label.x}" y="${d.label.y.toFixed(2)}" font-family="Arial, sans-serif" font-size="10" fill="#5a6b7d" text-anchor="middle" transform="rotate(${d.label.rotate} ${d.label.x} ${d.label.y.toFixed(2)})">${d.value}</text>`);
    }
  }
  
  // Маркеры
  for (const m of coords.markers) {
    if (m.type === 'opening' && m.path) {
      parts.push(`<path d="${m.path}" fill="none" stroke="#1f6feb" stroke-width="1" stroke-dasharray="3 2"/>`);
    }
  }
  
  return parts.join('\n');
}
