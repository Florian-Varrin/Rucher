/** How an agent or a session of the server runs what is heavy for the computer. */
export const HEAVY_COMMAND_RULE =
  '- Run a full test suite, end-to-end tests or a large build in the background, as `rucher run -- <command>`: it waits for room on this computer, then runs the command unchanged. While it waits, do not start it again or without `rucher run`. Not for a few targeted tests, nor for a program that stays open, such as a dev server.';
