# irudd-text design guidance

> - **Job:** List the design files, what each is for, the decision rule and the checks.
> - **Read when:** You add or change guidance, or wonder where something belongs.
> - **Does not hold:** Design rules, product decisions or review steps. Those live in the files below.

## The files

| File                         | Job                                                                                            | Read when                         | Must not become                                        |
| :--------------------------- | :--------------------------------------------------------------------------------------------- | :-------------------------------- | :----------------------------------------------------- |
| [journeys.md](./journeys.md) | The situations people are in, which one each area is for, and what each area leaves out        | Before building: scoping, cutting | A bug list to test after the fact                      |
| [system.md](./system.md)     | Identity, emphasis ladder, principles, tokens and components, standing decisions, rules, words | While building and reviewing      | Placement specs or token values                        |
| [areas/](./areas/)           | One area's product decisions, what it leaves out, and why                                      | When changing that area           | A description rewritten to match the code just written |
| [review.md](./review.md)     | The judgment a tool can't make, once per change                                                | After building                    | A checklist or a linter in prose                       |

The areas are [the window and the stash](./areas/window.md),
[text and preview](./areas/text-and-preview.md), [files](./areas/files.md),
[the glass](./areas/glass.md) and [the drawer](./areas/drawer.md).

## The decision rule

A decision is anything in `journeys.md`, `areas/*.md`, `review.md` or
`system.md` other than its Enforced rules table. The value of a token the
identity names is a decision too. A change may not add or edit a decision in the
same change as the code it covers unless the owner explicitly approves it in
that change. When the code needs a decision changed, leave the decision and flag
the conflict: which decision, what the code needs and why. Typos, broken links
and wrong paths are not decisions.

## Checks

| Command               | What it does                                                                  |
| :-------------------- | :---------------------------------------------------------------------------- |
| `vp run ready`        | Builds, checks formatting and lint, and runs every test                       |
| `vp run look`         | Saves a picture of the real app after the steps you give it, for the reviewer |
| `vp run look --check` | Also measures that picture for mistakes. Run by hand, at more than one size   |

No tool looks for flat controls. The reviewer does, with
[review.md](./review.md).

## Changing the guidance

- **New or changed decision:** add it to the right file with a one-line reason,
  in its own change or with the owner's approval.
- **New file:** only for a job no existing file has. Give it the Job, Read when
  and Does not hold block and add it to the table above.
- **Keep files short.** A file that takes more than a few minutes to read holds
  something that belongs elsewhere or nowhere.
