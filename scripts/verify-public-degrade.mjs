#!/usr/bin/env node
/**
 * verify-public-degrade.mjs — 公开件「隐私清理不得改丢功能」回归闸。
 *
 * 背景（2026-12-02 11-27 三轮隐私清理复查）：
 *   1) 1.0.3.15 第三轮隐私清理把 Pro 的 PRICE_FILE 改成模块级 throw：未导出 DSH_HOME 的
 *      标准安装（DSH 默认 home 是 ~/.dsh）导入即崩，整个插件装不上。
 *   2) 同一轮把直连桥白名单里的真实 provider 键替换成匿名占位键，等于让捷径永远不命中。
 *
 * 本脚本只对**已打包产物**（dsh-wb-pro/dist）直接做黑盒断言，不读源码、不依赖测试框架：
 *   A. 未设置 DSH_HOME 时可正常 import（不抛错）；
 *   B. 设置 DSH_HOME 时可正常 import；
 *   C. 直连桥由 WB_DIRECT_BRIDGE_PROVIDERS 控制：未配置＝走网关优先的通用路径，
 *      配置后该 provider 只给原生候选。
 *
 * 退出码：0 全部通过；1 有失败。
 */
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const PRO_SHELL = join(ROOT, 'dsh-wb-pro/dist/plugin/dsh-shell.js');
const PRO_MODEL = join(ROOT, 'dsh-wb-pro/dist/adapters/dsh-model.js');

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

// A. 未设置 DSH_HOME：必须能 import（catch 里只做可选的读价，不得模块级 throw）。
{
  const r = runNode(`await import(${JSON.stringify(PRO_SHELL)}); console.log('imported');`,
    envWithout('DSH_HOME'));
  record('A 未设置 DSH_HOME 可 import', r.status === 0 && /imported/.test(r.stdout || ''),
    (r.stderr || '').split('\n').slice(0, 3).join(' | '));
}

// B. 设置 DSH_HOME：仍可 import（保留显式部署根的行为）。
{
  const env = { ...process.env, DSH_HOME: '/tmp/wb-degrade-probe' };
  const r = runNode(`await import(${JSON.stringify(PRO_SHELL)}); console.log('imported');`, env);
  record('B 设置 DSH_HOME 可 import', r.status === 0 && /imported/.test(r.stdout || ''),
    (r.stderr || '').split('\n').slice(0, 3).join(' | '));
}

// C1. 未配置直连桥：通用路径 = 网关候选 + 原生兜底，共 2 条。
{
  const src = `const m = await import(${JSON.stringify(PRO_MODEL)});
const t = m.selectTargets('sample-provider/sample-model');
console.log(JSON.stringify(t));`;
  const r = runNode(src, envWithout('DSH_HOME', 'WB_DIRECT_BRIDGE_PROVIDERS'));
  let parsed = null;
  try { parsed = JSON.parse((r.stdout || '').trim().split('\n').pop()); } catch { /* keep null */ }
  const ok = r.status === 0 && Array.isArray(parsed) && parsed.length === 2
    && parsed[0].provider === 'wb-gateway'
    && parsed[1].provider === 'sample-provider';
  record('C1 未配置直连桥＝网关优先 + 原生兜底', ok, (r.stdout || r.stderr || '').trim().slice(0, 200));
}

// C2. 配置直连桥后：该 provider 只给原生候选（1 条）。
{
  const env = { ...process.env, WB_DIRECT_BRIDGE_PROVIDERS: 'sample-provider, other-provider' };
  delete env.DSH_HOME;
  const src = `const m = await import(${JSON.stringify(PRO_MODEL)});
const t = m.selectTargets('sample-provider/sample-model');
console.log(JSON.stringify(t));`;
  const r = runNode(src, env);
  let parsed = null;
  try { parsed = JSON.parse((r.stdout || '').trim().split('\n').pop()); } catch { /* keep null */ }
  const ok = r.status === 0 && Array.isArray(parsed) && parsed.length === 1
    && parsed[0].provider === 'sample-provider' && parsed[0].model === 'sample-model';
  record('C2 配置直连桥后只给原生候选', ok, (r.stdout || r.stderr || '').trim().slice(0, 200));
}

// C3. 空白/多余逗号不产生空 provider。
{
  const env = { ...process.env, WB_DIRECT_BRIDGE_PROVIDERS: ' , sample-provider ,, ' };
  delete env.DSH_HOME;
  const src = `const m = await import(${JSON.stringify(PRO_MODEL)});
console.log(JSON.stringify(m.selectTargets('sample-provider/sample-model')));`;
  const r = runNode(src, env);
  let parsed = null;
  try { parsed = JSON.parse((r.stdout || '').trim().split('\n').pop()); } catch { /* keep null */ }
  const ok = r.status === 0 && Array.isArray(parsed) && parsed.length === 1;
  record('C3 直连桥列表容错（空白/空项）', ok, (r.stdout || r.stderr || '').trim().slice(0, 200));
}

for (const r of results) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok ? '' : '  ← ' + r.detail}`);
console.log(failed === 0 ? '公开件降级回归：全部通过' : `公开件降级回归：${failed} 项失败`);
process.exit(failed === 0 ? 0 : 1);
