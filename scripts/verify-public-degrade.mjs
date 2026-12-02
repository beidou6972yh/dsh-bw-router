#!/usr/bin/env node
/**
 * verify-public-degrade.mjs — 公开件「隐私清理不得改丢功能」回归闸。
 *
 * 背景（2026-12-02 11-27 三轮隐私清理复查 + 独立 复核 复核）：
 *   1) 1.0.3.15 第三轮隐私清理把 Pro 的 PRICE_FILE 改成模块级 throw：未导出 DSH_HOME 的
 *      标准安装（DSH 默认 home 是 ~/.dsh）导入即崩，整个插件装不上。
 *   2) 同一轮把直连桥白名单里的真实 provider 键替换成匿名占位键，等于让捷径永远不命中。
 *   3) 复核 复核追加：价格缓存不得在文件被删/切换部署根后沿用旧值；Max 未进名单的上游
 *      也必须仍有原生兜底。
 *
 * 本脚本只对**已打包/已构建产物**做黑盒断言，不读源码、不依赖测试框架：
 *   A. 未设置 DSH_HOME 时可正常 import（不抛错）
 *   B. 设置 DSH_HOME 时可正常 import
 *   C. 直连桥由 WB_DIRECT_BRIDGE_PROVIDERS 控制（默认网关优先 + 原生兜底；配置后只给原生）
 *   D. 价格覆盖三条边界：冷启动缺文件 / 读成功后删文件 / 切换到空部署根，都必须回到「无覆盖」
 *
 * 用法：
 *   node scripts/verify-public-degrade.mjs                     # 仓库内 dsh-wb-pro/dist
 *   WB_PRO_DIST=/tmp/build/dist node scripts/...               # 干净构建产物
 *   WB_PRO_DIST=/tmp/unpacked/dsh-wb-pro/dist node scripts/... # 解包后的候选包
 *
 * 退出码：0 全部通过；1 有失败。
 */
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PRO_DIST = process.env.WB_PRO_DIST || join(ROOT, 'dsh-wb-pro', 'dist');
const PRO_SHELL = join(PRO_DIST, 'plugin/dsh-shell.js');
const PRO_MODEL = join(PRO_DIST, 'adapters/dsh-model.js');

let failed = 0;
const results = [];

function runNode(source, env) {
  return spawnSync(process.execPath, ['--input-type=module', '-e', source], {
    encoding: 'utf8',
    env,
    timeout: 30_000,
  });
}

function record(name, ok, detail) {
  results.push({ name, ok, detail });
  if (!ok) failed += 1;
}

function envWithout(...names) {
  const env = { ...process.env };
  for (const name of names) delete env[name];
  return env;
}

function lastJson(stdout) {
  try {
    return JSON.parse(String(stdout || '').trim().split('\n').pop());
  } catch {
    return null;
  }
}

// A. 未设置 DSH_HOME：必须能 import（价格覆盖是可选项，不得模块级 throw）。
{
  const r = runNode(`await import(${JSON.stringify(PRO_SHELL)}); console.log('imported');`,
    envWithout('DSH_HOME'));
  record('A 未设置 DSH_HOME 可 import', r.status === 0 && /imported/.test(r.stdout || ''),
    (r.stderr || '').split('\n').slice(0, 3).join(' | '));
}

// B. 设置 DSH_HOME：仍可 import。
{
  const env = { ...process.env, DSH_HOME: '/tmp/wb-degrade-probe' };
  const r = runNode(`await import(${JSON.stringify(PRO_SHELL)}); console.log('imported');`, env);
  record('B 设置 DSH_HOME 可 import', r.status === 0 && /imported/.test(r.stdout || ''),
    (r.stderr || '').split('\n').slice(0, 3).join(' | '));
}

// C1. 未配置直连桥：网关候选 + 原生兜底，共 2 条且 provider/model 正确。
{
  const src = `const m = await import(${JSON.stringify(PRO_MODEL)});
console.log(JSON.stringify(m.selectTargets('sample-provider/sample-model')));`;
  const r = runNode(src, envWithout('DSH_HOME', 'WB_DIRECT_BRIDGE_PROVIDERS'));
  const parsed = lastJson(r.stdout);
  const ok = r.status === 0 && Array.isArray(parsed) && parsed.length === 2
    && parsed[0].provider === 'wb-gateway' && parsed[0].model === 'sample-provider/sample-model'
    && parsed[1].provider === 'sample-provider' && parsed[1].model === 'sample-model';
  record('C1 未配置直连桥＝网关优先 + 原生兜底', ok, (r.stdout || r.stderr || '').trim().slice(0, 200));
}

// C2. 配置直连桥后：该 provider 只给原生候选（1 条）。
{
  const env = { ...process.env, WB_DIRECT_BRIDGE_PROVIDERS: 'sample-provider, other-provider' };
  delete env.DSH_HOME;
  const src = `const m = await import(${JSON.stringify(PRO_MODEL)});
console.log(JSON.stringify(m.selectTargets('sample-provider/sample-model')));`;
  const r = runNode(src, env);
  const parsed = lastJson(r.stdout);
  const ok = r.status === 0 && Array.isArray(parsed) && parsed.length === 1
    && parsed[0].provider === 'sample-provider' && parsed[0].model === 'sample-model';
  record('C2 配置直连桥后只给原生候选', ok, (r.stdout || r.stderr || '').trim().slice(0, 200));
}

// C3. 空白/空项容错：不产生空 provider，且仍给原生兜底。
{
  const env = { ...process.env, WB_DIRECT_BRIDGE_PROVIDERS: ' , sample-provider ,, ' };
  delete env.DSH_HOME;
  const src = `const m = await import(${JSON.stringify(PRO_MODEL)});
console.log(JSON.stringify(m.selectTargets('sample-provider/sample-model')));`;
  const r = runNode(src, env);
  const parsed = lastJson(r.stdout);
  const ok = r.status === 0 && Array.isArray(parsed) && parsed.length === 1
    && parsed[0].provider === 'sample-provider' && parsed[0].model === 'sample-model';
  record('C3 直连桥列表容错（空白/空项）', ok, (r.stdout || r.stderr || '').trim().slice(0, 200));
}

// D. 价格覆盖缓存边界：冷启动缺文件 / 读成功后删文件 / 切换到空部署根。
{
  const src = `
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
const A = join(tmpdir(), 'wb-price-A-' + process.pid);
const B = join(tmpdir(), 'wb-price-B-' + process.pid);
mkdirSync(join(A, 'config'), { recursive: true });
mkdirSync(B, { recursive: true });
const m = await import(${JSON.stringify(PRO_SHELL)});
process.env.DSH_HOME = A;
const cold = await m.priceOverrides();
writeFileSync(join(A, 'config', 'wb-model-prices.json'), JSON.stringify({ prices: { x: { inputPeakPerMTok: 1 } } }));
const loaded = await m.priceOverrides();
rmSync(join(A, 'config', 'wb-model-prices.json'));
const deleted = await m.priceOverrides();
writeFileSync(join(A, 'config', 'wb-model-prices.json'), JSON.stringify({ prices: { x: { inputPeakPerMTok: 1 } } }));
await m.priceOverrides();
process.env.DSH_HOME = B;
const switched = await m.priceOverrides();
process.env.DSH_HOME = A;
const back = await m.priceOverrides();
console.log(JSON.stringify({ cold: Object.keys(cold).length, loaded: Object.keys(loaded).length, deleted: Object.keys(deleted).length, switched: Object.keys(switched).length, back: Object.keys(back).length }));
rmSync(A, { recursive: true, force: true });
rmSync(B, { recursive: true, force: true });
`;
  const r = runNode(src, envWithout('DSH_HOME'));
  const parsed = lastJson(r.stdout);
  const ok = r.status === 0 && parsed
    && parsed.cold === 0 && parsed.loaded === 1 && parsed.deleted === 0
    && parsed.switched === 0 && parsed.back === 1;
  console.log('[D] counts=' + JSON.stringify(parsed));
  record('D 价格覆盖缓存四边界（缺文件/删文件/换根/换回）', ok, (r.stdout || r.stderr || '').trim().slice(0, 240));
}

for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok ? '' : '  ← ' + r.detail}`);
console.log(failed === 0 ? `公开件降级回归：全部通过（${PRO_DIST}）` : `公开件降级回归：${failed} 项失败（${PRO_DIST}）`);
process.exit(failed === 0 ? 0 : 1);
