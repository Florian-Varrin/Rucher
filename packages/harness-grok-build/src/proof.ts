// Grok saves a step only as the next one starts, and a cut turn goes back to what was saved: a
// message is kept once a whole step followed it. Fed every update since the message came in.
export function proof(): (type: string) => boolean {
  let stage = 0;
  return (type) => {
    if (type === (stage === 1 ? 'model-call-completed' : 'step-started')) stage++;
    return stage >= 3;
  };
}

// A message makes Grok move a running command to the background and tell the agent not to wait.
export const steeredText = (text: string): string =>
  `${text}\n\n(Rucher: a command this message moved to the background still runs and is yours. Wait for it and read its result before you hand in or end your turn. Your workspace folders have not changed.)`;
