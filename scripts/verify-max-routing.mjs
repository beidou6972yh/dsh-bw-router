#!/usr/bin/env node
/**
 * verify-max-routing.mjs — 对**已打包的 Max 客户端产物**做路由行为黑盒验证。
 *
 * 背景（S4 二轮复核 P1）：Pro 的降级闸只加载 Pro；Max 的候选顺序与「网关成功不调原生、
 * 网关失败才退原生」没有被验证过。本脚本从 `dist/client/client.js` 里原样取出
 * `dshTargets` 与 `switchTo` 两个函数（不改写），用桩跑真实分支：
 *   1) 未配置：候选 = [网关, 原生]，顺序与 provider/model 逐字段核对；
 *   2) 网关成功：只调用网关一次，不调用原生，也不走 /wb-max/switch 兜底；
 *   3) 网关失败、原生成功：先网关后原生，返回成功；
 *   4) 网关与原生都失败：两条都试过，才走 host 兜底；
 *   5) 配置直连桥：只给原生一条。
 *
 * 用法：
 *   node scripts/verify-max-routing.mjs                          # 仓库内 Max 产物
 *   WB_MAX_CLIENT=/tmp/unpacked/dist/client/client.js node ...    # 候选包解包产物
 *
 * 退出码：0 全部通过；1 有失败。
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const CLIENT = process.env.WB_MAX_CLIENT || join(ROOT, 'dsh-wb-max', 'dist', 'client', 'client.js');
const source = readFileSync(CLIENT, 'utf8');

function slice(startMarker, endMarker) {
  const start = source.indexOf(startMarker);
  const end = source.indexOf(endMarker);
  if (start < 0 || end <= start) throw new Error(`extract failed: ${startMarker}`);
  return source.slice(start, end);
}

const targetsCode = slice('      function dshTargets(rawKey) {', '      function dshTarget(rawKey)');
const switchCode = slice('      async function switchTo(index, modelKey) {', '      async function annotate(index)');

// 两个函数都在同一个闭包里；这里只注入它们直接引用的自由变量。
const make = new Function(
  'rows',
  'setCurrent',
  'setMsg',
  'post',
  'err',
  'sessionId',
  'localStorage',
  'fetch',
  `let __switchTo;
${targetsCode}
${switchCode}
__switchTo = switchTo;
return { dshTargets, switchTo: __switchTo };`,
);

let failed = 0;
const out = [];
function record(name, ok, detail) {
  out.push({ name, ok, detail });
  if (!ok) failed += 1;
}

function makeStorage(value) {
  return { getItem: (key) => (key === 'wb.directBridge.providers' ? value : null) };
}

// 1) 默认候选：网关在前、原生在后，逐字段核对。
{
  const { dshTargets } = make([{}], () => {}, () => {}, async () => ({ ok: true }), () => '', 's', makeStorage(''), async () => ({ status: 200, json: async () => ({ result: { ok: true } }) }));
  const targets = dshTargets('sample-provider/sample-model');
  const ok = targets.length === 2
    && targets[0].provider === 'wb-gateway' && targets[0].model === 'sample-provider/sample-model'
    && targets[1].provider === 'sample-provider' && targets[1].model === 'sample-model';
  record('1 默认候选＝网关在前、原生在后', ok, JSON.stringify(targets));
}

// 2) 网关成功：只调网关一次，不调原生，不走 host 兜底。
{
  const calls = [];
  const fetchStub = async (_url, init) => {
    const body = JSON.parse(init.body);
    const req = body.payload.args.request;
    calls.push(`${req.provider}/${req.model}`);
    return { status: 200, json: async () => ({ result: { ok: true } }) };
  };
  let posted = 0;
  let current = -1;
  const { switchTo } = make([{}], (i) => { current = i; }, () => {}, async () => { posted += 1; return { ok: true }; }, () => '', 's', makeStorage(''), fetchStub);
  const ok = await switchTo(0, 'sample-provider/sample-model');
  const pass = ok === true && calls.length === 1 && calls[0] === 'wb-gateway/sample-provider/sample-model' && posted === 0 && current === 0;
  record('2 网关成功：不调原生、不走兜底', pass, JSON.stringify({ ok, calls, posted, current }));
}

// 3) 网关失败、原生成功：先网关后原生，返回成功。
{
  const calls = [];
  const fetchStub = async (_url, init) => {
    const req = JSON.parse(init.body).payload.args.request;
    calls.push(`${req.provider}/${req.model}`);
    if (req.provider === 'wb-gateway') return { status: 200, json: async () => ({ result: { ok: false, error: { code: 'model-unavailable' } } }) };
    return { status: 200, json: async () => ({ result: { ok: true } }) };
  };
  let posted = 0;
  const { switchTo } = make([{}], () => {}, () => {}, async () => { posted += 1; return { ok: true }; }, () => '', 's', makeStorage(''), fetchStub);
  const ok = await switchTo(0, 'sample-provider/sample-model');
  const pass = ok === true && calls.length === 2
    && calls[0] === 'wb-gateway/sample-provider/sample-model'
    && calls[1] === 'sample-provider/sample-model' && posted === 0;
  record('3 网关失败才退原生', pass, JSON.stringify({ ok, calls, posted }));
}

// 4) 两条都失败：两条都试过，才走 host 兜底（且兜底失败时返回 false）。
{
  const calls = [];
  const fetchStub = async (_url, init) => {
    const req = JSON.parse(init.body).payload.args.request;
    calls.push(`${req.provider}/${req.model}`);
    return { status: 200, json: async () => ({ result: { ok: false, error: { code: 'model-unavailable' } } }) };
  };
  let posted = 0;
  const { switchTo } = make([{}], () => {}, () => {}, async () => { posted += 1; return { ok: false }; }, () => 'err', 's', makeStorage(''), fetchStub);
  const ok = await switchTo(0, 'sample-provider/sample-model');
  const pass = ok === false && calls.length === 2 && posted === 1;
  record('4 两条都失败才走兜底', pass, JSON.stringify({ ok, calls, posted }));
}

// 5) 配置直连桥：只给原生一条。
{
  const { dshTargets } = make([{}], () => {}, () => {}, async () => ({ ok: true }), () => '', 's', makeStorage('sample-provider'));
  const targets = dshTargets('sample-provider/sample-model');
  const ok = targets.length === 1 && targets[0].provider === 'sample-provider' && targets[0].model === 'sample-model';
  record('5 直连桥只给原生候选', ok, JSON.stringify(targets));
}

for (const r of out) console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.ok ? '' : '  ← ' + r.detail}`);
console.log(failed === 0 ? `Max 路由行为：全部通过（${CLIENT}）` : `Max 路由行为：${failed} 项失败（${CLIENT}）`);
process.exit(failed === 0 ? 0 : 1);
