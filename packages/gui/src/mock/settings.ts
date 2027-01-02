import type { MethodResult, SettingRow } from '@rucher/protocol';
import harnessLogin from '@rucher/protocol/fixtures/harness.login.json' with { type: 'json' };
import harnessLoginCancel from '@rucher/protocol/fixtures/harness.loginCancel.json' with { type: 'json' };
import harnessLoginStatus from '@rucher/protocol/fixtures/harness.loginStatus.json' with { type: 'json' };
import instructionsList from '@rucher/protocol/fixtures/instructions.list.json' with { type: 'json' };
import instructionsListGlobal from '@rucher/protocol/fixtures/instructions.list.global.json' with { type: 'json' };
import instructionsShow from '@rucher/protocol/fixtures/instructions.show.json' with { type: 'json' };
import kindsCheck from '@rucher/protocol/fixtures/kinds.check.json' with { type: 'json' };
import kindsCustomize from '@rucher/protocol/fixtures/kinds.customize.json' with { type: 'json' };
import kindsDelete from '@rucher/protocol/fixtures/kinds.delete.json' with { type: 'json' };
import kindsOriginal from '@rucher/protocol/fixtures/kinds.original.json' with { type: 'json' };
import kindsRename from '@rucher/protocol/fixtures/kinds.rename.json' with { type: 'json' };
import kindsSave from '@rucher/protocol/fixtures/kinds.save.json' with { type: 'json' };
import kindsShow from '@rucher/protocol/fixtures/kinds.show.json' with { type: 'json' };
import kindsUndo from '@rucher/protocol/fixtures/kinds.undo.json' with { type: 'json' };
import presetsCheck from '@rucher/protocol/fixtures/presets.check.json' with { type: 'json' };
import presetsCustomize from '@rucher/protocol/fixtures/presets.customize.json' with { type: 'json' };
import presetsDelete from '@rucher/protocol/fixtures/presets.delete.json' with { type: 'json' };
import presetsOriginal from '@rucher/protocol/fixtures/presets.original.json' with { type: 'json' };
import presetsRename from '@rucher/protocol/fixtures/presets.rename.json' with { type: 'json' };
import presetsSave from '@rucher/protocol/fixtures/presets.save.json' with { type: 'json' };
import presetsShow from '@rucher/protocol/fixtures/presets.show.json' with { type: 'json' };
import presetsUndo from '@rucher/protocol/fixtures/presets.undo.json' with { type: 'json' };
import settingsList from '@rucher/protocol/fixtures/settings.list.json' with { type: 'json' };
import settingsListGlobal from '@rucher/protocol/fixtures/settings.list.global.json' with { type: 'json' };
import { NOT_HANDLED } from './gestures.ts';

type Page = MethodResult<'settings.list'>;
type Write = MethodResult<'settings.set'>;
type ResetView = Pick<
  SettingRow,
  'value' | 'typed' | 'source' | 'sourceText' | 'changed' | 'reset'
>;

const clone = <T>(value: T): T => structuredClone(value);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

function workspacePage(name: string): Page {
  const page = clone(settingsList.response.result as Page);
  page.workspace = name;
  page.file.path = `/home/dev/.config/rucher/workspaces/${name}/workspace.json`;
  return page;
}

function inheritedView(row: SettingRow, workspace: boolean, typed: string | null): ResetView {
  const fromDefault = same(row.inherited, row.default);
  return {
    value: clone(row.inherited),
    typed: typeof row.inherited === 'string' ? row.inherited : typed,
    source: fromDefault
      ? { level: 'default', origin: 'default' }
      : { level: 'global', origin: 'key' },
    sourceText: fromDefault ? 'Default.' : workspace ? 'From the global config.' : 'Set here.',
    changed: false,
    reset: null,
  };
}

function moveRoom(row: SettingRow): void {
  const room = row.room;
  if (!room) return;
  room.custom = typeof row.value === 'string';
  const percent = room.custom ? Number.parseInt(String(row.value), 10) : 100;
  const choice = room.choices.find((one) => one.percent === percent);
  if (choice) Object.assign(room, { current: { ...choice, note: null }, position: percent });
}

export function createSettingsMock() {
  const global = clone(settingsListGlobal.response.result as Page);
  const pages = new Map<string, Page>([['shop', workspacePage('shop')]]);
  const resets = new Map<string, Map<string, ResetView>>();
  const undos = new Map<string, SettingRow>();
  const keys = new Map<string, string>([['typesafe', 'example-key-not-real']]);
  let undoSeq = 0;
  let login: MethodResult<'harness.loginStatus'> = clone(
    harnessLoginStatus.response.result as MethodResult<'harness.loginStatus'>,
  );
  const textKey = (workspace: unknown, id: string) =>
    `${typeof workspace === 'string' ? workspace : ''}\n${id}`;
  const texts = new Map<string, string>([
    ['\nrules/plan.md', 'Plan first\n'],
    ['shop\nAGENTS.md', instructionsShow.response.result.text],
  ]);
  const listed = (workspace: unknown) =>
    clone(
      (typeof workspace === 'string' ? instructionsList : instructionsListGlobal).response.result,
    ) as MethodResult<'instructions.list'>;
  const fileOf = (workspace: unknown, id: string) => {
    const file = listed(workspace).files.find((item) => item.id === id);
    if (!file) throw new Error(`Unknown instruction file: ${id}`);
    return file;
  };

  const typedOf = (page: Page, key: string) =>
    page.settings.find((row) => row.key === key)?.typed ??
    global.settings.find((row) => row.key === key)?.typed ??
    null;

  const remember = (id: string, page: Page, workspace: boolean) => {
    const views = new Map<string, ResetView>();
    for (const row of page.settings) {
      views.set(
        row.key,
        row.changed
          ? inheritedView(row, workspace, typedOf(workspace ? global : page, row.key))
          : {
              value: clone(row.value),
              typed: row.typed,
              source: clone(row.source),
              sourceText: row.sourceText,
              changed: false,
              reset: null,
            },
      );
    }
    resets.set(id, views);
  };
  remember('global', global, false);
  remember('shop', pages.get('shop')!, true);

  const pageOf = (workspace: unknown): { id: string; page: Page; workspace: boolean } => {
    if (typeof workspace !== 'string' || workspace.length === 0) {
      return { id: 'global', page: global, workspace: false };
    }
    if (!pages.has(workspace)) {
      const page = workspacePage(workspace);
      pages.set(workspace, page);
      remember(workspace, page, true);
    }
    return { id: workspace, page: pages.get(workspace)!, workspace: true };
  };

  const find = (workspace: unknown, key: string) => {
    const found = pageOf(workspace);
    const setting = found.page.settings.find((row) => row.key === key);
    if (!setting) throw new Error(`No setting ${key}`);
    return { ...found, setting };
  };

  const write = (setting: SettingRow, message: string, token: string | null): Write => ({
    setting: clone(setting),
    undo: token,
    message,
  });

  return (method: string, params: Record<string, unknown>): unknown => {
    switch (method) {
      case 'settings.list': {
        const page = clone(pageOf(params.workspace).page);
        for (const row of page.settings) {
          if (row.control === 'key' && row.value && typeof row.value === 'object') {
            const id = (row.value as { id: string }).id;
            row.value = { ...(row.value as object), set: keys.has(id) && keys.get(id) !== '' };
          }
          if (row.control === 'login') row.value = clone(login);
        }
        return page;
      }
      case 'settings.set': {
        const { id, setting, workspace } = find(params.workspace, String(params.key));
        const token = `${id}:${setting.key}:${++undoSeq}`;
        undos.set(token, clone(setting));
        setting.value = params.value;
        if (typeof params.value === 'string') setting.typed = params.value;
        setting.changed = true;
        setting.source = { level: workspace ? 'workspace' : 'global', origin: 'key' };
        setting.sourceText = 'Set here.';
        setting.reset = workspace ? 'Use the inherited value' : 'Back to default';
        moveRoom(setting);
        return write(
          setting,
          workspace ? 'Saved to workspace.json.' : 'Saved to config.json.',
          token,
        );
      }
      case 'settings.reset': {
        const { id, setting, workspace } = find(params.workspace, String(params.key));
        const token = `${id}:${setting.key}:${++undoSeq}`;
        undos.set(token, clone(setting));
        const view =
          resets.get(id)?.get(setting.key) ?? inheritedView(setting, workspace, setting.typed);
        Object.assign(setting, clone(view));
        moveRoom(setting);
        return write(setting, workspace ? 'Using the inherited value.' : 'Back to default.', token);
      }
      case 'settings.undo': {
        const token = String(params.token);
        const previous = undos.get(token);
        if (!previous) throw new Error(`No undo ${token}`);
        const { page } = find(params.workspace, previous.key);
        const index = page.settings.findIndex((row) => row.key === previous.key);
        page.settings[index] = clone(previous);
        undos.delete(token);
        return write(page.settings[index]!, 'Undone.', null);
      }
      case 'instructions.list':
        return listed(params.workspace);
      case 'instructions.show': {
        const id = String(params.id);
        const listedFile = listed(params.workspace).files.find((item) => item.id === id);
        const text = texts.get(textKey(params.workspace, id)) ?? '';
        const file = listedFile ?? {
          id,
          path: id,
          label: id.replace(/^rules\//, '').replace(/\.md$/, ''),
          editable: true,
          group: 'Rules for every agent',
          note: text ? 'Global' : 'Nothing yet',
          exists: Boolean(text),
        };
        return {
          ...file,
          exists: Boolean(text) || file.exists,
          text,
          revision: String(text.length),
        };
      }
      case 'instructions.save': {
        const id = String(params.id);
        const text = typeof params.text === 'string' ? params.text : '';
        const key = textKey(params.workspace, id);
        const current = texts.get(key) ?? '';
        if (typeof params.revision === 'string' && params.revision !== String(current.length)) {
          throw new Error('The file changed since it was read');
        }
        texts.set(key, text);
        const file = listed(params.workspace).files.find((item) => item.id === id) ?? {
          id,
          path: id,
          label: id.replace(/^rules\//, '').replace(/\.md$/, ''),
          editable: true,
          group: 'Rules for every agent',
          note: 'Global',
          exists: true,
        };
        return {
          ...file,
          exists: true,
          note: file.note ?? 'Global',
          revision: String(text.length),
        };
      }
      case 'instructions.rename': {
        const from = String(params.id);
        const to = String(params.to);
        texts.set(textKey(undefined, to), texts.get(textKey(undefined, from)) ?? '');
        texts.delete(textKey(undefined, from));
        return {
          ...fileOf(undefined, from),
          id: to,
          path: to,
          label: to.replace(/^rules\//, '').replace(/\.md$/, ''),
          revision: '1',
        };
      }
      case 'instructions.delete': {
        const id = String(params.id);
        texts.delete(textKey(undefined, id));
        return { ...fileOf(undefined, id), exists: false, note: 'Nothing yet' };
      }
      case 'presets.show':
        return presetsShow.response.result;
      case 'presets.check':
        return presetsCheck.response.result;
      case 'presets.save':
        return presetsSave.response.result;
      case 'presets.customize':
        return presetsCustomize.response.result;
      case 'presets.delete':
        return presetsDelete.response.result;
      case 'presets.rename':
        return presetsRename.response.result;
      case 'presets.original':
        return presetsOriginal.response.result;
      case 'presets.undo':
        return presetsUndo.response.result;
      case 'kinds.show':
        return kindsShow.response.result;
      case 'kinds.check':
        return kindsCheck.response.result;
      case 'kinds.save':
        return kindsSave.response.result;
      case 'kinds.customize':
        return kindsCustomize.response.result;
      case 'kinds.delete':
        return kindsDelete.response.result;
      case 'kinds.rename':
        return kindsRename.response.result;
      case 'kinds.original':
        return kindsOriginal.response.result;
      case 'kinds.undo':
        return kindsUndo.response.result;
      case 'harness.loginStatus':
        return clone(login);
      case 'harness.login':
        login = clone(harnessLogin.response.result as MethodResult<'harness.login'>);
        return clone(login);
      case 'harness.loginCancel':
        login = clone(harnessLoginCancel.response.result as MethodResult<'harness.loginCancel'>);
        return clone(login);
      case 'keys.set': {
        const id = String(params.id);
        const value = typeof params.value === 'string' ? params.value : '';
        if (value) keys.set(id, value);
        else keys.delete(id);
        return { id, set: value.length > 0 };
      }
      case 'keys.reveal': {
        const id = String(params.id);
        const value = keys.get(id) ?? null;
        return { id, set: value !== null, value, variable: null };
      }
      default:
        return NOT_HANDLED;
    }
  };
}

export type SettingsMock = ReturnType<typeof createSettingsMock>;
