import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { createOAuthCallbackMiddleware, createRoute } from '../src/host/api.ts';
// [AGC:START] tool=Cb author=chengyq updated_at=20261230145929星期三
import type { Agent, Connection, PeerScope, WebAuthPolicy, WebAuthRequest } from '../src/host/dsh.ts';
import { sessionCwd, type McpMasterManager } from '../src/host/runtime.ts';
// [AGC:END] updated_at=20261230145929星期三
import { workspaceDirectories } from '../src/index.ts';

const silent = { info() {}, warn() {}, error() {} };
const owner: PeerScope = { principal: { kind: 'owner' } };

function request(method: string, url: string, headers: Record<string, string> = {}): IncomingMessage {
  return { method, url, headers } as unknown as IncomingMessage;
}

function response(): { res: ServerResponse; captured: { status: number; headers: Record<string, string>; body: string } } {
  const captured = { status: 200, headers: {} as Record<string, string>, body: '' };
  const res = {
    statusCode: 200,
    headersSent: false,
    writableEnded: false,
    destroyed: false,
    on(_event: string, _listener: () => void): void {},
    setHeader(name: string, value: string): void { captured.headers[name.toLowerCase()] = String(value); },
    end(body?: string): void {
      captured.status = res.statusCode;
      captured.body = body ?? '';
      res.headersSent = true;
      res.writableEnded = true;
    },
  };
  return { res: res as unknown as ServerResponse, captured };
}

describe('DSH 0.4 route admission and OAuth callback', () => {
  it('uses the admitted Peer when connection.requestRejection is gone', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mcpm-admit-'));
    try {
      let stateCalls = 0;
      const manager = {
        state: async () => {
          stateCalls += 1;
          return { workspace: null, session: null, rev: 0 };
        },
      } as unknown as McpMasterManager;
      const connection = {} as Connection; // 0.4+: no requestRejection member
      const route = createRoute({ manager, logger: silent, connection: () => connection, isKnownPath: () => true, version: '0.1.3' });
      assert.equal(typeof route.auth, 'function');
      const policy = route.auth as (value: WebAuthRequest) => WebAuthPolicy;
      assert.equal(policy({ url: new URL('http://127.0.0.1:41668/mcp-master/oauth/callback') }), 'anonymous');
      // [AGC:START] tool=Cb author=chengyq updated_at=20261230145929星期三
      assert.equal(policy({ url: new URL('http://127.0.0.1:41668/mcp-master/api/ping') }), 'anonymous');
      // [AGC:END] updated_at=20261230145929星期三
      assert.equal(policy({ url: new URL('http://127.0.0.1:41668/mcp-master/api/state') }), 'required');

      const stateUrl = `/mcp-master/api/state?cwd=${encodeURIComponent(root)}&session=s1`;

      const ok = response();
      await route.handler(request('GET', stateUrl), ok.res, owner);
      assert.equal(ok.captured.status, 200, ok.captured.body);
      assert.deepEqual(JSON.parse(ok.captured.body), { workspace: null, session: null, rev: 0 });
      assert.equal(stateCalls, 1);

      const anonymous = response();
      await route.handler(request('GET', stateUrl), anonymous.res);
      assert.equal(anonymous.captured.status, 401);
      assert.equal(stateCalls, 1, 'an unauthenticated request must not reach the manager');

      const viewer = response();
      await route.handler(request('GET', stateUrl), viewer.res, { principal: { kind: 'viewer' } });
      assert.equal(viewer.captured.status, 403);
      assert.equal(stateCalls, 1, 'a non-owner Peer must not reach the manager');

      // [AGC:START] tool=Cb author=chengyq updated_at=20261230145929星期三
      const noConnRoute = createRoute({ manager, logger: silent, connection: () => undefined, isKnownPath: () => true, version: '0.1.3' });
      const noConnViewer = response();
      await noConnRoute.handler(request('GET', stateUrl), noConnViewer.res, { principal: { kind: 'viewer' } });
      assert.equal(noConnViewer.captured.status, 403);
      assert.equal(stateCalls, 1, 'a non-owner Peer must be rejected even when connection is undefined');
      // [AGC:END] updated_at=20261230145929星期三
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('keeps the legacy connection fence working on older DSH releases', async () => {
    const root = mkdtempSync(join(tmpdir(), 'mcpm-legacy-'));
    try {
      const manager = { state: async () => ({ workspace: null, session: null, rev: 0 }) } as unknown as McpMasterManager;
      const stateUrl = `/mcp-master/api/state?cwd=${encodeURIComponent(root)}&session=s1`;

      const denied = createRoute({
        manager, logger: silent, connection: () => ({ requestRejection: () => 401 }), isKnownPath: () => true, version: '0.1.3',
      });
      const deniedRes = response();
      await denied.handler(request('GET', stateUrl), deniedRes.res);
      assert.equal(deniedRes.captured.status, 401);

      const allowed = createRoute({
        manager, logger: silent, connection: () => ({ requestRejection: () => undefined }), isKnownPath: () => true, version: '0.1.3',
      });
      const allowedRes = response();
      await allowed.handler(request('GET', stateUrl), allowedRes.res);
      assert.equal(allowedRes.captured.status, 200);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('answers the cross-site OAuth redirect before route admission', async () => {
    const seen: Array<{ state: string; code: string | null; error: string | null }> = [];
    const manager = {
      completeSignIn: async (state: string, code: string | null, error: string | null) => {
        seen.push({ state, code, error });
        return { ok: true, server: 'remote', message: 'Signed in' };
      },
    } as unknown as McpMasterManager;
    const middleware = createOAuthCallbackMiddleware({ manager, logger: silent });
    const { res, captured } = response();
    let nextCalled = false;
    await middleware(
      request('GET', '/mcp-master/oauth/callback?code=good&state=s1', { 'sec-fetch-site': 'cross-site' }),
      res,
      async () => { nextCalled = true; },
    );
    assert.equal(nextCalled, false);
    assert.equal(captured.status, 200);
    assert.deepEqual(seen, [{ state: 's1', code: 'good', error: null }]);
    assert.match(captured.body, /remote connected/);
  });

  it('leaves other requests to the next listener and contains callback failures', async () => {
    const manager = {
      // [AGC:START] tool=Cb author=chengyq updated_at=20261230145929星期三
      completeSignIn: async () => { throw new Error('token endpoint rejected Bearer supersecret123 and token=secret456'); },
      // [AGC:END] updated_at=20261230145929星期三
    } as unknown as McpMasterManager;
    const warnings: string[] = [];
    const middleware = createOAuthCallbackMiddleware({
      manager,
      logger: { ...silent, warn: (message: string) => { warnings.push(message); } },
    });

    const pass = response();
    let nextCalled = false;
    await middleware(request('GET', '/mcp-master/api/state'), pass.res, async () => { nextCalled = true; });
    assert.equal(nextCalled, true);
    assert.equal(pass.captured.body, '');

    const failed = response();
    await middleware(request('GET', '/mcp-master/oauth/callback?state=s1&code=bad'), failed.res, async () => {});
    assert.equal(failed.captured.status, 400);
    assert.match(failed.captured.body, /Sign-in did not complete/);
    assert.equal(warnings.length, 1);
    // [AGC:START] tool=Cb author=chengyq updated_at=20261230145929星期三
    assert.ok(failed.captured.headers['content-security-policy'], 'error page must set CSP header');
    assert.doesNotMatch(failed.captured.body, /supersecret123|secret456/);
    assert.doesNotMatch(warnings[0] ?? '', /supersecret123|secret456/);
    // [AGC:END] updated_at=20261230145929星期三
  });
});

describe('workspace directories across DSH workspace storage versions', () => {
  it('reads every directory resource of the default environment on 0.4+', () => {
    const ws = { id: 'w1', defaultEnvironmentId: 'e1' };
    const registry = {
      list: () => [ws],
      environments: {
        get: (id: string) => id === 'e1'
          ? { resources: [{ kind: 'dir', path: 'C:/a' }, { kind: 'dir', path: 'C:/b' }] }
          : undefined,
      },
    };
    assert.deepEqual(workspaceDirectories(ws, registry), ['C:/a', 'C:/b']);
  });

  it('falls back to the legacy workspace.path', () => {
    const ws = { id: 'w2', path: 'C:/old' };
    assert.deepEqual(workspaceDirectories(ws, { list: () => [ws] }), ['C:/old']);
  });
});

// [AGC:START] tool=Cb author=chengyq updated_at=20261230145929星期三
describe('sessionCwd across DSH working directory versions', () => {
  const agentWithHeader = (cwd?: string): Agent => ({
    id: 'a1',
    session: { id: 's1', header: cwd === undefined ? {} : { cwd } },
    ctx: {} as Agent['ctx'],
  });

  it('prefers workingDirectory.get(session) when available', () => {
    const agent = agentWithHeader('C:/legacy');
    assert.equal(sessionCwd(agent, { get: () => 'C:/modern' }), 'C:/modern');
  });

  it('falls back to session.header.cwd when workingDirectory is missing, empty, or throws', () => {
    const agent = agentWithHeader('C:/legacy');
    assert.equal(sessionCwd(agent, undefined), 'C:/legacy');
    assert.equal(sessionCwd(agent, { get: () => '' }), 'C:/legacy');
    assert.equal(sessionCwd(agent, { get: () => { throw new Error('unready'); } }), 'C:/legacy');
  });
});
// [AGC:END] updated_at=20261230145929星期三
