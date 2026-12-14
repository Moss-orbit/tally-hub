/**
 * spec cc_state: the state each Claude Code hook event writes. hooks/hooks.json lists exactly these events
 * (test cc_hooks compares the two).
 */
export const HOOK_STATE: Record<string, string> = {
  UserPromptSubmit: "Working",
  PreToolUse: "Tool",
  PostToolUse: "Working",
  PostToolUseFailure: "Working",
  Stop: "Idle",
  Interrupt: "Idle", // Stop does not fire when the user interrupts
  StopFailure: "Idle", // nor when the turn ends on an API error
};
