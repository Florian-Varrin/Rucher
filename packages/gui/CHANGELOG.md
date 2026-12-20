# @rucher/gui

## 0.1.0-beta.0

### Minor Changes

- 158bd72: The desktop GUI ships as a `.deb` (amd64) named `rucher-desktop`, attached to its own `gui-v<version>` GitHub Release, a prerelease for a beta. It needs the `rucher` CLI installed; started from the desktop menu, it finds a `rucher` that only the login shell's PATH holds (nvm, fnm, pnpm) and runs it with that PATH.
- 0062b2b: The GUI preview takes a dark layout: a top bar with workspace tabs, one workspace in view at a time, opened and closed at will; a sessions sidebar grouped into running, idle and archived, with a filter and last activity times; a chat with a role gutter, header popovers and the references; a pupitre split into Waiting and Elsewhere; questions and triage in the center pane and the report as a dock under the agent's chat; a launch card with kind pills; Types & workflows and Config as full pages. A session summary carries its `lastActiveAt`.

### Patch Changes

- Updated dependencies [0062b2b]
- Updated dependencies [0062b2b]
  - @rucher/protocol@0.4.0-beta.1
