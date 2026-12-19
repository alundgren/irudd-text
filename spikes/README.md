# Spikes

Throwaway experiments that de-risk open architectural questions before
committing to package APIs or visual design tokens.

## Ground rules

- Keep spikes self-contained under `spikes/<topic>/` and out of `packages/`.
- Each spike states the concrete question it is testing and the pass/fail
  criteria up front (for example, the Windows + macOS keyboard/IME matrix).
- Once a question is answered, record the outcome and reasoning in
  [docs/architecture.md](../docs/architecture.md), graduate only what belongs in
  a package, and delete the spike.
