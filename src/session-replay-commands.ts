import { replayableUpperBound, type RecordedCommand, type SessionMetadata } from './session-bundle.js';
import { commandsEquivalent } from './session-bundle-equivalence.js';
import { BundleIntegrityError, ReplayHandlerMissingError } from './session-errors.js';
import type { SubmissionDivergence } from './session-replayer-types.js';
import type { World } from './world.js';

// Submission T belongs to the step ending at T+1. The last tick can
// already have pending input. Keep it for inspection without stepping it.
export function indexSubmissions<C>(
  commands: readonly RecordedCommand<C>[], md: SessionMetadata,
): Map<number, RecordedCommand<C>[]> {
  const end = replayableUpperBound(md);
  const limited = md.incomplete || md.endTick < md.persistedEndTick;
  const byTick = new Map<number, RecordedCommand<C>[]>();
  for (const row of commands) {
    const { submissionTick: tick, sequence } = row;
    if (limited && tick > end) continue;
    if (!Number.isSafeInteger(tick) || tick < md.startTick || tick > end) {
      throw new BundleIntegrityError('command outside the submission interval', {
        code: 'invalid_submission_tick', tick: Number.isSafeInteger(tick) ? tick : null,
      });
    }
    if (!Number.isSafeInteger(sequence) || sequence < 0) {
      throw new BundleIntegrityError(`tick ${tick}: invalid command sequence`, {
        code: 'invalid_submission_sequence', tick,
      });
    }
    const list = byTick.get(tick);
    if (list) list.push(row);
    else byTick.set(tick, [row]);
  }
  for (const [tick, rows] of byTick) {
    rows.sort((a, b) => a.sequence - b.sequence);
    for (let i = 1; i < rows.length; i++) {
      const { sequence } = rows[i];
      if (rows[i - 1].sequence === sequence) {
        throw new BundleIntegrityError(`tick ${tick}: repeated command sequence ${sequence}`, {
          code: 'duplicate_submission_sequence', tick, sequence,
        });
      }
    }
  }
  return byTick;
}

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
    // A validator may reject a disabled command before it ever needs
    // a handler. Still stop before advancing if replay would queue it.
    const handled = world.hasCommandHandler(type);
    const actual = handled || command.result?.accepted === false
      ? world.submitWithResult(type as keyof C, data)
      : undefined;
    if (!actual || (!handled && actual.accepted)) {
      throw new ReplayHandlerMissingError(
        `replay needs handler for command type "${type}", not registered in worldFactory's world`,
        { code: 'handler_missing', commandType: type, tick },
      );
    }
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
