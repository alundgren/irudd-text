# UI review

> - **Job:** The judgment a tool can't make: what to remove, whether the screen fits its situation and the identity, and whether the change broke a decision.
> - **Read when:** Once per change that touches UI, by a reviewer with no part in building it: a subagent, a new session or a person.
> - **Does not hold:** What tools check ([system.md](./system.md#enforced-rules)).

Inputs: the diff; [system.md](./system.md); the situation of each touched area in
[journeys.md](./journeys.md); and the touched [area files](./areas/).

Judge what the change touches and introduces. A screen it didn't touch that still
differs from the identity is not this change's finding; list it under
Pre-existing.

## 1. Read the tool output

Confirm `vp run ready` passed, and `vp run look --check` on the touched screens,
or list them under Not checked. Don't recheck by hand what they check.

## 2. Walk the journey

1. Look at the change with `vp run look`. It starts a hidden copy of the app with
   its own state, never the person's. It opens a copy of a file given with
   `--open`, but a folder given with `--folder` is used as it is, so give it a
   made-up one. Marks and answers need an agent that takes marks: the fakes in
   `simulation/fakes` stand in for one, as `tests/desktop-e2e.test.ts` shows.
2. Pick the anchor journey that covers the change, or write the 3 to 5 steps its
   situation calls for, and walk it with the mouse. Use the shortcuts the change
   touches too.
3. Check a large window and the smallest one: `--size 1280x800` and
   `--size 480x600`.
4. Check the states the change can produce: empty, failed, full, and a long or
   unusual name.
5. Open each menu, question and card the change adds or changes. You can type or
   choose at once, and Escape closes the top one.
6. Press each control the change touches. It lights under the pointer, sinks when
   pressed, and nothing else moves.
7. A step you couldn't run goes under Not checked, never counted as a pass.

## 3. Judge

**Depth and identity**

- Without reading a word, can you tell what to press, where to type and what is
  only to read? Name anything flat that does something, and anything raised that
  doesn't. Blocker.
- Does each touched screen still look like the
  [Reference](./system.md#identity)? Name any part that has fallen back to a
  generic look.
- Blurred, does it read in [ladder](./system.md#emphasis-ladder) order? Is there
  more than one gold key in a card, or a rare action louder than an everyday one?

**Signals**

- Does each new or changed state use its colour and form from the
  [Signals](./system.md#signals) table, and nothing use one for a second meaning?
  Blocker if not.

**Subtraction**

- What could go because this situation doesn't need it? Look hardest at what the
  change added.

**Decisions**

- Did the change add or edit a decision, or a token the identity names, without
  the owner's approval in the change? Blocker.
- Does the code contradict a decision the change left alone, or a judgment rule?
  Blocker.

**Motion, cost and words**

- Does anything move without a cause, or go past the [Cost](./system.md#cost)
  rules?
- Do labels follow the [words](./system.md#words)?

## Report

- **Blocker:** a failed check, a broken decision or judgment rule, an unapproved
  decision, a flat or generic control the change introduced, a dead end, or
  internal names on screen.
- **Suggestion:** a concrete improvement worth doing in the same pass.
- **Pre-existing:** problems on touched screens that the change didn't cause.

Each finding gives where (screen, state, size, `file:line` when known), evidence,
why it hurts in this situation, and the smallest fix. One defect on several
screens is one finding.

End with **Worth keeping** and **Not checked**. The verdict is **Changes needed**
when there is a blocker, **Incomplete** when a required check or journey couldn't
run, and **LGTM** otherwise.

The reviewer reports and stops. The author fixes the findings in one pass, reruns
the affected checks, and stops.
