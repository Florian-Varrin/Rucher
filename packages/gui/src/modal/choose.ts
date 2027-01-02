import type { Early } from '../desk/early.ts';
import type { Desk } from '../desk/store.ts';
import { wasTaken } from '../item/series.ts';

export type ChoiceDesk = Pick<Desk, 'request'> & Partial<Pick<Desk, 'early' | 'state'>>;

export const choiceEarly = (desk: ChoiceDesk, session: string, item: string): Early | undefined =>
  desk.early?.state[`${session}/${item}`];

// A step's choice answers the item that waits, as the item itself would. `shown`: its effect shows
// before the reply, so nothing else has to wait for it; `reread`, the view's own read, is then part
// of what is sent.
export function sendChoice(
  desk: ChoiceDesk,
  session: string,
  item: string,
  option: string,
  reread: () => Promise<unknown>,
): { shown: boolean; sent: Promise<unknown> } {
  const waiting = () => {
    const view = desk.state?.snapshot?.workspaces
      .flatMap((workspace) => workspace.sessions)
      .find((one) => one.id === session);
    return [...(view?.pending ?? []), ...(view?.aside ?? [])].find((one) => one.id === item);
  };
  const before = waiting();
  const effect = before?.options.find((one) => one.id === option)?.effect;
  const request = () =>
    desk.request('pending.reply', { session, item, option }, { timeoutMs: 10 * 60_000 });
  const { early } = desk;
  if (!early || !before || !effect || effect.type === 'stays') {
    return { shown: false, sent: request() };
  }
  const sent = early.sendOrSay(
    `${session}/${item}`,
    effect,
    async () => {
      try {
        await request();
      } finally {
        await reread();
      }
    },
    () => !wasTaken(before, waiting(), effect),
    before,
  );
  return { shown: true, sent };
}
