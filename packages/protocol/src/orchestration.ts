import * as z from 'zod/v4';

export const ORCHESTRATIONS = ['main', 'server'] as const;
export const OrchestrationSchema = z.enum(ORCHESTRATIONS);
export type Orchestration = z.infer<typeof OrchestrationSchema>;

export const HOSTS = ['claude-code', 'rucher'] as const;
export const HostSchema = z.enum(HOSTS);
export type Host = z.infer<typeof HostSchema>;
