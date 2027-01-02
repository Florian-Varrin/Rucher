<script setup lang="ts">
import { computed, nextTick, ref, watch } from 'vue';
import type { Desk } from '../desk/store.ts';
import type { Settings } from '../settings/store.ts';
import { clickOutside } from '../ui/outside.ts';
import type { Machine } from './machine.ts';
import MachineDetails from './MachineDetails.vue';
import RoomBar from './RoomBar.vue';

const props = defineProps<{ desk: Desk; machine: Machine; settings: Settings }>();

const room = computed(() => props.desk.state.snapshot?.room);
const gauge = computed(() => room.value?.gauge);
const shares = computed(() => room.value?.shares);
const connected = computed(() => props.desk.state.connection === 'open');
const tight = computed(() => gauge.value !== undefined && gauge.value.state !== 'normal');
const open = computed(() => props.machine.state.open);

const button = ref<HTMLButtonElement | null>(null);
const dialog = ref<HTMLDialogElement | null>(null);
const outside = clickOutside(() => dialog.value?.close());

watch(open, async (now) => {
  await nextTick();
  if (!now) dialog.value?.close();
  else if (dialog.value && !dialog.value.open) {
    // Right under the gauge, whatever bands are above it.
    const under = (button.value?.getBoundingClientRect().bottom ?? 0) + 6;
    dialog.value.style.setProperty('--under', `${under}px`);
    dialog.value.showModal();
  }
});
// The server tells no room any more: nothing is left to show.
watch(gauge, (now) => !now && props.machine.hide());

function closed(): void {
  // Opened again before the event came.
  if (dialog.value?.open) return;
  props.machine.hide();
  button.value?.focus();
}

async function changeMaximum(): Promise<void> {
  dialog.value?.close();
  props.machine.hide();
  await props.settings.show(null);
  await props.settings.setCategory('machine');
}
</script>

<template>
  <template v-if="gauge && shares">
    <button
      ref="button"
      type="button"
      class="gauge"
      :class="{ tight, away: !connected }"
      data-testid="machine-gauge"
      :data-state="gauge.state"
      aria-haspopup="dialog"
      :aria-expanded="open"
      title="Room on this machine (Alt+M)"
      @click="machine.show()"
    >
      <span class="label">Machine</span>
      <RoomBar class="bar" :shares="shares" :tight="tight" />
      <span class="value">{{ gauge.text }}</span>
      <span v-if="room?.reduced" class="why">{{ room.reduced.short }}</span>
    </button>
    <dialog
      ref="dialog"
      aria-labelledby="machine-title"
      data-testid="machine-details"
      @close="closed"
      @mousedown="outside.press"
      @mouseup="outside.release"
    >
      <MachineDetails
        v-if="open"
        :desk="desk"
        :machine="machine"
        @close="dialog?.close()"
        @maximum="changeMaximum"
      />
    </dialog>
  </template>
</template>

<style scoped>
.gauge {
  align-self: center;
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  height: 36px;
  padding: 0 10px;
  border: 0;
  border-radius: 8px;
  background: none;
  font-size: var(--fs);
  white-space: nowrap;
}
.gauge:hover,
.gauge[aria-expanded='true'] {
  background: var(--selected);
}
.away {
  opacity: 0.5;
}
.label,
.why {
  color: var(--muted);
}
.bar {
  flex: none;
  width: 96px;
}
.value {
  font-weight: 500;
}
.tight .value {
  color: var(--accent);
}
.why {
  overflow: hidden;
  text-overflow: ellipsis;
}
@media (max-width: 800px) {
  .why {
    display: none;
  }
}
@media (max-width: 720px) {
  .label {
    display: none;
  }
  .bar {
    width: 56px;
  }
}
dialog {
  position: fixed;
  inset: var(--under) 12px auto auto;
  width: min(480px, calc(100% - 24px));
  max-width: none;
  max-height: calc(100% - var(--under) - 12px);
  box-sizing: border-box;
  margin: 0;
  padding: 0;
  border-radius: 14px;
  box-shadow: 0 20px 60px rgb(0 0 0 / 0.55);
}
dialog::backdrop {
  background: transparent;
}
</style>
