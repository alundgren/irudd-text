import {
  applyLocalReplicaEdit,
  createChangeSet,
  createOptimisticReplica,
  reconcileCommit,
  takeOutboundReplicaEdit,
} from "../../../packages/core/src/index.ts";

const opened = createOptimisticReplica("the cat sat", 1);
const typed = applyLocalReplicaEdit(opened, {
  changes: [{ from: 4, to: 7, insert: "black cat" }],
});
const sent = takeOutboundReplicaEdit(typed.replica, "yours-1");
const agents = createChangeSet("the cat sat".length, [{ from: 0, to: 3, insert: "A" }]);
const merged = reconcileCommit(sent.replica, {
  rev: 2,
  clientEditId: "agents-1",
  changeSet: agents,
});
process.stdout.write(merged.replica.displayText.toString());
