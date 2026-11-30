import assert from "node:assert/strict";
import test from "node:test";
import { registerStyleStubs, validateComponentReferences } from "./validate-plasmic-component-coverage.mjs";

const root = "references/libraries/antd_v6";
const registrations = [
  { library: "antd_v6", owner: "form", name: "plasmic-antd6-form", displayName: "Form" },
  { library: "antd_v6", owner: "form", name: "plasmic-antd6-form-item", displayName: "Form.Item" },
];
function fixture(items = registrations) {
  return [
    { path: `${root}/catalog.md`, content: `| [Form](components/form.md) | ${items.map((item) => `${item.displayName} (\`${item.name}\`)`).join("; ")} |` },
    { path: `${root}/components/form.md`, content: `# Form\n\n${items.map((item) => `| ${item.displayName} | \`${item.name}\` |`).join("\n")}\n\n## Usage\nReal fields.` },
  ];
}

function check(files, expectedRegistrations) {
  return validateComponentReferences([...files, {path: `${root}/index.md`, content: "# Library\n[Catalog](catalog.md)"}], expectedRegistrations);
}

test("main-component references include child registrations and final display names", () => {
  assert.deepEqual(check(fixture(), registrations), { libraries: 1, registrations: 2 });
  assert.deepEqual(check(fixture()), { libraries: 1, registrations: 2 });
});
test("source coverage rejects an omitted child or stale display name", () => {
  assert.throws(() => check(fixture(registrations.slice(0, 1)), registrations), /Missing registered component/);
  const stale = registrations.map((item) => ({ ...item, displayName: item.name.endsWith("-item") ? "Form Field" : item.displayName }));
  assert.throws(() => check(fixture(stale), registrations), /Stale registered display name/);
});
test("coverage rejects duplicate documents, wrong family and unknown registrations", () => {
  const files = fixture();
  assert.throws(() => check([...files, { ...files[1], path: `${root}/components/form-item.md` }]), /Duplicate document ownership/);
  assert.throws(() => check(files, registrations.map((item) => ({ ...item, owner: "form-item" }))), /Wrong main-component owner/);
  assert.throws(() => check(files, registrations.slice(0, 1)), /Unknown documented registration/);
});
test("bundle coverage rejects index ownership, missing metadata and caption drift", () => {
  const files = fixture();
  assert.throws(() => check([{ ...files[0], content: files[0].content.replace("Form.Item (", "Field (") }, files[1]]), /Index display name mismatch/);
  assert.throws(() => check([files[0], { ...files[1], content: "# Form\n\n## Usage\nNo registration table." }]), /Missing registration metadata/);
  assert.throws(() => check([{ ...files[0], content: files[0].content.replace("form.md", "missing.md") }, files[1]]), /Missing component document/);
});
test("rules.json mirrors the catalog and resolves decision anchors", () => {
  const files = fixture().map((file) => file.path.endsWith("form.md")
    ? { ...file, content: file.content.replace("## Usage", "## Plan decisions\n\n| `plasmic-antd6-form` | `layout` | Decide. |\n\n## Usage") }
    : file);
  const rules = (documents) => ({ path: `${root}/rules.json`, content: JSON.stringify({ library: "antd_v6", documents, checks: {} }) });
  const decided = { "components/form.md": { registrations: registrations.map((item) => item.name),
    decisions: { "plasmic-antd6-form": [{ prop: "layout", rule: "usage" }] } } };
  assert.deepEqual(check([...files, rules(decided)]), { libraries: 1, registrations: 2 });
  assert.throws(() => check([...files, rules({ "components/form.md": { registrations: ["plasmic-antd6-form"] } })]), /Plan decisions section must match|ownership mismatch/);
  assert.throws(() => check([...files, rules({ "components/form.md": { ...decided["components/form.md"],
    decisions: { "plasmic-antd6-form": [{ prop: "layout", rule: "missing" }] } } })]), /Missing decision anchor/);
  assert.throws(() => check([...files, rules({ "components/form.md": { ...decided["components/form.md"],
    decisions: { "plasmic-antd6-form": [{ prop: "size", rule: "usage" }] } } })]), /omits plasmic-antd6-form size/);
});

test("plan decisions resolve and validate their composition document", () => {
  const composition = { path: `${root}/compositions/form-layout.md`, content: '# Form layout\n\n## Plan decisions\n\n| `plasmic-antd6-form` | `layout` | Decide. |\n\n## Generation rules\n\n### Layout ownership\nReal layout.' };
  const rules = { path: `${root}/rules.json`, content: JSON.stringify({ documents: {
    "components/form.md": { registrations: registrations.map((item) => item.name), decisions: {
      "plasmic-antd6-form": [{ prop: "layout", rule: "layout-ownership", document: "compositions/form-layout.md" }]
    } }
  } }) };
  assert.deepEqual(check([...fixture(), composition, rules]), { libraries: 1, registrations: 2 });
  assert.throws(() => check([...fixture(), rules]), /Missing rules.json target/);
  assert.throws(() => check([...fixture(), { ...composition, content: composition.content.replace('### Layout ownership', '### Other') }, rules]), /Missing decision anchor/);
  assert.throws(() => check([...fixture(), { ...composition, content: composition.content.replace('`layout`', '`other`') }, rules]), /Plan decisions table omits/);
  // A documented row without a rules.json declaration would never be scaffolded or enforced.
  const undeclared = composition.content.replace('| Decide. |\n', '| Decide. |\n| `plasmic-antd6-form` | `labelCol` | Measure. |\n');
  assert.throws(() => check([...fixture(), { ...composition, content: undeclared }, rules]), /not declared in rules.json/);
});

test("registerStyleStubs exports an empty object for stylesheet extensions", () => {
  const fakeRequire = { extensions: {} };
  registerStyleStubs(fakeRequire);
  for (const ext of [".css", ".less", ".scss", ".sass"]) {
    const mod = { exports: null };
    fakeRequire.extensions[ext](mod);
    assert.deepEqual(mod.exports, {});
  }
});
