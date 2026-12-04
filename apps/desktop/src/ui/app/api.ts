import type { CommandName, NocturneCommands, SafeError } from '@nocturne/domain';

export class CommandError extends Error {
  constructor(readonly safe: SafeError) {
    // Storage and provider identifiers stay stable; the renderer uses the current product name.
    super(safe.message.replace(/\bNocturne\b/g, 'Prose & Plunder'));
  }
}

/** Calls a main-process command and unwraps its Result; failures become CommandError. */
export async function call<C extends CommandName>(
  command: C,
  ...args: NocturneCommands[C]['request'] extends void ? [] : [NocturneCommands[C]['request']]
): Promise<NocturneCommands[C]['response']> {
  const result = await window.nocturne.invoke(command, ...args);
  if (!result.ok) throw new CommandError(result.error);
  return result.data;
}
