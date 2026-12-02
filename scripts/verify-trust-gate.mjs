#!/usr/bin/env node
// verify-trust-gate.mjs — 发布前门禁：三个已打包产物必须都带 DSH 连接信任闸（0.2.7）
//
// 背景：0.2.6 把 0.2.1 的信任闸弄丢了（inject 退成 ['webServer']，handler 首句校验消失），
// 浏览器里任意网页都能调用插件 HTTP 路由；市场目录因此长期挂着安全警示。
// 本脚本对 **dist 产物**（不是源码）跑断言，防止「源码改了、包没重打」这类发布事故。
//
// 用法：node scripts/verify-trust-gate.mjs
// 退出码：0 全过 / 1 有失败

import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const ROOT = resolve(new URL('../', import.meta.url).pathname);

const TARGETS = [
  { name: 'dsh-bw-router (root)', file: 'dist/plugin/dsh-shell.js', prefix: '/router' },
  { name: 'dsh-wb-pro', file: 'dsh-wb-pro/dist/plugin/dsh-shell.js', prefix: '/router' },
  { name: 'dsh-wb-max', file: 'dsh-wb-max/dist/plugin/index.js', prefix: '/wb-max' },
];

function fakeReq(url) {
  return { method: 'GET', url, on() { /* no body */ } };
}

function fakeRes() {
  const state = { statusCode: 0, body: '' };
  const res = {
    get statusCode() { return state.statusCode; },
    set statusCode(value) { state.statusCode = value; },
    writeHead(status) { state.statusCode = status; },
    end(payload) { state.body = payload ?? ''; if (!state.statusCode) state.statusCode = 200; },
  };
  return { res, state };
}

async function loadModule(file) {
  return import(pathToFileURL(resolve(ROOT, file)).href);
}

async function handlerFor(mod, prefix, connection) {
  const routes = [];
  const ctx = {
    webServer: { register: (route) => routes.push(route) },
    effect: (fn) => fn(),
    ...(connection === undefined ? {} : { connection }),
  };
  mod.apply(ctx);
  const route = routes.find((r) => r.path === prefix);
  if (!route) throw new Error(`没有注册 ${prefix} 路由`);
  return route.handler;
}

const failures = [];

function check(name, ok, detail) {
  const line = `${ok ? '✅' : '❌'} ${name}${detail ? ` — ${detail}` : ''}`;
  console.log(line);
  if (!ok) failures.push(name);
}

for (const t of TARGETS) {
  console.log(`\n== ${t.name} (${t.file})`);
  let mod;
  try {
    mod = await loadModule(t.file);
  } catch (error) {
    check(`${t.name}: 可加载`, false, error.message);
    continue;
  }

  const inject = mod.inject;
  check(`${t.name}: inject 含 connection`, Array.isArray(inject) && inject.includes('connection'), JSON.stringify(inject));

  // ① 无 connection 服务 ⇒ 必须 403（fail-closed）
  try {
    const handler = await handlerFor(mod, t.prefix, undefined);
    const { res, state } = fakeRes();
    await handler(fakeReq(`${t.prefix}/does-not-exist`), res);
    check(`${t.name}: 缺 connection ⇒ 403`, state.statusCode === 403, `得到 ${state.statusCode}`);
  } catch (error) {
    check(`${t.name}: 缺 connection ⇒ 403`, false, error.message);
  }

  // ② requestRejection 抛错 ⇒ 403
  try {
    const handler = await handlerFor(mod, t.prefix, {
      requestRejection: () => { throw new Error('boom'); },
    });
    const { res, state } = fakeRes();
    await handler(fakeReq(`${t.prefix}/does-not-exist`), res);
    check(`${t.name}: 校验抛错 ⇒ 403`, state.statusCode === 403, `得到 ${state.statusCode}`);
  } catch (error) {
    check(`${t.name}: 校验抛错 ⇒ 403`, false, error.message);
  }

  // ③ 可信请求 ⇒ 必须穿过闸（不再是 403）
  try {
    const handler = await handlerFor(mod, t.prefix, { requestRejection: () => undefined });
    const { res, state } = fakeRes();
    await handler(fakeReq(`${t.prefix}/does-not-exist`), res);
    check(`${t.name}: 可信请求穿过闸`, state.statusCode !== 403, `得到 ${state.statusCode}`);
  } catch (error) {
    check(`${t.name}: 可信请求穿过闸`, false, error.message);
  }
}

console.log('');
if (failures.length) {
  console.error(`❌ 未过：${failures.length} 项`);
  failures.forEach((f) => console.error('  - ' + f));
  process.exit(1);
}
console.log('✅ 三包信任闸全部在位');
