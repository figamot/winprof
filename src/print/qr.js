/**
 * QR-код для печатных форм.
 *
 * Ядро — vendor/qrcode (MIT, см. src/vendor/LICENSES.md). Здесь только обёртка:
 * матрица модулей и проверка структуры по ISO/IEC 18004 (финдеры, тайминг,
 * тёмный модуль, BCH-код формата). Проверка не заменяет декодер, но ловит
 * повреждение матрицы при сборке.
 */

import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const QRCodeCore = require('../vendor/qrcode/qrcode.js');

/** Строит QR-матрицу. @returns {{size:number, version:number, modules:boolean[][], ecc:string}} */
export function qrMatrix(text, ecc = 'M') {
  if (typeof text !== 'string' || text.length === 0) throw new Error('qr: пустой текст');
  if (text.length > 1000) throw new Error('qr: текст длиннее 1000 символов');
  const q = QRCodeCore.create(text, { errorCorrectionLevel: ecc });
  const size = q.modules.size;
  const modules = [];
  for (let r = 0; r < size; r += 1) {
    const row = [];
    for (let c = 0; c < size; c += 1) row.push(Boolean(q.modules.get(r, c)));
    modules.push(row);
  }
  return { size, version: q.version, modules, ecc };
}

const FORMAT_GEN = 0b10100110111; // BCH(15,5) генератор
const FORMAT_MASK = 0b101010000010010;
const ECC_BITS = { L: 0b01, M: 0b00, Q: 0b11, H: 0b10 };

function bchFormat(data5) {
  let v = data5 << 10;
  for (let i = 14; i >= 10; i -= 1) {
    if ((v >> i) & 1) v ^= FORMAT_GEN << (i - 10);
  }
  return ((data5 << 10) | v) ^ FORMAT_MASK;
}

/** Считать 15 бит формата из первой копии (вокруг левого верхнего финдера). */
function readFormatBits(modules) {
  const coords = [
    [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
    [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8],
  ];
  let bits = 0;
  for (const [r, c] of coords) bits = (bits << 1) | (modules[r][c] ? 1 : 0);
  return bits;
}

/**
 * Проверка структуры матрицы. Возвращает список нарушений (пустой = всё в порядке).
 */
export function checkQrStructure(qr) {
  const { size, modules, version, ecc } = qr;
  const problems = [];
  const expectedSize = 4 * version + 17;
  if (size !== expectedSize) problems.push(`размер ${size} не соответствует версии ${version}`);

  // Финдеры 7×7 в трёх углах: кольцо тёмное, внутренний квадрат 3×3 тёмный, кольцо светлое
  const finder = (r0, c0) => {
    for (let r = 0; r < 7; r += 1) {
      for (let c = 0; c < 7; c += 1) {
        const border = r === 0 || r === 6 || c === 0 || c === 6;
        const core = r >= 2 && r <= 4 && c >= 2 && c <= 4;
        const want = border || core;
        if (modules[r0 + r][c0 + c] !== want) return false;
      }
    }
    return true;
  };
  if (!finder(0, 0)) problems.push('финдер в левом верхнем углу');
  if (!finder(0, size - 7)) problems.push('финдер в правом верхнем углу');
  if (!finder(size - 7, 0)) problems.push('финдер в левом нижнем углу');

  // Тайминг: строка 6 и столбец 6 чередуются, начиная с тёмного модуля на 8-й позиции
  for (let i = 8; i < size - 8; i += 1) {
    if (modules[6][i] !== (i % 2 === 0)) { problems.push(`тайминг по строке, позиция ${i}`); break; }
  }
  for (let i = 8; i < size - 8; i += 1) {
    if (modules[i][6] !== (i % 2 === 0)) { problems.push(`тайминг по столбцу, позиция ${i}`); break; }
  }

  // Тёмный модуль всегда на (4V+9, 8)
  if (!modules[4 * version + 9][8]) problems.push('отсутствует тёмный модуль');

  // Блок формата: BCH-код должен совпадать с заявленным уровнем коррекции
  const bits = readFormatBits(modules);
  const codeword = bits ^ FORMAT_MASK;   // 15 бит: [ECC:2][маска:3][BCH:10]
  const dataBits = (codeword >> 13) & 0b11;
  if (ECC_BITS[ecc] !== undefined && dataBits !== ECC_BITS[ecc]) {
    problems.push(`уровень коррекции в формате (${dataBits.toString(2)}) не совпадает с ${ecc}`);
  }
  const valid = Array.from({ length: 32 }, (_, d) => bchFormat(d)).includes(bits);
  if (!valid) problems.push('блок формата не проходит BCH-проверку');

  return problems;
}
