export interface Key {
  name?: string | undefined;
  sequence?: string | undefined;
  ctrl?: boolean | undefined;
}

export function isQuitKey(key: Key): boolean {
  return key.name === 'q' || (key.ctrl === true && key.name === 'c');
}
