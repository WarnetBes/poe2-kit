// Настройка headless-рантайма оракула: LuaJIT 2.1 (luapower mingw64, MIT Mike Pall).
// Воспроизводимость: SHA256-гейт. Запуск: node oracle/setup-headless.mjs [--force]
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const binDir = join(here, 'bin');
// pinned: luapower/luajit — ветка master, поле bin/mingw64/{luajit.exe,lua51.dll}
const BASE = 'https://github.com/luapower/luajit/raw/master/bin/mingw64';
const FILES = {
  // пины (15.12.2026 — LuaJIT собран из git пин 2460b3f, совместим с PoB2 v0.25.0/PoE2 1.0):
  // смена хэша = осознанный апдейт (E7, оракул переведён на v0.25.0)
  'luajit.exe': { sha256: '4db147c54315f84bd05bd484112d27fd2f2eb22fd7e285eb95731dde7474e402' },
  'lua51.dll': { sha256: '23d809582647cb073facd59e3c6b938f796152ea387467fffae1a7e3a45f50d4' },
};
const force = process.argv.includes('--force');

mkdirSync(binDir, { recursive: true });
let ok = true;
for (const [name, meta] of Object.entries(FILES)) {
  const dest = join(binDir, name);
  const need = force || !existsSync(dest);
  if (need) {
    const r = spawnSync('curl.exe', ['--ssl-no-revoke', '-sS', '-L', '-o', dest, `${BASE}/${name}`], { encoding: 'utf8', timeout: 120_000 });
    if (r.status !== 0) { console.error(`[setup-headless] скачать не удалось: ${name} (curl exit ${r.status})`); ok = false; continue; }
  }
  const sha = createHash('sha256').update(readFileSync(dest)).digest('hex');
  if (meta.sha256 && sha !== meta.sha256) {
    console.error(`[setup-headless] SHA256 MISMATCH ${name}: got ${sha}, expected ${meta.sha256}`);
    ok = false;
    continue;
  }
  console.log(`[setup-headless] ${name}: ${(fs_size(dest) / 1024).toFixed(1)} КБ sha256=${sha}${need ? ' (скачан)' : ' (на месте)'}`);
}
writeFileSync(join(binDir, 'README.txt'), 'LuaJIT 2.1 (luapower mingw64 сборка, Copyright Mike Pall, MIT).\nИсточник: https://github.com/luapower/luajit (bin/mingw64).\nСкачивается oracle/setup-headless.mjs; в git не коммитится.\n');
function fs_size(p) { return readFileSync(p).length; }
process.exit(ok ? 0 : 1);
