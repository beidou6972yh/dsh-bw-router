import { describe, expect, it } from 'vitest';
import {
  apply,
  createRouter,
  inject,
  type DshHostContext,
  type DshHttpRequest,
  type DshHttpResponse,
} from '../src/plugin/dsh-shell.js';

/**
 * 防复发：DSH 连接信任闸（2026-12-01 定位的 0.2.6 回归）。
 *
 * 背景：0.2.1 曾按市场维护者 PR #17621 的要求给 `/router/*`、`/wb-max/*` 加了
 * `ctx.connection.requestRejection` 首句校验；0.2.6 在隐私清理重构中把 `inject` 退成
 * 只剩 `webServer`、handler 首句的校验整段消失，导致浏览器里任意网页都能调用
 * 插件 HTTP 路由。市场目录描述至今仍挂着这条安全警示。
 *
 * 本用例锁三件事：
 *   ① `inject` 必须含 `connection`；
 *   ② 拿不到 connection 服务时必须 **403 且不放行**（fail-closed，不是 fail-open）；
 *   ③ 宿主判定「可信」时（requestRejection 返回 undefined）必须正常放行。
 */

function fakeReq(method = 'GET', url = '/router/health'): DshHttpRequest {
  return {
    method,
    url,
    on(event, cb) {
      if (event === 'end') queueMicrotask(() => (cb as () => void)());
      if (event === 'data') {
        // 无请求体
      }
    },
  } as DshHttpRequest;
}

function fakeRes() {
  const state = { statusCode: 0, body: '' as string };
  const res = {
    // 闸直接写 res.statusCode；真实 ServerResponse 上它就是可写属性，
    // 这里用访问器把写入透到 state，避免断言读到假值。
    get statusCode() {
      return state.statusCode;
    },
    set statusCode(value: number) {
      state.statusCode = value;
    },
    writeHead(status: number) {
      state.statusCode = status;
    },
    end(payload: string) {
      state.body = payload;
      if (!state.statusCode) state.statusCode = 200;
    },
  } as unknown as DshHttpResponse;
  return { res, state };
}

function hostWith(connection: unknown): { ctx: DshHostContext; routes: { path: string; handler: (req: DshHttpRequest, res: DshHttpResponse) => unknown }[] } {
  const routes: { path: string; handler: (req: DshHttpRequest, res: DshHttpResponse) => unknown }[] = [];
  const ctx = {
    webServer: { register: (route: { path: string; handler: (req: DshHttpRequest, res: DshHttpResponse) => unknown }) => routes.push(route) },
    effect: (fn: () => void) => fn(),
    connection,
  } as unknown as DshHostContext;
  return { ctx, routes };
}

describe('DSH connection trust gate (0.2.7)', () => {
  it('declares the connection service in inject', () => {
    expect(inject).toContain('webServer');
    expect(inject).toContain('connection');
  });

  it('fails closed with 403 when the connection service is missing', async () => {
    const { ctx, routes } = hostWith(undefined);
    apply(ctx);
    const route = routes.find((r) => r.path === '/router');
    expect(route).toBeDefined();

    const { res, state } = fakeRes();
    const handled = await route!.handler(fakeReq('GET', '/router/health'), res);

    expect(handled).toBeUndefined();
    expect(state.statusCode).toBe(403);
    expect(state.body).toContain('untrusted request');
  });

  it('fails closed when requestRejection is not a function', async () => {
    const { ctx, routes } = hostWith({ requestRejection: 'nope' });
    apply(ctx);
    const route = routes.find((r) => r.path === '/router')!;
    const { res, state } = fakeRes();

    await route.handler(fakeReq(), res);
    expect(state.statusCode).toBe(403);
  });

  it('fails closed with 403 when requestRejection throws', async () => {
    const { ctx, routes } = hostWith({
      requestRejection: () => {
        throw new Error('boom');
      },
    });
    apply(ctx);
    const route = routes.find((r) => r.path === '/router')!;
    const { res, state } = fakeRes();

    await route.handler(fakeReq(), res);
    expect(state.statusCode).toBe(403);
  });

  it('propagates the status the host returns (401 stays 401, not 200)', async () => {
    const { ctx, routes } = hostWith({ requestRejection: () => 401 });
    apply(ctx);
    const route = routes.find((r) => r.path === '/router')!;
    const { res, state } = fakeRes();

    await route.handler(fakeReq(), res);
    expect(state.statusCode).toBe(401);
  });

  it('lets a trusted request through when the host returns undefined', async () => {
    let called = 0;
    const { ctx, routes } = hostWith({
      requestRejection: () => {
        called += 1;
        return undefined;
      },
    });
    apply(ctx);
    const route = routes.find((r) => r.path === '/router')!;
    const { res, state } = fakeRes();

    await route.handler(fakeReq('GET', '/router/health'), res);

    expect(called).toBe(1);
    // 放行即进入真正的路由逻辑：不再是拒绝体（具体状态码由该路由自身决定）。
    expect(state.statusCode).not.toBe(403);
    expect(state.body).not.toContain('untrusted request');
  });

  it('createRouter still works without a connection service (gate lives in apply)', () => {
    const { ctx } = hostWith(undefined);
    expect(() => createRouter(ctx)).not.toThrow();
  });
});
