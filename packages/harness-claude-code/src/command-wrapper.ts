import { namesRun, RUN_UNREAD, withoutRun } from '@rucher/core';

// The longest Claude Code lets a command run in the background: it stops one that goes over.
const LONGEST_MS = 2 * 3_600_000;

const NOT_WATCHED =
  'Monitor watches a command, and does not take one under `rucher run`: run it with Bash, in the background.';

type Unwrapped =
  | Record<string, never>
  | {
      hookSpecificOutput: { hookEventName: 'PreToolUse'; updatedInput: Record<string, unknown> };
    }
  | {
      hookSpecificOutput: {
        hookEventName: 'PreToolUse';
        permissionDecision: 'deny';
        permissionDecisionReason: string;
      };
    };

const deny = (permissionDecisionReason: string): Unwrapped => ({
  hookSpecificOutput: {
    hookEventName: 'PreToolUse',
    permissionDecision: 'deny',
    permissionDecisionReason,
  },
});

/**
 * What a PreToolUse hook answers so that Claude Code's rules judge the command under `rucher run`:
 * they read the text as written. With `noted`, that command is to reserve its points: it is told of
 * it, and the call goes to the background, where a wait meets no short time limit.
 */
export function withoutWrapper(
  tool: string,
  input: unknown,
  noted?: (command: string) => void,
): Unwrapped {
  const given = (input ?? {}) as Record<string, unknown>;
  if (typeof given.command !== 'string') return {};
  if (tool === 'Monitor' && namesRun(given.command)) return deny(NOT_WATCHED);
  if (tool !== 'Bash') return {};
  const real = withoutRun(given.command);
  if ('unread' in real) return deny(RUN_UNREAD);
  if (!real.reserved) return {};
  noted?.(real.command);
  return {
    hookSpecificOutput: {
      hookEventName: 'PreToolUse',
      updatedInput: {
        ...given,
        command: real.command,
        ...(noted ? { run_in_background: true, timeout: LONGEST_MS } : {}),
      },
    },
  };
}
