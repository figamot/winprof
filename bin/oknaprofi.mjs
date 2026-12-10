#!/usr/bin/env node
/**
 * CLI «ОкнаПрофи»: расчёт изделий из каталога.
 *
 *   node bin/oknaprofi.mjs calc              — посчитать все изделия демо-каталога
 *   node bin/oknaprofi.mjs calc --json       — то же в JSON
 *   node bin/oknaprofi.mjs list              — список изделий каталога
 *   node bin/oknaprofi.mjs product <id>      — расчёт одного изделия
 */

import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { computeGeometry } from '../src/core/geometry.js';
import { buildSpecification } from '../src/core/specification.js';
import { fromCents, sumCents } from '../src/core/money.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const CATALOG_PATH = join(ROOT, 'data', 'demo-catalog.json');

const CATALOG = JSON.parse(readFileSync(CATALOG_PATH, 'utf8'));

function calcProduct(product) {
  const system = CATALOG.profileSystems[product.system];
  if (!system) throw new Error(`Профильная система "${product.system}" не найдена`);
  const geom = computeGeometry({
    width: product.width,
    height: product.height,
    system,
    panels: product.panels,
  });
  const spec = buildSpecification(geom, CATALOG, {
    glazingByPanel: product.glazing ?? {},
    pricing: CATALOG.pricing,
  });
  return { product, geom, spec };
}

function formatReport(results) {
  const out = [];
  let grand = 0;
  for (const { product, geom, spec } of results) {
    out.push('');
    out.push(`━━ ${product.name}  [${product.id}]`);
    out.push(`   Габарит: ${geom.outer.width}×${geom.outer.height} мм, профиль ${product.system}`);
    out.push(`   Створок: ${spec.totals.sashes} из ${spec.totals.panels} частей, площадь изделия ${spec.totals.productAreaM2} м², остекление ${spec.totals.glazingAreaM2} м²`);
    out.push('');
    for (const line of spec.lines) {
      const qty = line.unit === 'м' ? line.qty.toFixed(3) : line.qty.toFixed(3);
      out.push(`   ${line.name.padEnd(42)} ${String(qty).padStart(9)} ${line.unit.padEnd(5)} × ${fromCents(line.unitPrice).padStart(10)} = ${fromCents(line.sum).padStart(11)}`);
      if (line.note) out.push(`   ${''.padEnd(42)} ${line.note}`);
    }
    out.push(`   ${'—'.repeat(96)}`);
    out.push(`   ${'Итого'.padEnd(42)} ${''.padStart(35)} ${fromCents(spec.total).padStart(11)} ₽`);
    if (spec.warnings.length) {
      out.push('');
      out.push('   Предупреждения:');
      for (const w of spec.warnings) out.push(`     ⚠ ${w.message}`);
    }
    grand += spec.total;
  }
  out.push('');
  out.push(`════ ИТОГО ПО ЗАКАЗУ: ${fromCents(grand)} ₽`);
  return out.join('\n');
}

function main() {
  const [cmd, arg] = process.argv.slice(2);
  const json = process.argv.includes('--json');

  if (cmd === 'list') {
    for (const p of CATALOG.products) {
      console.log(`${p.id.padEnd(8)} ${p.width}×${p.height}  ${p.name}`);
    }
    return;
  }

  if (cmd === 'product') {
    const product = CATALOG.products.find((p) => p.id === arg);
    if (!product) {
      console.error(`Изделие "${arg}" не найдено. Доступные: ${CATALOG.products.map((p) => p.id).join(', ')}`);
      process.exit(1);
    }
    const result = calcProduct(product);
    if (json) {
      console.log(JSON.stringify({ product: product.id, total: result.spec.total, totalRub: fromCents(result.spec.total), lines: result.spec.lines, warnings: result.spec.warnings }, null, 2));
    } else {
      console.log(formatReport([result]));
    }
    return;
  }

  if (cmd === 'calc' || cmd === undefined) {
    const results = CATALOG.products.map(calcProduct);
    if (json) {
      const payload = results.map(({ product, spec }) => ({
        product: product.id,
        name: product.name,
        total: spec.total,
        totalRub: fromCents(spec.total),
        subtotal: spec.subtotal,
        lines: spec.lines,
        totals: spec.totals,
        warnings: spec.warnings,
      }));
      console.log(JSON.stringify({ products: payload, grandTotal: sumCents(payload.map((p) => p.total)), grandTotalRub: fromCents(sumCents(payload.map((p) => p.total))) }, null, 2));
    } else {
      console.log(formatReport(results));
    }
    return;
  }

  console.error(`Неизвестная команда "${cmd}". Доступно: calc, list, product <id>`);
  process.exit(1);
}

main();
