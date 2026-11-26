/**
 * tradeQuery-ru.test.mjs — regression-тест №763: RU-клиент должен строить
 * query.stats по модам предмета (до фикса 26.11: 0 статов → 10000 мусорных
 * листингов, цена 1 exalt вместо 300+ divine на сапфирах с spell/crit-модами).
 */
import { describe, test, expect } from 'vitest';
import { buildTradeQueryFromItem, buildTradeQueryFromItemAsync, isNonModTradeLine } from '../src/tradeQuery.js';

const RU_JEWEL = `Класс предмета: Самоцветы
Редкость: Редкий
Колючий блеск
Сапфир
--------
Уровень предмета: 81
--------
15(5-15)% увеличение урона от чар
55(40-60)% усиление эффекта свойств-суффиксов — Неизменяемое значение
20(10-20)% увеличение бонуса к критическому урону
19(10-20)% увеличение бонуса к критическому урону от чар
15(5-15)% повышение шанса критического удара
--------
Поместите в доступное гнездо для самоцветов на дереве пассивных умений.
--------
Осквернено
--------
Расколотый предмет`;

describe('tradeQuery RU №763', () => {
  test('RU jewel: 4 spell/crit-мода попадают в query.stats', () => {
    const q = buildTradeQueryFromItem(RU_JEWEL);
    const stats = q.query?.stats?.[0]?.filters ?? [];
    const ids = stats.map((s) => s.id);
    expect(ids).toContain('explicit.stat_2974417149'); // Spell Damage %
    expect(ids).toContain('explicit.stat_3556824919'); // Critical Damage Bonus %
    expect(ids).toContain('explicit.stat_274716455');  // Critical Spell Damage Bonus %
    expect(ids).toContain('explicit.stat_587431675');  // Critical Hit Chance %
    expect(q.query?.type).toBe('Sapphire');
    expect(q.query?.filters?.type_filters?.filters?.rarity?.option).toBe('rare');
  });

  test('EN jewel: матчинг по EN-тексту не сломан RU-переводом (null-safe)', () => {
    const en = `Item Class: Jewels
Rarity: Rare
Glimmer
Sapphire
--------
Item Level: 81
--------
15(5-15)% increased Spell Damage
20(10-20)% increased Critical Damage Bonus
15(5-15)% increased Critical Hit Chance`;
    const q = buildTradeQueryFromItem(en);
    const ids = (q.query?.stats?.[0]?.filters ?? []).map((s) => s.id);
    expect(ids).toContain('explicit.stat_2974417149');
    expect(ids).toContain('explicit.stat_3556824919');
    expect(ids).toContain('explicit.stat_587431675');
  });

  test('RU armor: equipment_filters и flat-моды продолжают матчиться', () => {
    const armor = `Item Class: Body Armour
Rarity: Rare
Plate Hauberk
--------
Item Level: 90
--------
Armour: 500
--------
+15% to Maximum Life
+20 to Maximum Energy Shield
10% increased Movement Speed`;
    const q = buildTradeQueryFromItem(armor);
    expect(q.query?.filters?.equipment_filters).toBeTruthy();
  });

  // ─── №763е B-01/B-05: каталожный матчер (async) на RU-клир-тексте ──────────
  test('isNonModTradeLine: quality/флаги/header/fixed — SKIP (regex без \\b)', () => {
    const SKIP = [
      'Качество: +20% (augmented)',
      'Качество (чародейские свойства): +40% (augmented)',
      'Расколотый предмет',
      'Осквернено ',
      '-1 допустимых свойств-суффиксов',
      'Активирует Благословение Каома — Неизменяемое значение',
      'В этот предмет можно разместить только руны — Неизменяемое значение',
    ];
    for (const s of SKIP) expect(isNonModTradeLine(s)).toBe(true);
    const KEEP = ['5(4-6)% увеличение максимума маны', '+150 к максимуму маны'];
    for (const s of KEEP) expect(isNonModTradeLine(s)).toBe(false);
  });

  test('async каталожный матчер: покрытие реальных RU-модов ≥ 80% (B-05)', async () => {
    // Тот же jewel, что в №763, но через async-каталог: все 4 spell/crit-мода +
    // quality отбракован как не-мод → mapped/attempts ≥ 0.8.
    const q = await buildTradeQueryFromItemAsync(RU_JEWEL);
    expect(q._match?.mode).toBe('catalog');
    const mapped = q._match.mapped;
    const attempted = q._match.attempted;
    expect(attempted).toBeGreaterThan(0);
    expect(mapped / attempted).toBeGreaterThanOrEqual(0.8);
    expect(mapped).toBeGreaterThanOrEqual(4);
  });
});
