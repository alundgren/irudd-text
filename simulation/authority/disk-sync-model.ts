import { quote, requireRule } from "../engine/rules.ts";

export interface DiskReadInput {
  readonly textBefore: string;
  readonly savedTextBefore: string | undefined;
  readonly readOnlyBefore: boolean;
  readonly diskText: string;
  readonly diskReadOnly: boolean;
}

export interface DiskReadExpectation {
  readonly expectedText: string;
  readonly expectedDirty: boolean;
  readonly expectedConflict: boolean;
  readonly expectedReadOnly: boolean;
}

export interface DiskReadObserved {
  readonly textAfter: string;
  readonly dirtyAfter: boolean;
  readonly conflictAfter: boolean;
  readonly readOnlyAfter: boolean;
}

export function userExpectationAfterDiskRead(input: DiskReadInput): DiskReadExpectation {
  const hadUnsavedEdits = input.textBefore !== input.savedTextBefore;
  const expectedText = hadUnsavedEdits ? input.textBefore : input.diskText;
  const expectedDirty = expectedText !== input.diskText;
  const expectedConflict =
    hadUnsavedEdits &&
    input.diskText !== input.textBefore &&
    input.diskText !== input.savedTextBefore;
  const expectedReadOnly =
    expectedText === input.diskText ? input.diskReadOnly : input.readOnlyBefore;
  return {
    expectedText,
    expectedDirty,
    expectedConflict,
    expectedReadOnly,
  };
}

export function requireUserDiskReadLaws(
  input: DiskReadInput,
  observed: DiskReadObserved,
): DiskReadExpectation {
  const expected = userExpectationAfterDiskRead(input);
  const hadUnsavedEdits = input.textBefore !== input.savedTextBefore;

  requireRule(observed.textAfter === expected.expectedText, () =>
    hadUnsavedEdits
      ? `Unsaved buffer text ${quote(input.textBefore)} must never be replaced by a disk read of ${quote(input.diskText)}, got ${quote(observed.textAfter)}.`
      : `A saved buffer must follow the file on disk to ${quote(input.diskText)}, got ${quote(observed.textAfter)}.`,
  );
  requireRule(
    observed.conflictAfter === expected.expectedConflict,
    () =>
      `After reading disk text ${quote(input.diskText)} over buffer ${quote(input.textBefore)} (last saved ${quote(input.savedTextBefore)}), conflict should be ${expected.expectedConflict}, got ${observed.conflictAfter}.`,
  );
  requireRule(
    observed.dirtyAfter === expected.expectedDirty,
    () =>
      `Right after reading disk text ${quote(input.diskText)}, a buffer holding ${quote(observed.textAfter)} should have dirty=${expected.expectedDirty}, got ${observed.dirtyAfter}.`,
  );
  requireRule(
    observed.readOnlyAfter === expected.expectedReadOnly,
    () =>
      `After reading disk (readOnly=${input.diskReadOnly}, text=${quote(input.diskText)}) into buffer ${quote(observed.textAfter)}, readOnly should be ${expected.expectedReadOnly}, got ${observed.readOnlyAfter}.`,
  );
  return expected;
}
