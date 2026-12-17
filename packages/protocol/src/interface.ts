import * as z from 'zod/v4';

export const MODES = ['interactive', 'server'] as const;
export const ModeSchema = z.enum(MODES);
export type Mode = z.infer<typeof ModeSchema>;

export const INTERFACES = ['claude-code', 'rucher'] as const;
export const DEFAULT_INTERFACE = 'claude-code';
export const InterfaceSchema = z.enum(INTERFACES);
export type InterfaceId = z.infer<typeof InterfaceSchema>;

// The interface a session is worked from fixes who runs its agents.
export function modeOf(id: InterfaceId): Mode {
  return id === 'rucher' ? 'server' : 'interactive';
}
