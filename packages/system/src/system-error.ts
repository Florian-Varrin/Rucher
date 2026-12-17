/** A machine operation failed. Not a RucherError: system imports no other package. */
export class SystemError extends Error {
  readonly command: string | undefined;

  constructor(message: string, command?: string) {
    super(message);
    this.name = 'SystemError';
    this.command = command;
  }
}
