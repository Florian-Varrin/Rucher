import { allInterfaces, type CommandNames } from './harnesses/registry.ts';

/** Where a workspace's sessions run and what they add, for the commands they find there. */
export interface CommandDirectories {
  runDirectory?: string | undefined;
  repos?: readonly { path: string }[] | undefined;
}

export function takenCommandNames(
  env: NodeJS.ProcessEnv,
  workspace?: CommandDirectories | null,
): CommandNames {
  const directories = [
    ...(workspace?.runDirectory ? [workspace.runDirectory] : []),
    ...(workspace?.repos ?? []).map((repo) => repo.path),
  ];
  const found = allInterfaces().flatMap((iface) => iface.commandNames?.(env, directories) ?? []);
  return {
    shipped: new Map(found.flatMap((names) => [...names.shipped])),
    files: new Map(found.flatMap((names) => [...names.files])),
  };
}
