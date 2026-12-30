// A worktree and its branch are named anew at each try.
const stable = (reason: string, label: string) => {
  const escaped = label.replaceAll('.', '\\.');
  return reason.replace(
    new RegExp(`((?<![\\w.-])${escaped}/[\\w.-]+)-[a-z0-9]{4}(?![\\w-])`, 'g'),
    '$1',
  );
};

/** `label` is the folder the session's worktrees and branches are named under. */
export const sameReason = (one: string, other: string, label: string): boolean =>
  stable(one, label) === stable(other, label);
