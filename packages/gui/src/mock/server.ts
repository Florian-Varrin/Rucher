import {
  encodeLine,
  ERROR_CODES,
  failure,
  type MethodName,
  type MethodResult,
  notification,
  parseLine,
  PROTOCOL_VERSION,
  success,
  type Transport,
} from '@rucher/protocol';
import configShow from '@rucher/protocol/fixtures/config.show.json' with { type: 'json' };
import serverStatus from '@rucher/protocol/fixtures/server.status.json' with { type: 'json' };
import sessionList from '@rucher/protocol/fixtures/session.list.json' with { type: 'json' };
import snapshot from '@rucher/protocol/fixtures/state.snapshot.json' with { type: 'json' };
import workspaceList from '@rucher/protocol/fixtures/workspace.list.json' with { type: 'json' };

type Snapshot = MethodResult<'state.snapshot'>;

const CANNED: Partial<Record<MethodName, unknown>> = {
  'config.show': configShow.response.result,
  'server.status': serverStatus.response.result,
  'session.list': sessionList.response.result,
  'workspace.list': workspaceList.response.result,
};

// A server answering from the protocol's fixtures, in the page: states without a real server.
// Resolving a permission is the one write it plays, so the pupitre can be clicked.
export function serveMock(
  transport: Transport,
  state: Snapshot = structuredClone(snapshot.response.result) as Snapshot,
): void {
  const emit = (method: string, params: Record<string, unknown>) =>
    transport.send(encodeLine(notification(method, params)));

  function handle(method: string, params: Record<string, unknown>): unknown {
    switch (method) {
      case 'initialize':
        return { protocolVersion: PROTOCOL_VERSION, server: { name: 'rucher', version: 'mock' } };
      case 'state.snapshot':
        return state;
      case 'state.subscribe':
        return { seq: state.seq, resync: false };
      case 'permission.resolve': {
        const runner = state.runners.find((item) =>
          item.permissions.some((permission) => permission.id === params.id),
        );
        if (!runner) return { resolved: false };
        runner.permissions = runner.permissions.filter((permission) => permission.id !== params.id);
        runner.activity = 'working';
        queueMicrotask(() =>
          emit('permission.resolved', {
            session: runner.session,
            id: params.id,
            decision: params.decision,
          }),
        );
        return { resolved: true };
      }
    }
    if (method in CANNED) return CANNED[method as MethodName];
    throw new Error(`${method} is not mocked`);
  }

  transport.onLine((line) => {
    const message = parseLine(line);
    if (message.kind !== 'request') return;
    const { id, method, params } = message.message;
    try {
      transport.send(
        encodeLine(success(id, handle(method, (params ?? {}) as Record<string, unknown>))),
      );
    } catch (error) {
      transport.send(
        encodeLine(
          failure(id, { code: ERROR_CODES.NOT_SUPPORTED, message: (error as Error).message }),
        ),
      );
    }
  });
}
