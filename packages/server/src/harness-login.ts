import {
  ERROR_CODES,
  type Harness,
  type HarnessId,
  type HarnessLoginStatus,
  type LoginState,
  ProtocolError,
} from '@rucher/protocol';
import type { GrokBuildHarness, LoginInfo } from '@rucher/harness-grok-build';

const TEXT: Record<LoginState, { status: string; action: HarnessLoginStatus['action'] }> = {
  out: { status: 'Not signed in', action: { id: 'login', label: 'Sign in' } },
  wait: { status: 'Waiting for the browser', action: { id: 'cancel', label: 'Cancel' } },
  in: { status: 'Signed in', action: { id: 'login', label: 'Sign in again' } },
  expired: { status: 'Sign-in expired', action: { id: 'login', label: 'Sign in again' } },
  env: { status: 'From the environment', action: null },
};

function grokOf(harness: Harness | undefined): GrokBuildHarness | undefined {
  return harness && 'loginStatus' in harness ? (harness as GrokBuildHarness) : undefined;
}

export async function harnessPageStatus(harness: Harness): Promise<HarnessLoginStatus> {
  const grok = grokOf(harness);
  if (!grok) return claudeStatus(harness);
  return shown(harness, await grok.loginStatus());
}

function shown(
  harness: Harness,
  info: Pick<LoginInfo, 'state' | 'variable' | 'error'>,
): HarnessLoginStatus {
  const installed = !!harness.binary;
  const words = TEXT[info.state];
  return {
    harness: harness.id,
    state: info.state,
    variable: info.variable,
    installed,
    version: harness.binary?.version ?? null,
    error: info.error,
    status: installed ? words.status : 'Not installed',
    action: installed ? words.action : null,
  };
}

function claudeStatus(harness: Harness): HarnessLoginStatus {
  const installed = !!harness.binary;
  return {
    harness: harness.id,
    state: installed ? 'in' : 'out',
    variable: null,
    installed,
    version: harness.binary?.version ?? null,
    error: installed ? null : 'Claude Code is not installed',
    status: installed ? 'Claude Code signs in on its own' : 'Not installed',
    action: null,
  };
}

export function harnessLoginHandlers(options: {
  of: (id: HarnessId) => Harness | undefined;
  reread: () => Promise<void>;
  emit: (status: HarnessLoginStatus) => void;
  log: (line: string) => void;
}) {
  const held = (id: HarnessId) => {
    const harness = options.of(id);
    if (!harness) {
      throw new ProtocolError(ERROR_CODES.INVALID_PARAMS, `This server does not hold ${id}`);
    }
    return harness;
  };
  const tell = (harness: Harness, info: LoginInfo) => {
    const status = shown(harness, info);
    options.emit(status);
    return status;
  };
  return {
    'harness.loginStatus': async (params: { harness: HarnessId }) => {
      const harness = held(params.harness);
      const grok = grokOf(harness);
      if (!grok) return claudeStatus(harness);
      return shown(harness, await grok.loginStatus());
    },
    'harness.login': async (params: { harness: HarnessId }) => {
      const harness = held(params.harness);
      const grok = grokOf(harness);
      if (!grok) {
        throw new ProtocolError(ERROR_CODES.NOT_SUPPORTED, `${params.harness} signs in on its own`);
      }
      const started = await grok.login();
      const status = tell(harness, started);
      if (started.state === 'wait') {
        void grok.loginSettled().then(async (done) => {
          tell(harness, done);
          options.log(`grok-build sign-in ${done.state}`);
          await options.reread();
        });
      } else if (started.state === 'in') {
        await options.reread();
      }
      return status;
    },
    'harness.loginCancel': async (params: { harness: HarnessId }) => {
      const harness = held(params.harness);
      const grok = grokOf(harness);
      if (!grok) {
        throw new ProtocolError(ERROR_CODES.NOT_SUPPORTED, `${params.harness} signs in on its own`);
      }
      const done = await grok.loginCancel();
      return tell(harness, done);
    },
  };
}
