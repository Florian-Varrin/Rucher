import type { Registry } from '../shell/actions.ts';

const NO_IMAGE = 'A preset takes no image: remove it to launch.';
const UNREAD = 'The presets could not be read: send it again.';

export interface PresetField {
  presets: () => Registry<unknown>['presets'];
  field: { readonly text: string; readonly images: readonly unknown[] };
  // The conversation shown.
  key: () => string | null;
  launched: (key: string, text: string) => void;
  say: (why: string | null) => void;
}

/** What the message field does with a line that names a preset. */
export function createPresetSend(ui: PresetField) {
  let launching = false;
  return {
    // Until the presets are read, a `/name` line may be one of them. False: it stays in the field.
    async ready(
      line: string,
      key: string,
      hasCommand: (name: string) => Promise<boolean>,
    ): Promise<boolean> {
      const presets = ui.presets();
      if (!presets?.ready) return true;
      const typed = ui.field.text;
      const name = /^\/(\S*)/.exec(line.trim())?.[1] ?? '';
      const goes = (await presets.ready()) || (await hasCommand(name));
      if (ui.key() !== key || ui.field.text !== typed) return false;
      if (!goes) ui.say(UNREAD);
      return goes;
    },
    async launch({ name, mission }: { name: string; mission: string }, key: string): Promise<void> {
      const presets = ui.presets();
      if (!presets || launching) return;
      if (ui.field.images.length > 0) return ui.say(NO_IMAGE);
      const typed = ui.field.text;
      ui.say(null);
      launching = true;
      const why = await presets.launch(name, mission, typed).finally(() => (launching = false));
      if (!why) ui.launched(key, typed);
      else if (ui.key() === key) ui.say(why);
    },
    // Whether a queued message rewritten as `text` would be a launch.
    launches(text: string): boolean {
      const word = text.split(/\s/)[0];
      return (
        ui.presets()?.list.some(({ name, refusal }) => !refusal && word === `/${name}`) === true
      );
    },
  };
}
