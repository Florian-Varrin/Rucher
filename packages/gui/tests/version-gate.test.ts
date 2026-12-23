import { createSSRApp } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { afterEach, expect, test, vi } from 'vite-plus/test';
import {
  encodeLine,
  ERROR_CODES,
  failure,
  memoryTransportPair,
  parseLine,
  PROTOCOL_VERSION,
  success,
} from '@rucher/protocol';
import statusFixture from '@rucher/protocol/fixtures/server.status.json' with { type: 'json' };
import { serveMock } from '../src/mock/server.ts';
import { CLI_RECHECK_MS, createDesk } from '../src/desk/store.ts';
import type { CliVersion, Platform } from '../src/platform/index.ts';
import VersionGate from '../src/shell/VersionGate.vue';

interface OldServer {
  protocol: number;
  version: string;
  runners: number;
  // Servers already out there answer the mismatch without version, runners and busy.
  details?: { busy: number };
}

function setup(
  old: OldServer,
  options: { cli?: CliVersion | 'missing'; stillOld?: boolean; version?: string } = {},
) {
  const log: string[] = [];
  let started = false;
  const status = structuredClone(statusFixture.response.result) as Record<string, unknown>;
  const platform: Platform = {
    id: 'web',
    connect() {
      const [client, server] = memoryTransportPair();
      if (started && !options.stillOld) {
        serveMock(server);
        return Promise.resolve(client);
      }
      server.onLine((line) => {
        const message = parseLine(line);
        if (message.kind !== 'request') return;
        const { id, method, params } = message.message;
        log.push(method);
        const reply = (result: unknown) => server.send(encodeLine(success(id, result)));
        if (method === 'initialize') {
          const asked = (params as { protocolVersion: number }).protocolVersion;
          if (asked === old.protocol) {
            reply({
              protocolVersion: old.protocol,
              server: { name: 'rucher', version: old.version },
            });
          } else {
            server.send(
              encodeLine(
                failure(id, {
                  code: ERROR_CODES.PROTOCOL_MISMATCH,
                  message: 'mismatch',
                  data: {
                    server: old.protocol,
                    client: asked,
                    ...(old.details
                      ? { version: old.version, runners: old.runners, busy: old.details.busy }
                      : {}),
                  },
                }),
              ),
            );
          }
        } else if (method === 'server.status') reply({ ...status, runners: old.runners });
        else if (method === 'server.stop') {
          reply({ stopping: true, runners: old.runners });
          queueMicrotask(() => server.close());
        }
      });
      return Promise.resolve(client);
    },
    startServer() {
      log.push('startServer');
      started = true;
      return Promise.resolve();
    },
    version: () => Promise.resolve(options.version ?? '0.1.0-beta.1'),
    notify: () => {},
    editText: () => Promise.resolve(null),
  };
  if (options.cli !== undefined) {
    platform.cliVersion = () => {
      log.push('cliVersion');
      return options.cli === 'missing'
        ? Promise.reject(new Error('unknown command version'))
        : Promise.resolve(options.cli!);
    };
  }
  return { platform, log };
}

async function flush(): Promise<void> {
  for (let index = 0; index < 50; index++) await Promise.resolve();
}

const newCli = { version: '0.8.0', protocolVersion: PROTOCOL_VERSION };

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test('an older server with no live runner is restarted without asking', async () => {
  const { platform, log } = setup(
    { protocol: 1, version: '0.7.0', runners: 0, details: { busy: 0 } },
    { cli: newCli },
  );
  const desk = createDesk(platform);
  await desk.start();
  await vi.waitFor(() => expect(desk.state.connection).toBe('open'));
  expect(desk.state.gate).toBeNull();
  expect(desk.state.error).toBeNull();
  expect(log).toEqual(['initialize', 'cliVersion', 'initialize', 'server.stop', 'startServer']);
  desk.stop();
});

test('a server without details is probed for its runners: none, restarted without asking', async () => {
  const { platform, log } = setup({ protocol: 1, version: '0.7.0', runners: 0 }, { cli: newCli });
  const desk = createDesk(platform);
  await desk.start();
  await vi.waitFor(() => expect(desk.state.connection).toBe('open'));
  expect(log).toContain('server.status');
  expect(log).toContain('server.stop');
  expect(log.indexOf('server.status')).toBeLessThan(log.indexOf('startServer'));
  desk.stop();
});

test('live runners ask first; cancel keeps the server, restart stops and starts it', async () => {
  const { platform, log } = setup(
    { protocol: 1, version: '0.7.0', runners: 3, details: { busy: 2 } },
    { cli: newCli },
  );
  const desk = createDesk(platform);
  await desk.start();
  await flush();
  expect(desk.state.gate).toEqual({
    kind: 'restart',
    server: '0.7.0',
    agents: 3,
    declined: false,
  });
  expect(log).not.toContain('server.stop');
  const html = await renderToString(createSSRApp(VersionGate, { desk }));
  expect(html).toContain('Server 0.7.0 is older than this app.');
  expect(html).toContain('3 agents will stop.');

  desk.declineRestart();
  expect(log).not.toContain('server.stop');
  expect(await renderToString(createSSRApp(VersionGate, { desk }))).toContain('was not restarted');

  await desk.restartServer();
  await vi.waitFor(() => expect(desk.state.connection).toBe('open'));
  expect(log).toContain('server.stop');
  expect(log).toContain('startServer');
  expect(desk.state.gate).toBeNull();
  desk.stop();
});

test('a server without details and with runners asks, counting its runners', async () => {
  const { platform } = setup({ protocol: 1, version: '0.7.0', runners: 1 });
  const desk = createDesk(platform);
  await desk.start();
  await flush();
  expect(desk.state.gate).toMatchObject({ kind: 'restart', agents: 1 });
  expect(await renderToString(createSSRApp(VersionGate, { desk }))).toContain('1 agent will stop.');
  desk.stop();
});

test('an older CLI is warned about before anything is stopped', async () => {
  for (const cli of [{ version: '0.6.0', protocolVersion: 1 }, 'missing'] as const) {
    const { platform, log } = setup(
      { protocol: 1, version: '0.7.0', runners: 0, details: { busy: 0 } },
      { cli },
    );
    const desk = createDesk(platform);
    await desk.start();
    await flush();
    expect(desk.state.gate).toMatchObject({ kind: 'cli', app: '0.1.0-beta.1' });
    expect(log).not.toContain('server.stop');
    expect(log).not.toContain('startServer');
    const html = await renderToString(createSSRApp(VersionGate, { desk }));
    expect(html).toContain('npm i -g @rucher/cli@beta');
    expect(html).toContain('0.1.0-beta.1');
    desk.stop();
  }
});

test('a CLI updated while the app is open restarts the server and connects', async () => {
  vi.useFakeTimers();
  for (const cli of [{ version: '0.6.0', protocolVersion: 1 }, 'missing'] as const) {
    const options: { cli: CliVersion | 'missing' } = { cli };
    const { platform, log } = setup(
      { protocol: 1, version: '0.7.0', runners: 0, details: { busy: 0 } },
      options,
    );
    const desk = createDesk(platform);
    await desk.start();
    await vi.advanceTimersByTimeAsync(CLI_RECHECK_MS);
    expect(desk.state.gate?.kind).toBe('cli');
    expect(log).not.toContain('server.stop');

    options.cli = newCli;
    await vi.advanceTimersByTimeAsync(CLI_RECHECK_MS);
    expect(desk.state.gate).toBeNull();
    expect(desk.state.connection).toBe('open');
    expect(log.filter((method) => method === 'server.stop')).toHaveLength(1);
    expect(log.filter((method) => method === 'startServer')).toHaveLength(1);
    desk.stop();
  }
});

test('a restart that brings an older server again warns about the CLI, no loop', async () => {
  const { platform, log } = setup(
    { protocol: 1, version: '0.7.0', runners: 0, details: { busy: 0 } },
    { stillOld: true },
  );
  const desk = createDesk(platform);
  await desk.start();
  await vi.waitFor(() => expect(desk.state.gate?.kind).toBe('cli'));
  expect(desk.state.gate).toEqual({ kind: 'cli', cli: '0.7.0', app: '0.1.0-beta.1' });
  expect(log.filter((method) => method === 'startServer')).toHaveLength(1);
  expect(log.filter((method) => method === 'server.stop')).toHaveLength(1);
  desk.stop();
});

test('a server or a CLI newer than the app asks for an app update, no restart', async () => {
  const newer = setup({
    protocol: PROTOCOL_VERSION + 1,
    version: '0.9.0',
    runners: 1,
    details: { busy: 1 },
  });
  const desk = createDesk(newer.platform);
  await desk.start();
  await flush();
  expect(desk.state.gate).toEqual({ kind: 'app', server: '0.9.0', app: '0.1.0-beta.1' });
  expect(newer.log).not.toContain('server.stop');
  expect(await renderToString(createSSRApp(VersionGate, { desk }))).toContain('update the app');
  desk.stop();

  const cli = setup(
    { protocol: 1, version: '0.7.0', runners: 0 },
    { cli: { version: '0.9.0', protocolVersion: PROTOCOL_VERSION + 1 } },
  );
  const other = createDesk(cli.platform);
  await other.start();
  await flush();
  expect(other.state.gate).toMatchObject({ kind: 'app', server: '0.9.0' });
  expect(cli.log).not.toContain('server.stop');
  other.stop();
});

test('a result that fails its schema shows one short line and logs the details', async () => {
  const platform: Platform = {
    ...setup({ protocol: PROTOCOL_VERSION, version: '0.8.0', runners: 0 }).platform,
    connect() {
      const [client, server] = memoryTransportPair();
      server.onLine((line) => {
        const message = parseLine(line);
        if (message.kind !== 'request') return;
        const { id, method } = message.message;
        const result =
          method === 'initialize'
            ? { protocolVersion: PROTOCOL_VERSION, server: { name: 'rucher', version: '0.7.0' } }
            : {};
        server.send(encodeLine(success(id, result)));
      });
      return Promise.resolve(client);
    },
  };
  const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
  const desk = createDesk(platform);
  await desk.start();
  expect(desk.state.error).toMatch(
    /^[a-z.]+: server and app versions differ, restart the server or update$/,
  );
  expect(desk.state.error).not.toContain('\n');
  expect(spy).toHaveBeenCalled();
  expect(String(spy.mock.calls[0]![0])).toContain('Invalid');
  desk.stop();
});
