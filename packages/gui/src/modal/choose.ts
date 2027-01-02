import type { Early } from '../desk/early.ts';
import type { Desk } from '../desk/store.ts';

export type ChoiceDesk = Pick<Desk, 'request'> & Partial<Pick<Desk, 'early' | 'state'>>;

export const choiceEarly = (desk: ChoiceDesk, session: string, item: string): Early | undefined =>
  desk.early?.state[`${session}/${item}`];

// A step's choice answers the item that waits, as the item itself would. `shown`: its effect shows
// before the reply, so nothing else has to wait for it.
export function sendChoice(
  desk: ChoiceDesk,
  session: string,
  item: string,
  option: string,
): { shown: boolean; sent: Promise<unknown> } {
  const view = desk.state?.snapshot?.workspaces
    .flatMap((workspace) => workspace.sessions)
    .find((one) => one.id === session);
  const effect = [...(view?.pending ?? []), ...(view?.aside ?? [])]
    .find((one) => one.id === item)
    ?.options.find((one) => one.id === option)?.effect;
  const request = () =>
    desk.request('pending.reply', { session, item, option }, { timeoutMs: 10 * 60_000 });
  const { early } = desk;
  if (!early || !effect || effect.type === 'stays') return { shown: false, sent: request() };
  return { shown: true, sent: early.send(`${session}/${item}`, effect, request) };
}
