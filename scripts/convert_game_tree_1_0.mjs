#!/usr/bin/env node
/**
 * Конвертер game tree.json (ggpk-explorer export-tree) → формат кита passive_tree/tree.json.
 *
 * Source:  C:/Users/mezhavikiserj/AppData/Local/Temp/opencode/poe2-extract/pob-tree/1.0.0/1_0/tree.json
 * Target:  packages/core/data/game/passive_tree/tree.json
 *
 * Формат кита:
 *   {
 *     metadata: { total_nodes, keystones, notables, ascendancy_classes, mastery_effects, source, extraction_date, game_version },
 *     ascendancy_classes: { AscName: { id, baseClass, internalId } },
 *     nodes: { stringKey: { row_index, id, name, graph_id, icon, is_keystone, is_notable, is_ascendancy_start, ascendancy, stats, stats_source } },
 *     mastery_effects: []
 *   }
 *
 * Правила маппинга:
 *   - stringKey: stringId + суффикс (1,2,3...) при дубликатах (как в 0_5)
 *   - id = stringKey
 *   - graph_id = skill (числовой game ID)
 *   - is_keystone / is_notable: прямые поля из game tree
 *   - ascendancy: ascendancyName (если есть), иначе ''
 *   - is_ascendancy_start: true если nodeOverlay.alloc содержит 'FrameLargeAllocated'
 *   - stats: stats[] (массив строк)
 *   - icon: icon (path из game)
 *   - row_index: порядковый номер (0-based)
 */
import fs from 'node:fs';
import path from 'node:path';

const GAME_TREE = 'C:/Users/mezhavikiserj/AppData/Local/Temp/opencode/poe2-extract/pob-tree/1.0.0/1_0/tree.json';
const OUT = 'packages/core/data/game/passive_tree/tree.json';

const game = JSON.parse(fs.readFileSync(GAME_TREE, 'utf8'));
const gameNodes = Object.entries(game.nodes); // [id, node]

// 1. Build stringId → count map for dedup suffixes
const stringIdCount = new Map();
for (const [id, node] of gameNodes) {
  const sid = node.stringId || `node_${id}`;
  stringIdCount.set(sid, (stringIdCount.get(sid) || 0) + 1);
}

// Track used keys
const usedKeys = new Map(); // stringId → next suffix

// 2. Build kit nodes
const kitNodes = {};
let rowIndex = 0;
let keystoneCount = 0;
let notableCount = 0;

const ascendancySet = new Set();

for (const [id, node] of gameNodes) {
  const sid = node.stringId || `node_${id}`;
  const count = stringIdCount.get(sid) || 1;
  let key;
  if (count > 1) {
    const next = (usedKeys.get(sid) || 0) + 1;
    usedKeys.set(sid, next);
    key = `${sid}${next}`;
  } else {
    key = sid;
  }

  const isKeystone = !!node.isKeystone;
  const isNotable = !!node.isNotable;
  const ascendancy = node.ascendancyName || '';
  const isAscStart = node.nodeOverlay?.alloc?.includes('FrameLargeAllocated') || false;
  const stats = Array.isArray(node.stats) ? node.stats : [];
  const icon = node.icon || '';
  const name = node.name || '';
  const graphId = typeof node.skill === 'number' ? node.skill : parseInt(id, 10) || 0;

  if (isKeystone) keystoneCount++;
  if (isNotable) notableCount++;
  if (ascendancy) ascendancySet.add(ascendancy);

  kitNodes[key] = {
    row_index: rowIndex++,
    id: key,
    name,
    graph_id: graphId,
    icon,
    is_keystone: isKeystone,
    is_notable: isNotable,
    is_ascendancy_start: isAscStart,
    ascendancy,
    stats,
    stats_source: 'game',
  };
}

// 3. Build ascendancy_classes from game.classes
const ascendancyClasses = {};
for (const cls of game.classes) {
  const baseClass = cls.name; // e.g. "Witch", "Ranger"
  for (const asc of cls.ascendancies || []) {
    ascendancyClasses[asc.id] = {
      id: asc.id,
      baseClass,
      internalId: asc.internalId || '',
    };
  }
}

// 4. Build output
const result = {
  metadata: {
    total_nodes: Object.keys(kitNodes).length,
    keystones: keystoneCount,
    notables: notableCount,
    ascendancy_classes: Object.keys(ascendancyClasses).length,
    mastery_effects: 0,
    source: 'ggpk-explorer export-tree from PoE2 1.0.0 Steam install',
    extraction_date: new Date().toISOString().slice(0, 10),
    game_version: '1.0.0',
  },
  ascendancy_classes: ascendancyClasses,
  nodes: kitNodes,
  mastery_effects: [],
};

// 5. Write
const outPath = path.resolve(OUT);
fs.mkdirSync(path.dirname(outPath), { recursive: true });
fs.writeFileSync(outPath, JSON.stringify(result, null, 2));

console.log(`WROTE ${outPath}`);
console.log(`  nodes: ${Object.keys(kitNodes).length}`);
console.log(`  keystones: ${keystoneCount}`);
console.log(`  notables: ${notableCount}`);
console.log(`  ascendancy_classes: ${Object.keys(ascendancyClasses).length}`);
console.log(`  ascendancy names: ${[...ascendancySet].sort().join(', ')}`);
