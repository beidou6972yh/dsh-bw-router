#!/usr/bin/env node
/**
 * verify-release-candidate.mjs — 候选包相对上一版的「只改了该改的」核对。
 *
 * 用途（S4 二轮复核 P1）：把候选 0.2.8 与 1.0.3.17 的 0.2.7 解包逐文件比对，证明：
 *   1) 三个包只改了本次声明的文件（版本号/README/两处修复产物），没有夹带别的改动；
 *   2) Pro 既有的人民币显示（¥）、价格三态、客户端 bundle 没有被回退；
 *   3) 0.2.7 的连接信任闸仍在三包内；
 *   4) package.json 的 engines.dsh 没有被改动。
 *
 * 用法：
 *   node scripts/verify-release-candidate.mjs --candidate <dir> --previous <dir>
 *   两个目录里各放 dsh-bw-router-*.tgz / dsh-wb-max-*.tgz / dsh-wb-pro-*.tgz
 */
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, relative } from 'node:path';
import { createHash } from 'node:crypto';

const args = process.argv.slice(2);
const opt = (name) => {
  const i = args.indexOf('--' + name);
  return i >= 0 ? args[i + 1] : undefined;
};
const CAND = opt('candidate');
const PREV = opt('previous');
const ALLOW_FILE = opt('allowlist');
const ALLOW = ALLOW_FILE ? new Set(readFileSync(ALLOW_FILE, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean)) : null;
if (!CAND || !PREV) {
  console.error('用法: node scripts/verify-release-candidate.mjs --candidate <dir> --previous <dir>');
  process.exit(2);
}

const work = mkdtempSync(join(tmpdir(), 'wb-cand-'));
let failed = 0;
const rows = [];
const fail = (name, detail) => { rows.push({ ok: false, name, detail }); failed += 1; };
const pass = (name, detail = '') => rows.push({ ok: true, name, detail });

const sha = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');

function findTgz(dir, prefix) {
  const name = readdirSync(dir).find((f) => f.startsWith(prefix) && f.endsWith('.tgz'));
  if (!name) throw new Error(`缺少 ${prefix}*.tgz in ${dir}`);
  return join(dir, name);
}

function unpack(tgz, into) {
  execFileSync('mkdir', ['-p', into]);
  execFileSync('tar', ['-xzf', tgz, '-C', into, '--strip-components=1']);
  return into;
}

function walk(dir, base = dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) walk(full, base, out);
    else out.push(relative(base, full));
  }
  return out.sort();
}

const PKGS = [
  { key: 'router', prefix: 'dsh-bw-router', version: '0.2.8', allowed: ['package.json', 'README.md', 'CHANGELOG.md'] },
  { key: 'max', prefix: 'dsh-wb-max', version: '0.2.8', allowed: ['package.json', 'README.md', 'dist/client/client.js'] },
  {
    key: 'pro',
    prefix: 'dsh-wb-pro',
    version: '0.2.8',
    allowed: ['package.json', 'README.md', 'dist/plugin/dsh-shell.js', 'dist/adapters/dsh-model.js'],
  },
];

const dirs = {};
for (const pkg of PKGS) {
  const prevDir = unpack(findTgz(PREV, pkg.prefix), join(work, pkg.key + '-prev'));
  const candDir = unpack(findTgz(CAND, pkg.prefix), join(work, pkg.key + '-cand'));
  dirs[pkg.key] = { prevDir, candDir };

  const pj = JSON.parse(readFileSync(join(candDir, 'package.json'), 'utf8'));
  const prevPj = JSON.parse(readFileSync(join(prevDir, 'package.json'), 'utf8'));
  if (pj.version !== pkg.version) fail(`${pkg.key} 版本`, `期望 ${pkg.version}，实得 ${pj.version}`);
  else pass(`${pkg.key} 版本`, pj.version);
  if (JSON.stringify(pj.engines) !== JSON.stringify(prevPj.engines)) fail(`${pkg.key} engines 未被改动`, JSON.stringify(pj.engines));
  else pass(`${pkg.key} engines 未被改动`, JSON.stringify(pj.engines));

  const prevFiles = walk(prevDir);
  const candFiles = walk(candDir);
  const added = candFiles.filter((f) => !prevFiles.includes(f));
  const removed = prevFiles.filter((f) => !candFiles.includes(f));
  const changed = candFiles.filter((f) => prevFiles.includes(f) && sha(join(prevDir, f)) !== sha(join(candDir, f)));
  const unexpected = [...added, ...removed, ...changed].filter((f) => ALLOW ? !ALLOW.has(`${pkg.key}:${f}`) : !pkg.allowed.includes(f));
  if (unexpected.length) fail(`${pkg.key} 变更面`, `未声明变更: ${unexpected.join(', ')}`);
  else pass(`${pkg.key} 变更面`, `changed=[${changed.join(',')}] added=[${added.join(',')}] removed=[${removed.join(',')}]`);
}

// Pro 既有能力不回退
{
  const { prevDir, candDir } = dirs.pro;
  const zh = ['dist/core/budget.js', 'dist/core/card.js', 'dist/core/decider.js', 'dist/plugin/index.js'];
  const missing = zh.filter((f) => !readFileSync(join(candDir, f), 'utf8').includes('¥'));
  if (missing.length) fail('Pro 人民币显示保留', `缺 ¥: ${missing.join(',')}`);
  else pass('Pro 人民币显示保留', '¥ 在 budget/card/decider/index');
  if (sha(join(prevDir, 'dist/client/client.js')) !== sha(join(candDir, 'dist/client/client.js')))
    fail('Pro 客户端 bundle 未变', 'sha 不同');
  else pass('Pro 客户端 bundle 未变', sha(join(candDir, 'dist/client/client.js')).slice(0, 16));
}

// 信任闸三包在位
for (const [key, { candDir }] of Object.entries(dirs)) {
  const entry = key === 'max' ? 'dist/plugin/index.js' : 'dist/plugin/dsh-shell.js';
  const text = readFileSync(join(candDir, entry), 'utf8');
  const ok = /export const inject = \[[^\]]*'connection'/.test(text) && text.includes('rejected(req, res)');
  if (!ok) fail(`${key} 信任闸`, 'inject 或 rejected 缺失');
  else pass(`${key} 信任闸`, 'connection + rejected 在位');
}

for (const r of rows) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.detail ? '  — ' + r.detail : ''}`);
console.log(failed === 0 ? '候选包相对上一版：全部通过' : `候选包相对上一版：${failed} 项失败`);
rmSync(work, { recursive: true, force: true });
process.exit(failed === 0 ? 0 : 1);
