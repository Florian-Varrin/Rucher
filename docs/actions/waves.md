# waves

The plan's steps run as agents, in waves. Only an interface that schedules agents runs it: in Claude Code it never shows. It offers itself while the plan holds a `steps` block nobody approved; approving writes the steps to the job ([server](../server/jobs.md#job-steps)), and the server then [starts them](../server/jobs.md#starting-the-steps).

<!-- next:option -->

- **Waves:** the plan's steps are approved by the human, from what waits on them: no call to make.
