import type { SettingRow } from '@rucher/protocol';
import type { Times } from '../chat/times.ts';
import type { Layout } from '../layout/layout.ts';
import type { VimStore } from '../ui/vim.ts';

export const INTERFACE_KEYS = ['gui.vim', 'gui.left', 'gui.right', 'gui.times'] as const;
export type InterfaceKey = (typeof INTERFACE_KEYS)[number];

export interface Device {
  vim: VimStore;
  layout: Layout;
  times: Times;
}

const ROWS: {
  key: InterfaceKey;
  label: string;
  explanation: string;
  on: (device: Device) => boolean;
}[] = [
  {
    key: 'gui.vim',
    label: 'Vim mode',
    explanation: 'Vim keys in every text field. Same setting as /gui vim.',
    on: (device) => device.vim.on,
  },
  {
    key: 'gui.left',
    label: 'Sessions panel',
    explanation: 'Show the list of sessions on the left. Alt+S does the same.',
    on: (device) => !device.layout.hidden.left,
  },
  {
    key: 'gui.right',
    label: 'Jobs panel',
    explanation: 'Show what is waiting, the jobs and the specs on the right. Alt+D does the same.',
    on: (device) => !device.layout.hidden.right,
  },
  {
    key: 'gui.times',
    label: 'Always show times',
    explanation: 'Show the time of every item in the thread, not only on hover.',
    on: (device) => device.times.shown,
  },
];

const DEFAULTS: Record<InterfaceKey, boolean> = {
  'gui.vim': false,
  'gui.left': true,
  'gui.right': true,
  'gui.times': false,
};

export function isInterfaceKey(key: string): key is InterfaceKey {
  return (INTERFACE_KEYS as readonly string[]).includes(key);
}

export function interfaceValue(device: Device, key: InterfaceKey): boolean {
  return ROWS.find((row) => row.key === key)!.on(device);
}

export function setInterface(device: Device, key: InterfaceKey, on: boolean): void {
  if (key === 'gui.vim' && device.vim.on !== on) device.vim.toggle();
  if (key === 'gui.left') device.layout.hidden.left = !on;
  if (key === 'gui.right') device.layout.hidden.right = !on;
  if (key === 'gui.times' && device.times.shown !== on) device.times.toggle();
}

export function interfaceRows(device: Device): SettingRow[] {
  return ROWS.map((row) => {
    const value = row.on(device);
    const changed = value !== DEFAULTS[row.key];
    return {
      key: row.key,
      label: row.label,
      explanation: row.explanation,
      category: 'interface',
      group: null,
      control: 'switch',
      values: null,
      value,
      source: { level: changed ? 'global' : 'default', origin: changed ? 'key' : 'default' },
      default: DEFAULTS[row.key],
      inherited: DEFAULTS[row.key],
      version: null,
      error: null,
      locked: null,
      unit: null,
      placeholder: null,
      input: null,
      typed: null,
      parts: null,
      columns: null,
      fixed: null,
      choices: null,
      reading: null,
      sourceText: changed ? 'Set on this device.' : 'Default.',
      changed,
      reset: changed ? 'Back to default' : null,
    };
  });
}
