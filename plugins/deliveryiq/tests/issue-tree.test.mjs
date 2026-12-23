import test from "node:test";
import assert from "node:assert/strict";

import { checklist, normalizeTree, parentPlan } from "../scripts/lib/issue-tree.mjs";

const issue = (number, extra = {}) => ({ number, title: `Issue ${number}`, state: "OPEN", body: `- [ ] ${number} works`, ...extra });
const nest = (node, ...children) => ({ ...node, subIssues: { totalCount: children.length, nodes: children } });

test("a GraphQL response with nested sub-issues becomes one plan with traceable tasks", () => {
  const tree = normalizeTree({ data: { repository: { issue: nest(issue(1, { repository: { nameWithOwner: "o/r" }, body: "Epic" }),
    nest(issue(2, { body: "Group" }), issue(4), issue(5, { body: "- [ ] 5 works\n- [x] already done\ndepends on #4" })),
    issue(3, { state: "CLOSED", stateReason: "COMPLETED" })) } } });
  assert.deepEqual(tree.items.map((item) => [item.ref, item.depth, item.status]), [["o/r#1", 0, "container"], ["o/r#2", 1, "container"], ["o/r#4", 2, "pending"], ["o/r#5", 2, "pending"], ["o/r#3", 1, "completed"]]);
  const plan = parentPlan(tree);
  assert.equal(plan.parent.ref, "#1");
  assert.deepEqual(plan.tasks.map((task) => [task.id, task.source, task.dependsOn]), [["4", "#4", []], ["5", "#5", ["4"]]]);
  assert.deepEqual(plan.tasks[1].partOf, undefined, "a container without its own work is not a task");
  assert.deepEqual(plan.tasks[1].criteria, ["5 works"], "checked items are done, not criteria");
  assert.deepEqual(plan.alreadyCompleted.map((item) => item.ref), ["#3"]);
});

test("duplicates and cycles are recorded once and never followed; skipped and blocked issues are not tasks", () => {
  const four = issue(4);
  const tree = normalizeTree(nest(issue(1, { repository: "o/r", body: "" }),
    nest(issue(2, { body: "" }), four, nest(issue(9, { body: "" }), issue(1))),
    four,
    issue(6, { state: "CLOSED", stateReason: "NOT_PLANNED" }),
    issue(7, { labels: { nodes: [{ name: "duplicate" }] } }),
    issue(8, { labels: ["blocked"] })));
  assert.deepEqual(tree.duplicates, [{ ref: "o/r#4", alsoUnder: "o/r#1" }]);
  assert.deepEqual(tree.cycles, [{ from: "o/r#9", to: "o/r#1" }]);
  const plan = parentPlan(tree);
  assert.deepEqual(plan.tasks.map((task) => task.id), ["4"], "only open work, once");
  assert.deepEqual(plan.notIncluded.map((item) => [item.ref, item.status]), [["#6", "out-of-scope"], ["#7", "duplicate"], ["#8", "blocked"]]);
  assert.ok(plan.needs.some((need) => /#8 is blocked/.test(need)));
});

test("a container's own unchecked items are work that follows its children", () => {
  const plan = parentPlan(normalizeTree(nest(issue(1, { repository: "o/r", body: "- [ ] end-to-end works" }), issue(2), issue(3))));
  const parent = plan.tasks.find((task) => task.id === "1");
  assert.deepEqual(parent.dependsOn, ["2", "3"]);
  assert.deepEqual(plan.tasks.find((task) => task.id === "2").partOf, ["#1"]);
});

test("partial fetches, depth limits, outside dependencies and decisions are reported, never guessed", () => {
  const partial = { ...issue(2), subIssues: { totalCount: 30, nodes: [issue(3)] } };
  const tree = normalizeTree(nest(issue(1, { repository: "o/r" }), partial, issue(5, { body: "- [ ] Decide whether admins may edit\nblocked by other/repo#7" })), { maxDepth: 1 });
  assert.ok(tree.warnings.some((line) => /30 sub-issues but 1 were fetched/.test(line)));
  assert.ok(tree.warnings.some((line) => /sub-issues were not read/.test(line)));
  assert.deepEqual(tree.externalDependencies, [{ from: "o/r#5", to: "other/repo#7" }]);
  const { needs } = parentPlan(tree);
  assert.ok(needs.some((need) => /#5 item 1 asks for a decision/.test(need)));
  assert.ok(needs.some((need) => /other\/repo#7, outside this hierarchy/.test(need)));
});

test("issue text is data: input without numbers is refused and the item count is bounded", () => {
  assert.throws(() => normalizeTree({ title: "no number" }), /has no number/);
  const many = nest(issue(1), ...Array.from({ length: 30 }, (_, index) => issue(index + 2)));
  const tree = normalizeTree(many, { maxItems: 10 });
  assert.equal(tree.items.length, 10);
  assert.ok(tree.warnings.some((line) => /more than 10 issues/.test(line)));
  assert.deepEqual(checklist("* [ ] a\n- [X] b\n  - [ ] c\ntext"), { open: ["a", "c"], done: ["b"] });
});

test("a provider error or an unreadable repository is a blocker, never an empty or guessed tree", () => {
  assert.throws(() => normalizeTree({ errors: [{ type: "NOT_FOUND", message: "Could not resolve to a Repository" }] }), (error) => error.code === "DELIVERYIQ_TREE_ACCESS" && /NOT_FOUND/.test(error.message) && /do not reconstruct/.test(error.message));
  assert.throws(() => normalizeTree({ data: { repository: null } }), /repository not found or not accessible/);
  assert.throws(() => normalizeTree({ data: { repository: { issue: null } } }), /issue not found or not accessible/);
});

test("Azure DevOps: a recursive WIQL result and a batch fetch become the same hierarchy, with AB# references", () => {
  const item = (id, title, state, extra = {}) => ({ id, fields: { "System.Title": title, "System.State": state, ...extra } });
  const tree = normalizeTree({
    workItemRelations: [{ rel: null, source: null, target: { id: 10 } }, { rel: "System.LinkTypes.Hierarchy-Forward", source: { id: 10 }, target: { id: 11 } }, { rel: "System.LinkTypes.Hierarchy-Forward", source: { id: 10 }, target: { id: 12 } }, { rel: "System.LinkTypes.Hierarchy-Forward", source: { id: 11 }, target: { id: 13 } }, { rel: "System.LinkTypes.Hierarchy-Forward", source: { id: 10 }, target: { id: 14 } }],
    workItems: [item(10, "Epic", "Active"), item(11, "Feature", "Active"), item(12, "Done story", "Closed"), item(13, "Story", "New", { "Microsoft.VSTS.Common.AcceptanceCriteria": "<ul><li>Totals match&nbsp;the ledger</li><li>Export &amp; print</li></ul>", "System.Tags": "finance; api", "System.Description": "<p>Depends on AB#14</p>" }), item(14, "Removed story", "Removed")],
  });
  assert.deepEqual(tree.items.map((entry) => [entry.ref, entry.depth, entry.status]), [["AB#10", 0, "container"], ["AB#11", 1, "container"], ["AB#13", 2, "pending"], ["AB#12", 1, "completed"], ["AB#14", 1, "out-of-scope"]]);
  const plan = parentPlan(tree);
  assert.equal(plan.parent.ref, "AB#10");
  assert.deepEqual(plan.tasks.map((entry) => [entry.id, entry.source, entry.criteria]), [["AB-13", "AB#13", ["Totals match the ledger", "Export & print"]]]);
  assert.deepEqual(tree.items.find((entry) => entry.ref === "AB#13").labels, ["finance", "api"]);
  assert.deepEqual(tree.items.find((entry) => entry.ref === "AB#13").dependsOn, ["AB#14"]);
  assert.ok(plan.needs.some((need) => /AB#13 depends on AB#14, which is out-of-scope/.test(need)), "a dependency on work that will not be done is reported");
  assert.throws(() => normalizeTree({ workItemRelations: [{ source: null, target: { id: 5 } }], workItems: [] }), /work item 5 is not among the fetched/);
});
