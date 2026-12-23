// What a call did (`text`) or is doing (`now`); `{n}` in `many` counts the calls, one per `key`.
export type ToolWording = (input: Record<string, unknown>) => {
  text: string;
  now: string;
  many: string;
  key?: string;
};

function nameOf({ name }: Record<string, unknown>): string | undefined {
  return typeof name === 'string' && name !== '' ? name : undefined;
}

export function said(text: string, now: string, many = text): ToolWording {
  return () => ({ text, now, many });
}

export function on(done: string, doing: string, noun: string, many: string): ToolWording {
  return (input) => {
    const object = nameOf(input) ?? noun;
    const join = (verb: string) => (object ? `${verb} ${object}` : verb);
    return { text: join(done), now: join(doing), many };
  };
}

// For a `many` that counts what the calls are about: two on one of them count once.
export function counted(wording: ToolWording): ToolWording {
  return (input) => {
    const key = nameOf(input);
    return { ...wording(input), ...(key === undefined ? {} : { key }) };
  };
}

export const askedToStop: ToolWording = (input) => {
  const name = nameOf(input);
  const { job } = input;
  if (typeof job === 'number' || typeof job === 'string') {
    const text = `the agents of job ${job}`;
    return {
      text: `asked ${text} to stop`,
      now: `asking ${text} to stop`,
      many: 'asked the agents of {n} jobs to stop',
      key: String(job),
    };
  }
  const who = name ?? 'the running agents';
  return {
    text: `asked ${who} to stop`,
    now: `asking ${who} to stop`,
    ...(name === undefined
      ? { many: `asked ${who} to stop` }
      : { many: 'asked {n} agents to stop', key: name }),
  };
};
