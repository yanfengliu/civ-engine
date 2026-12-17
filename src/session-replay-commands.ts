import type { RecordedCommand } from './session-bundle.js';
import { commandsEquivalent } from './session-bundle-equivalence.js';
import { BundleIntegrityError, ReplayHandlerMissingError } from './session-errors.js';
import type { SubmissionDivergence } from './session-replayer-types.js';
import type { World } from './world.js';

/** Seeking and verification must submit the same commands in the same order.
 * Only a verification pass compares outcomes. A rejection has no execution
 * record, so a changed reason can otherwise leave every checkpoint intact. */
export function submitReplayCommands<C extends Record<keyof C, unknown>>(
  world: Pick<World<Record<string, never>, C>, 'hasCommandHandler' | 'submitWithResult'>,
  tick: number,
  commands: readonly RecordedCommand<C>[] | undefined,
  differences?: SubmissionDivergence[],
): void {
  if (!commands) return;
  for (const command of commands) {
    const { type, data, sequence } = command;
    if (!world.hasCommandHandler(type)) {
      throw new ReplayHandlerMissingError(
        `replay needs handler for command type "${type}", not registered in worldFactory's world`,
        { code: 'handler_missing', commandType: type, tick },
      );
    }
    const actual = world.submitWithResult(type as keyof C, data);
    if (!differences) continue;

    const expected = command.result;
    if (!expected) {
      throw new BundleIntegrityError(
        `tick ${tick}: missing result for submission ${sequence}`,
        { code: 'missing_submission_result', tick, sequence },
      );
    }
    // Each fresh world numbers from its own origin. Check the recorded
    // identity against its row, never against the new world's sequence.
    if (expected.sequence !== sequence || expected.tick !== tick || actual.tick !== tick
      || expected.commandType !== type || actual.commandType !== type
      || expected.schemaVersion !== actual.schemaVersion
      || !commandsEquivalent(command, { ...command, result: actual })) {
      differences.push({ tick, sequence, expected, actual });
    }
  }
}
