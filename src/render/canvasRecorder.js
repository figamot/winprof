/**
 * Рекордер Canvas2D: подменяет ctx у drawSchema и складывает вызовы в список
 * команд в координатах холста.
 *
 * Зачем: эскиз в PDF должен быть ТЕМ ЖЕ эскизом, что в конструкторе. Второй
 * рисователь «похоже, но проще» неизбежно разошёлся бы с конструктором —
 * поэтому мы запускаем настоящий drawSchema, подсунув ему объект с тем же
 * набором методов, что у CanvasRenderingContext2D. Рекордер применяет
 * трансформации (save/restore/translate/scale/rotate) и складывает уже
 * готовые координаты, чтобы потребители (PDF, SVG) остались простыми.
 *
 * Поддержан ровно тот набор методов, который использует schemaRender.js.
 * Неизвестный метод бросает ошибку: лучше узнать о расхождении сразу, чем
 * получить эскиз без части деталей.
 */

const DEG = Math.PI / 180;

/** Умножение матриц canvas: m1 ∘ m2 (сначала m2, потом m1). */
function mul(m1, m2) {
  const [a1, b1, c1, d1, e1, f1] = m1;
  const [a2, b2, c2, d2, e2, f2] = m2;
  return [
    a1 * a2 + c1 * b2,
    b1 * a2 + d1 * b2,
    a1 * c2 + c1 * d2,
    b1 * c2 + d1 * d2,
    a1 * e2 + c1 * f2 + e1,
    b1 * e2 + d1 * f2 + f1,
  ];
}

/** Применить матрицу к точке. */
function apply(m, x, y) {
  return [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]];
}

/** Разобрать CSS-цвет в {r,g,b,a}. Понимает #rgb, #rrggbb, rgb(), rgba(), имя. */
export function parseColor(css) {
  const s = String(css ?? '').trim().toLowerCase();
  if (!s || s === 'none' || s === 'transparent') return { r: 0, g: 0, b: 0, a: 0 };
  if (s[0] === '#') {
    let h = s.slice(1);
    if (h.length === 3) h = h.split('').map((ch) => ch + ch).join('');
    if (h.length === 6) {
      return {
        r: parseInt(h.slice(0, 2), 16),
        g: parseInt(h.slice(2, 4), 16),
        b: parseInt(h.slice(4, 6), 16),
        a: 1,
      };
    }
    return { r: 0, g: 0, b: 0, a: 1 };
  }
  const m = /^rgba?\(([^)]+)\)$/.exec(s);
  if (m) {
    const p = m[1].split(',').map((v) => parseFloat(v.trim()));
    return { r: p[0] || 0, g: p[1] || 0, b: p[2] || 0, a: p.length > 3 ? (Number.isFinite(p[3]) ? p[3] : 1) : 1 };
  }
  const NAMED = {
    black: [0, 0, 0], white: [255, 255, 255], red: [255, 0, 0], green: [0, 128, 0],
    blue: [0, 0, 255], gray: [128, 128, 128], grey: [128, 128, 128],
  };
  const n = NAMED[s];
  if (n) return { r: n[0], g: n[1], b: n[2], a: 1 };
  return { r: 0, g: 0, b: 0, a: 1 };
}

/** Смешать цвет с белым: alpha-приближение для PDF (там нет прозрачности слоёв). */
export function flattenOnWhite(c) {
  const k = c.a >= 1 ? 0 : 1 - Math.max(0, c.a);
  return {
    r: Math.round(c.r * (1 - k) + 255 * k),
    g: Math.round(c.g * (1 - k) + 255 * k),
    b: Math.round(c.b * (1 - k) + 255 * k),
    a: 1,
  };
}

/** Разобрать строку шрифта canvas («bold 12px Arial») в размер и насыщенность. */
function parseFont(font) {
  const s = String(font ?? '10px sans-serif');
  const sizeM = /(\d+(?:\.\d+)?)px/.exec(s);
  return {
    size: sizeM ? Number(sizeM[1]) : 10,
    weight: /\bbold\b|\b[6-9]00\b/.test(s) ? 'bold' : 'normal',
  };
}

/** Дуга canvas → набор отрезков в локальных координатах. */
function arcToPolyline(cx, cy, r, a0, a1, ccw) {
  let span = a1 - a0;
  if (ccw) {
    if (span > 0) span -= Math.PI * 2;
  } else if (span < 0) span += Math.PI * 2;
  // Шаг ~6°: на эскизе радиусы небольшие, изломов не видно.
  const steps = Math.max(2, Math.ceil(Math.abs(span) / (6 * DEG)));
  const pts = [];
  for (let i = 0; i <= steps; i += 1) {
    const a = a0 + (span * i) / steps;
    pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  return pts;
}

/** Градиент: запоминаем концы и остановки в координатах холста. */
class LinearGradient {
  constructor(x0, y0, x1, y1, m) {
    this.kind = 'linear-gradient';
    this.x0 = x0; this.y0 = y0; this.x1 = x1; this.y1 = y1;
    this.stops = [];
    this._m = m;
  }

  addColorStop(offset, color) {
    this.stops.push({ offset: Number(offset) || 0, color: parseColor(color) });
  }
}

export class CanvasRecorder {
  /**
   * @param {object} [opts]
   * @param {(text: string, sizePx: number, weight: string) => number} [opts.measure]
   *   ширина строки в px — нужна для measureText и выравнивания текста
   */
  constructor(opts = {}) {
    this.commands = [];
    this._m = [1, 0, 0, 1, 0, 0];
    this._stack = [];
    this._measure = opts.measure ?? ((t, size) => String(t).length * size * 0.55);

    // Состояние рисования (как у настоящего ctx)
    this.fillStyle = '#000000';
    this.strokeStyle = '#000000';
    this.lineWidth = 1;
    this.lineCap = 'butt';
    this.lineJoin = 'miter';
    this.miterLimit = 10;
    this.font = '10px sans-serif';
    this.textAlign = 'start';
    this.textBaseline = 'alphabetic';
    this.globalAlpha = 1;
    this.globalCompositeOperation = 'source-over';
    this.shadowBlur = 0;
    this.shadowColor = 'rgba(0,0,0,0)';
    this.shadowOffsetX = 0;
    this.shadowOffsetY = 0;
    this._dash = [];

    // Текущий путь: подпути из точек в координатах холста
    this._path = [];
    this._current = null;
    this._started = false;
  }

  // ─── Состояние ───
  /**
   * Сохранить состояние.
   *
   * Важно: save/restore пишутся в команды, а не только во внутренний стек.
   * Без этого нельзя восстановить КЛИП: drawSchema обрезает волокна дерева
   * через ctx.clip() внутри save/restore, и если границу не передать
   * потребителю, первый клип действовал бы до конца страницы и обрезал весь
   * остальной чертёж — именно из-за этого в PDF пропадала заливка профилей.
   */
  save() {
    this._stack.push({
      m: this._m.slice(),
      fillStyle: this.fillStyle,
      strokeStyle: this.strokeStyle,
      lineWidth: this.lineWidth,
      lineCap: this.lineCap,
      lineJoin: this.lineJoin,
      font: this.font,
      textAlign: this.textAlign,
      textBaseline: this.textBaseline,
      globalAlpha: this.globalAlpha,
      dash: this._dash.slice(),
      shadowBlur: this.shadowBlur,
      shadowColor: this.shadowColor,
    });
    this.commands.push({ t: 'save' });
  }

  restore() {
    const s = this._stack.pop();
    if (!s) return;
    this._m = s.m;
    this.fillStyle = s.fillStyle;
    this.strokeStyle = s.strokeStyle;
    this.lineWidth = s.lineWidth;
    this.lineCap = s.lineCap;
    this.lineJoin = s.lineJoin;
    this.font = s.font;
    this.textAlign = s.textAlign;
    this.textBaseline = s.textBaseline;
    this.globalAlpha = s.globalAlpha;
    this._dash = s.dash;
    this.shadowBlur = s.shadowBlur;
    this.shadowColor = s.shadowColor;
    this.commands.push({ t: 'restore' });
  }

  translate(x, y) { this._m = mul(this._m, [1, 0, 0, 1, x, y]); }

  scale(sx, sy) { this._m = mul(this._m, [sx, 0, 0, sy, 0, 0]); }

  rotate(angle) {
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    this._m = mul(this._m, [c, s, -s, c, 0, 0]);
  }

  transform(a, b, c, d, e, f) { this._m = mul(this._m, [a, b, c, d, e, f]); }

  setTransform(a, b, c, d, e, f) { this._m = [a, b, c, d, e, f]; }

  resetTransform() { this._m = [1, 0, 0, 1, 0, 0]; }

  setLineDash(arr) { this._dash = Array.isArray(arr) ? arr.slice() : []; }

  getLineDash() { return this._dash.slice(); }

  createLinearGradient(x0, y0, x1, y1) {
    return new LinearGradient(x0, y0, x1, y1, this._m.slice());
  }

  // ─── Пути ───
  beginPath() { this._path = []; this._current = null; this._started = false; }

  moveTo(x, y) {
    this._current = [apply(this._m, x, y)];
    this._path.push(this._current);
    this._started = true;
  }

  lineTo(x, y) {
    if (!this._started) return this.moveTo(x, y);
    this._current.push(apply(this._m, x, y));
  }

  closePath() {
    if (this._current && this._current.length) this._current.closed = true;
  }

  rect(x, y, w, h) {
    const pts = [
      apply(this._m, x, y),
      apply(this._m, x + w, y),
      apply(this._m, x + w, y + h),
      apply(this._m, x, y + h),
    ];
    pts.closed = true;
    this._path.push(pts);
    this._current = pts;
    this._started = true;
  }

  arc(cx, cy, r, a0, a1, ccw = false) {
    const pts = arcToPolyline(cx, cy, r, a0, a1, ccw).map(([x, y]) => apply(this._m, x, y));
    if (!this._current || !this._started) {
      this._current = pts;
      this._path.push(this._current);
      this._started = true;
    } else {
      this._current.push(...pts);
    }
  }

  /** Радиусы/углы не нужны для эскиза: используется только для скруглений. */
  arcTo(x1, y1, x2, y2, r) {
    const pts = [apply(this._m, x1, y1), apply(this._m, x2, y2)];
    if (!this._current || !this._started) { this._current = pts; this._path.push(this._current); this._started = true; }
    else this._current.push(...pts);
  }

  // ─── Рисование ───
  /**
   * Путь для заливки/обводки.
   *
   * Canvas2D допускает `fill()` — по текущему пути — и `fill(path)` — по
   * внешнему Path2D. Движок конструктора вторым способом рисует ручку из базы
   * визуализации (`ctx.fill(path)`), поэтому путь принимаем аргументом.
   * Координаты Path2D переводим текущей матрицей, как и у обычных путей.
   *
   * @param {object} [path] — Path2D-совместимый объект с полем subpaths
   * @returns {Array<{pts:number[][],closed:boolean}>}
   */
  _pathsFor(path) {
    if (!path) {
      return this._path.map((p) => ({ pts: p.map((q) => [q[0], q[1]]), closed: !!p.closed }));
    }
    const subpaths = path.subpaths ?? [];
    return subpaths.map((sp) => ({
      pts: sp.map(([x, y]) => apply(this._m, x, y)),
      closed: !!sp.closed,
    }));
  }

  fill(pathOrRule = 'nonzero', maybeRule = 'nonzero') {
    // fill(path) | fill(path, rule) | fill(rule)
    const byPath = pathOrRule && typeof pathOrRule === 'object';
    const paths = this._pathsFor(byPath ? pathOrRule : null);
    if (!paths.length) return;
    const rule = byPath ? maybeRule : pathOrRule;
    this.commands.push({
      t: 'fill',
      path: paths,
      style: this._styleOf(this.fillStyle),
      alpha: this.globalAlpha,
      rule,
    });
  }

  stroke(path) {
    const paths = this._pathsFor(path && typeof path === 'object' ? path : null);
    if (!paths.length) return;
    this.commands.push({
      t: 'stroke',
      path: paths,
      style: this._styleOf(this.strokeStyle),
      width: this.lineWidth * this._scale(),
      dash: this._dash.map((d) => d * this._scale()),
      cap: this.lineCap,
      join: this.lineJoin,
      alpha: this.globalAlpha,
    });
  }

  clip(path) {
    const paths = this._pathsFor(path && typeof path === 'object' ? path : null);
    if (!paths.length) return;
    this.commands.push({ t: 'clip', path: paths, rule: 'nonzero' });
  }

  fillRect(x, y, w, h) {
    const pts = [
      apply(this._m, x, y),
      apply(this._m, x + w, y),
      apply(this._m, x + w, y + h),
      apply(this._m, x, y + h),
    ];
    this.commands.push({
      t: 'fill',
      path: [{ pts, closed: true }],
      style: this._styleOf(this.fillStyle),
      alpha: this.globalAlpha,
    });
  }

  strokeRect(x, y, w, h) {
    const pts = [
      apply(this._m, x, y),
      apply(this._m, x + w, y),
      apply(this._m, x + w, y + h),
      apply(this._m, x, y + h),
    ];
    this.commands.push({
      t: 'stroke',
      path: [{ pts, closed: true }],
      style: this._styleOf(this.strokeStyle),
      width: this.lineWidth * this._scale(),
      dash: this._dash.map((d) => d * this._scale()),
      cap: this.lineCap,
      join: this.lineJoin,
      alpha: this.globalAlpha,
    });
  }

  /**
   * Очистка области.
   *
   * Отдельная команда `clear`, а не белая заливка: на экране clearRect
   * стирает холст до прозрачного, и то, что под ним, остаётся видимым. В КП
   * эскиз лежит на подложке карточки, и белый прямоугольник рисовал бы поверх
   * неё пятно — именно так и было. Бэкенды решают сами: PDF игнорирует
   * (страница и так белая), SVG заливает белым.
   */
  clearRect(x, y, w, h) {
    const pts = [
      apply(this._m, x, y),
      apply(this._m, x + w, y),
      apply(this._m, x + w, y + h),
      apply(this._m, x, y + h),
    ];
    this.commands.push({ t: 'clear', path: [{ pts, closed: true }] });
  }

  measureText(text) {
    const { size, weight } = parseFont(this.font);
    const s = this._scale();
    return { width: this._measure(String(text), size * s, weight) / s };
  }

  fillText(text, x, y) {
    const { size, weight } = parseFont(this.font);
    const [px, py] = apply(this._m, x, y);
    const s = this._scale();
    // Угол поворота берём из матрицы: вертикальные размерные подписи
    // рисуются через ctx.rotate(-90°).
    const angle = Math.atan2(this._m[1], this._m[0]);
    const width = this.measureText(text).width * s;
    let dx = 0;
    if (this.textAlign === 'center') dx = -width / 2;
    else if (this.textAlign === 'right' || this.textAlign === 'end') dx = -width;
    // Базовая линия: canvas ставит текст на y, PDF тоже (потом перевернём).
    let dy = 0;
    if (this.textBaseline === 'middle') dy = size * s * 0.36;
    else if (this.textBaseline === 'top' || this.textBaseline === 'hanging') dy = size * s * 0.8;
    // dx/dy заданы вдоль базовой линии текста — разворачиваем их углом.
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    this.commands.push({
      t: 'text',
      text: String(text),
      x: px + dx * cos - dy * sin,
      y: py + dx * sin + dy * cos,
      size: size * s,
      weight,
      angle,
      color: this._styleOf(this.fillStyle),
      alpha: this.globalAlpha,
    });
  }

  strokeText() { /* в эскизе не используется */ }

  // ─── Внутреннее ───
  /** Масштаб матрицы: эскиз масштабируется равномерно, но берём среднее. */
  _scale() {
    const [a, b, c, d] = this._m;
    return Math.sqrt(Math.abs(a * d - b * c)) || 1;
  }

  _styleOf(style) {
    if (style && style.kind === 'linear-gradient') {
      // Концы градиента тоже в координатах холста
      const [x0, y0] = apply(style._m, style.x0, style.y0);
      const [x1, y1] = apply(style._m, style.x1, style.y1);
      return {
        kind: 'linear-gradient',
        x0, y0, x1, y1,
        stops: style.stops.map((st) => ({ offset: st.offset, color: st.color })),
      };
    }
    return { kind: 'solid', color: parseColor(style) };
  }
}

/** Удобная обёртка: записать один эскиз и получить список команд. */
export function recordSketch(drawFn, cssW, cssH, measure) {
  const rec = new CanvasRecorder({ measure });
  drawFn(rec, cssW, cssH);
  return rec.commands;
}
