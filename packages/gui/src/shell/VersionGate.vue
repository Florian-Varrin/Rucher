<script setup lang="ts">
import { computed } from 'vue';
import type { Desk } from '../desk/store.ts';
import { manualCommand, type UpdatePlan } from '../desk/update.ts';

const props = defineProps<{ desk: Desk; saveUnsent: () => Promise<boolean> }>();

const STEPS: Record<string, string> = {
  download: 'Downloading the app',
  stop: 'Stopping the server',
  password: 'Waiting for your password',
  cli: 'Installing the CLI',
  app: 'Installing the app',
  start: 'Starting the server',
};

const update = computed(() => props.desk.state.update);
// An update under way or over says more than the warning it answers.
const progress = computed(() =>
  ['running', 'confirm', 'ended', 'unknown'].includes(update.value?.phase ?? '')
    ? update.value
    : null,
);
const gate = computed(() => {
  const { gate } = props.desk.state;
  if (gate?.kind === 'cli' && progress.value) return null;
  if (gate?.kind === 'app' && progress.value?.phase === 'ended' && progress.value.restart) {
    return null;
  }
  return gate;
});

function changes({ cli, app }: UpdatePlan): string {
  return [
    ...(cli.change ? [`CLI ${cli.installed} → ${cli.target}`] : [`CLI ${cli.installed} stays`]),
    ...(app.change ? [`app ${app.installed} → ${app.target}`] : []),
  ].join(', ');
}

async function retry(): Promise<void> {
  await props.desk.updates.dismiss();
  if (props.desk.state.gate?.kind === 'cli') await props.desk.updates.look();
}
</script>

<template>
  <div
    v-if="gate || progress || desk.state.beingUpdated"
    class="gate"
    role="alert"
    data-testid="version-gate"
  >
    <p v-if="desk.state.beingUpdated && !progress" data-testid="gate-being-updated">
      Rucher is being updated: the app reconnects once it is done.
    </p>
    <template v-if="gate?.kind === 'restart'">
      <p data-testid="gate-restart">
        Server {{ gate.server }} is older than this app.
        <template v-if="gate.declined">It was not restarted.</template>
        <template v-else>
          Restart it?
          <template v-if="gate.agents === null">Running agents will stop.</template>
          <template v-else
            >{{ gate.agents }} {{ gate.agents === 1 ? 'agent' : 'agents' }} will stop.</template
          >
        </template>
      </p>
      <button type="button" data-testid="gate-restart-yes" @click="desk.restartServer()">
        Restart
      </button>
      <button
        v-if="!gate.declined"
        type="button"
        data-testid="gate-restart-no"
        @click="desk.declineRestart()"
      >
        Cancel
      </button>
    </template>
    <template v-else-if="gate?.kind === 'cli'">
      <p data-testid="gate-cli">
        The installed CLI ({{ gate.cli }}) is older than this app {{ gate.app
        }}<template v-if="!update"
          >: run <code>{{ manualCommand(gate.cli, gate.app) }}</code
          >, the app then reconnects by itself.</template
        ><template v-else>.</template>
      </p>
      <p v-if="update?.phase === 'checking'" data-testid="update-checking">
        Looking for the update…
      </p>
      <template v-else-if="update?.phase === 'offer'">
        <p data-testid="update-offer">
          {{ changes(update.plan) }}.
          <template v-if="update.plan.app.downgrade">
            This installs an older app, to match the CLI.
          </template>
          <template v-if="update.plan.password">Your password will be asked.</template>
        </p>
        <button type="button" data-testid="update-start" @click="desk.updates.start(false)">
          {{
            update.plan.app.downgrade
              ? `Update with the older app ${update.plan.app.target}`
              : 'Update'
          }}
        </button>
      </template>
      <p v-else-if="update?.phase === 'manual'" data-testid="update-manual">
        It cannot be updated from here: run
        <code>{{
          update.upToDate ? manualCommand(gate.app) : manualCommand(gate.cli, gate.app)
        }}</code
        >, the app then reconnects by itself.
        <span v-if="update.reason" class="detail">{{ update.reason }}</span>
      </p>
      <template v-else-if="update?.phase === 'refused'">
        <p class="said" data-testid="update-refused">{{ update.message }}</p>
        <p>
          To update by hand: <code>{{ manualCommand(gate.cli, gate.app) }}</code>
        </p>
        <button type="button" data-testid="update-retry" @click="retry()">Check again</button>
      </template>
    </template>
    <p v-else-if="gate" data-testid="gate-app">
      This app {{ gate.app }} is older than the server {{ gate.server }}: update the app.
    </p>

    <template v-if="progress?.phase === 'running'">
      <p role="status" data-testid="update-running">
        Updating Rucher: {{ STEPS[progress.step ?? ''] ?? 'starting' }}…
        <template v-if="progress.stuck">Nothing new for several minutes.</template>
        <template v-if="progress.released && !desk.state.beingUpdated">
          The app no longer waits for it.
        </template>
      </p>
      <p v-if="progress.released && desk.state.beingUpdated" data-testid="update-blocking">
        The server cannot start until the update ends. To end it, stop its process<template
          v-if="progress.pid !== null"
        >
          (<code>kill -9 {{ progress.pid }}</code
          >)</template
        >
        or restart the machine, which can leave the install unfinished. The app then reconnects by
        itself.
      </p>
      <button
        v-if="progress.cancellable"
        type="button"
        data-testid="update-cancel"
        @click="desk.updates.cancel()"
      >
        Cancel
      </button>
      <button
        v-if="progress.stuck"
        type="button"
        data-testid="update-release"
        @click="desk.updates.release()"
      >
        Connect anyway
      </button>
    </template>
    <template v-else-if="progress?.phase === 'confirm'">
      <p class="said" data-testid="update-confirm">
        <template v-if="progress.count !== null">{{ progress.count }} at work. </template
        >{{ progress.message }}
      </p>
      <button type="button" data-testid="update-yes" @click="desk.updates.start(true)">
        Update anyway
      </button>
      <button type="button" data-testid="update-no" @click="retry()">Cancel</button>
    </template>
    <template v-else-if="progress?.phase === 'ended'">
      <div data-testid="update-ended">
        <p class="said">{{ progress.result.message }}</p>
        <template v-if="progress.result.finish.length > 0">
          <p>To finish by hand:</p>
          <p v-for="command in progress.result.finish" :key="command">
            <code>{{ command }}</code>
          </p>
        </template>
      </div>
      <p v-if="progress.problem" data-testid="update-problem">{{ progress.problem }}</p>
      <button
        v-if="progress.restart"
        type="button"
        data-testid="update-restart"
        @click="desk.updates.restartApp(saveUnsent)"
      >
        Restart the app
      </button>
      <button
        v-if="progress.result.status !== 'updated'"
        type="button"
        data-testid="update-retry"
        @click="retry()"
      >
        Try again
      </button>
      <button v-else type="button" data-testid="update-dismiss" @click="retry()">Dismiss</button>
    </template>
    <template v-else-if="progress?.phase === 'unknown'">
      <p data-testid="update-unknown">
        The app cannot know how the update ended. Run <code>rucher update --check</code> in a
        terminal to see what is left.
        <span v-if="progress.errors" class="detail">{{ progress.errors }}</span>
      </p>
      <button type="button" data-testid="update-dismiss" @click="retry()">Dismiss</button>
    </template>
  </div>
</template>

<style scoped>
.gate {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  padding: 0.3rem 1rem;
  color: var(--warning);
  font-size: var(--fs);
}
.gate p {
  margin: 0;
}
.gate button {
  padding: 2px 10px;
}
.said,
.detail {
  white-space: pre-line;
}
.detail {
  display: block;
  opacity: 0.8;
}
code {
  font-family: var(--mono);
  user-select: text;
}
</style>
