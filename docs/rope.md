# Rope edit bounds

[Architecture](architecture.md) · [RopeText](../packages/core/src/text/rope-text.ts) · [Balance tests](../tests/core-rope-balance.test.ts)

A version is an immutable tree with cached UTF-16 lengths and line break
counts. An edit replaces one half-open range, sharing subtrees outside the
repair. A change set applies these replacements from right to left.

## Balance across parents

A leaf's width is its length. A branch's width is its child count.
All leaves have equal depth. Only the empty document has an empty node,
and a branch root has at least two children.

For **every consecutive pair at one depth**, either both reach their
minimum width or their sum exceeds capacity. This includes pairs with
different parents. For example, a 511-unit leaf beside a 1536-unit leaf
can merge even when their parents cannot. Checking only siblings misses
that boundary.

Packing takes a preferred chunk only while the remainder exceeds
capacity. With the current constants, capacity minus preferred width
equals the minimum. Thus any multi-node output meets the minimum
throughout. Single small outputs participate in the boundary checks.

## Replacing an interval

Follow the first and last removed units in the old tree. An insertion
uses the unit on its right, or the final unit at the end. An edit inside
one leaf that preserves or increases its width within capacity can copy
just the path. Growth cannot make either adjacent pair mergeable, and
all ancestor widths stay fixed.

Otherwise, pack the surviving leaf fragments and insertion in order,
building one bounded string per leaf. At each level include the nearest
available neighbour on each side as a guard. Scan left to right and
merge any eligible pair. A merge increases width, so it preserves
compatibility with the preceding node. Each guard survives or grows,
protecting the untouched outside pair. This works even if the entire
replacement disappears and the two guards meet.

Carry the full old interval, including both guards, to its covering
parents. Reuse the untouched prefix and suffix of their children and
repack with the repaired sequence. This preserves the complete child
order at the level just repaired, including across new parent boundaries.
Joining branches therefore only concatenates child arrays. No recursive
repair is needed inside a merged branch. Finish by packing extra levels
or collapsing unary roots.

## Locating guards

Each endpoint frame stores its path parent, the index on the path, and
up to two more parents on the exterior side, nearest first. Two adjacent
internal nodes have at least 16 children together by the pair rule.
These frames therefore suffice to find the next two exterior nodes while
descending, or every available one if the edge of the document is closer.

On ascent, the covered interval initially extends one guard beyond each
endpoint. Up to three extra children on one side reach at most two
exterior parents by the same sum bound. The number of parents crossed
becomes the number already consumed on that side at the next level.
The next guard can consequently be the **third** neighbour.
`outsideChild` locates it by indexing into the saved parents. This
bound also covers unary branches next to full ones. Both endpoints
refer to the old tree, even when their windows overlap.

## Cost per replacement

Let N be the old length, M the inserted length and h the old height.
With fixed capacities, cached lengths, word-sized offsets and bounded
leaf operations, the worst-case work is **O(log(N + 2) + M)**, including
edits from saved versions. This counts tree work and text copying, with
no charge for later garbage collection or runtime string flattening.

- For k internal children of one parent, pair disjoint neighbours.
  Each pair supplies at least 16 grandchildren and an odd last child
  supplies at least one. This gives at least k + 7(k − 1) grandchildren.
  Summing over a depth, each successive difference of level sizes is
  at least seven times the previous difference. A branch root starts
  with a difference of at least one. Thus for h ≥ 1 there are at least
  7^(h − 1) nonempty leaves, giving logarithmic height.
- Each endpoint costs bounded work per level. Covered interiors are
  skipped. Packing starts with O(1 + M) leaves. For q repaired nodes,
  at most 62 untouched children come from the two boundary parents.
  Packing by 24 and allowing a final group and two more guards yields
  at most (q + 62) / 24 + 3 nodes at the next level. The geometric sum
  costs O(h + 1 + M), including extra root levels and root collapse.

For multiple ranges sum the bounds over the intermediate versions.
