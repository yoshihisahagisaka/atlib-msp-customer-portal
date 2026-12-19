const test = require('node:test');
const assert = require('node:assert/strict');
const { synchronizeManagedOrganizations } = require('../dist/services/secureGuardOrganizationSync');

function fixture(initial = []) {
  const rows = [...initial]; const audit = []; const creations = [];
  const repo = {
    async listManagedOrganizations() { return rows.map((r) => ({ ...r })); },
    async createManagedOrganization(actor, name, externalId) {
      creations.push({ actor, name, externalId });
      await Promise.resolve(); // Allow two syncs to race at the DB UNIQUE constraint.
      if (rows.some((r) => r.dnsfilterOrganizationId === externalId)) throw { code: '23505' };
      const row = { id: `local-${rows.length + 1}`, organizationName: name, status: 'active', dnsfilterOrganizationId: externalId, mappingStatus: 'active' };
      rows.push(row);
      return { ...row };
    },
    async recordSystemAudit(actor, action, result) { audit.push({ actor, action, result }); },
  };
  return { repo, rows, audit, creations };
}

test('MSP sync imports only unmapped children, preserves the parent exclusion, and is idempotent on F5', async () => {
  const f = fixture([{ id: 'existing', organizationName: 'Existing', status: 'active', dnsfilterOrganizationId: '2001', mappingStatus: 'active' }]);
  const upstream = [{ id: '2001', name: 'Existing' }, { id: '2002', name: 'New Customer' }];
  const first = await synchronizeManagedOrganizations(f.repo, 'actor-1', upstream);
  assert.deepEqual([first.sync.imported, first.sync.skipped, first.sync.failed, first.sync.needsReview], [1, 1, 0, 0]);
  assert.deepEqual(f.creations, [{ actor: 'actor-1', name: 'New Customer', externalId: '2002' }]);
  const second = await synchronizeManagedOrganizations(f.repo, 'actor-1', upstream);
  assert.deepEqual([second.sync.imported, second.sync.skipped], [0, 2]);
  assert.equal(f.rows.length, 2);
});

test('concurrent syncs resolve an exact active unique-key conflict as a skip, never duplicating a mapping', async () => {
  const f = fixture(); const upstream = [{ id: '2002', name: 'New Customer' }];
  const [a, b] = await Promise.all([synchronizeManagedOrganizations(f.repo, 'actor-1', upstream), synchronizeManagedOrganizations(f.repo, 'actor-2', upstream)]);
  assert.equal(a.sync.imported + b.sync.imported, 1);
  assert.equal(a.sync.skipped + b.sync.skipped, 1);
  assert.equal(f.rows.length, 1);
});

test('disabled and suspended links, unlinked same-name drafts, and stale local links are review-only', async () => {
  const f = fixture([
    { id: 'one', organizationName: 'Disabled', status: 'active', dnsfilterOrganizationId: '2001', mappingStatus: 'disabled' },
    { id: 'two', organizationName: 'Suspended', status: 'suspended', dnsfilterOrganizationId: '2002', mappingStatus: 'active' },
    { id: 'three', organizationName: 'Draft', status: 'suspended', dnsfilterOrganizationId: null, mappingStatus: null },
    { id: 'four', organizationName: 'Missing upstream', status: 'active', dnsfilterOrganizationId: '9999', mappingStatus: 'active' },
  ]);
  const result = await synchronizeManagedOrganizations(f.repo, 'actor', [
    { id: '2001', name: 'Disabled' }, { id: '2002', name: 'Suspended' }, { id: '2003', name: 'Draft' },
  ]);
  assert.deepEqual([result.sync.imported, result.sync.skipped, result.sync.failed, result.sync.needsReview], [0, 0, 0, 4]);
  assert.equal(f.creations.length, 0);
  assert.deepEqual(result.sync.issues.map((issue) => issue.code), [
    'LOCAL_MAPPING_REQUIRES_REVIEW', 'LOCAL_MAPPING_REQUIRES_REVIEW', 'LOCAL_UNMAPPED_SAME_NAME', 'LOCAL_MAPPING_NOT_IN_DNSFILTER',
  ]);
});

test('a failed import does not roll back earlier successes or retry the failed Organization', async () => {
  const f = fixture();
  const create = f.repo.createManagedOrganization;
  f.repo.createManagedOrganization = (actor, name, id) => id === '2002' ? Promise.reject(new Error('database unavailable')) : create(actor, name, id);
  const result = await synchronizeManagedOrganizations(f.repo, 'actor', [{ id: '2001', name: 'One' }, { id: '2002', name: 'Two' }]);
  assert.deepEqual([result.sync.imported, result.sync.failed], [1, 1]);
  assert.equal(f.rows.length, 1);
  assert.deepEqual(f.audit.map((item) => item.action), ['organization.sync.import.failed']);
});

test('MSP admin screen syncs on load/F5 without manual imports, arbitrary Policy selection or Organization ID entry', () => {
  const fs = require('node:fs'); const path = require('node:path');
  const html = fs.readFileSync(path.join(__dirname, '..', 'public', 'secure-guard-admin.html'), 'utf8');
  const script = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'secureGuardAdmin.js'), 'utf8');
  assert.match(html, /secureGuardAdmin\.js/);
  assert.match(script, /sgSynchronize\(\);/);
  assert.match(script, /\/dnsfilter\/organizations\/sync/);
  assert.match(script, /customerOrganizationId: org\.id/);
  assert.doesNotMatch(html, /organization-import-form|site-policy|import-dnsfilter-organization-id|initial-organization-id|site-form/);
  assert.doesNotMatch(script, /setInterval|setTimeout|\/dnsfilter\/organizations\/import/);
});

test('explicitly suspended missing Organization is retained without a new unresolved review item', async () => {
  const f = fixture([{ id: 'stopped', organizationName: 'Stopped', status: 'suspended', dnsfilterOrganizationId: '3003', mappingStatus: 'active' }]);
  const result = await synchronizeManagedOrganizations(f.repo, 'actor', []);
  assert.equal(result.sync.needsReview, 0);
  assert.equal(result.organizations.length, 1);
  assert.equal(result.organizations[0].status, 'suspended');
  assert.deepEqual(f.creations, []);
  assert.deepEqual(f.audit, []);
});

// Execute the existing browser script with the DOM surface necessary for its
// organization panel; network calls and confirmation are controlled fixtures.
// No external DNSFilter/server/DB calls are made.
function organizationUiFixture() {
  const fs = require('node:fs');
  const path = require('node:path');
  const vm = require('node:vm');
  const raw = fs.readFileSync(path.join(__dirname, '..', 'public', 'js', 'secureGuardAdmin.js'), 'utf8');
  class Element {
    constructor(tagName = '') { this.tagName = tagName; this.children = []; this.dataset = {}; this.value = ''; this.textContent = ''; this.handlers = {}; }
    replaceChildren(...nodes) { this.children = nodes; }
    append(...nodes) { this.children.push(...nodes); }
    add(node) { this.append(node); }
    setAttribute(name, value) { this[name] = value; }
    addEventListener(name, fn) { this.handlers[name] = fn; }
    querySelector() { return this.button ??= new Element('button'); }
  }
  const nodes = new Map();
  const node = (id) => { if (!nodes.has(id)) nodes.set(id, new Element(id)); return nodes.get(id); };
  const calls = [];
  const state = { confirmed: true, audit: 0, syncFail: false, patchFail: false, remote: [{ id: '2002' }], local: [
    { id: 'two', organizationName: 'Org 02', status: 'active', mappingStatus: 'active', dnsfilterOrganizationId: '2002' },
    { id: 'three', organizationName: 'Org 03', status: 'active', mappingStatus: 'active', dnsfilterOrganizationId: '2003' },
    { id: 'four', organizationName: 'Org 04', status: 'suspended', mappingStatus: 'active', dnsfilterOrganizationId: '2004' },
    { id: 'draft', organizationName: 'Draft', status: 'suspended', mappingStatus: null, dnsfilterOrganizationId: null },
  ] };
  const context = vm.createContext({
    document: { getElementById: node, createElement: (tag) => new Element(tag), createTextNode: (text) => ({ textContent: text }) },
    Option: class extends Element { constructor(label, value) { super('option'); this.textContent = label; this.value = value; } },
    window: { confirm: () => state.confirmed },
    async mockFetch(path, options = {}) {
      calls.push({ path, method: options.method || 'GET', body: options.body });
      if (path === '/dnsfilter/organizations/sync') {
        if (state.syncFail) throw new Error('DNSFILTER_UNAVAILABLE');
        const issues = state.local.filter((org) => org.status === 'active' && org.dnsfilterOrganizationId && !state.remote.some((r) => r.id === org.dnsfilterOrganizationId)).map((org) => ({ dnsfilterOrganizationId: org.dnsfilterOrganizationId, code: 'LOCAL_MAPPING_NOT_IN_DNSFILTER' }));
        return { organizations: state.local.map((org) => ({ ...org })), sync: { imported: 0, skipped: 1, failed: 0, needsReview: issues.length, issues } };
      }
      if (path === '/organizations') return { organizations: state.local.map((org) => ({ ...org })) };
      if (path === '/dnsfilter/organizations') {
        if (state.remoteFail) throw new Error('DNSFILTER_UNAVAILABLE');
        return { organizations: state.remote };
      }
      if (path === '/organizations/three' && options.method === 'PATCH') {
        if (state.patchFail) throw new Error('OUTCOME_UNKNOWN');
        state.local[1].status = 'suspended';
        return { ...state.local[1] };
      }
      throw new Error('UNEXPECTED_CALL');
    },
    mockAudit: async () => { state.audit++; },
  });
  // Register the production functions without initiating the page's initial network call.
  const script = raw.replace(/\nsgSynchronize\(\)\.then\(sgLoadOverageAlerts\);\s*$/, '');
  assert.notEqual(script, raw);
  vm.runInContext(script + '\nsgAdminFetch = mockFetch; sgLoadAudit = mockAudit; sgLoadDetails = async () => {};', context);
  const run = (code) => vm.runInContext(code, context);
  const click = () => run("sgSuspendMissingOrganization('three')");
  const review = () => node('organization-review-list').children;
  const stop = () => review().find((item) => item.children[0].textContent === 'Org 03').children.find((child) => child.tagName === 'button');
  const patches = () => calls.filter((call) => call.method === 'PATCH');
  const normal = () => node('organizations').children.map((row) => row.dataset.organizationId);
  return { state, calls, node, run, click, review, stop, patches, normal, sync: () => run('sgSynchronize()') };
}

test('MSP panel separates missing/suspended/unmapped customers and guards ordinary selection', async () => {
  const f = organizationUiFixture(); await f.sync();
  assert.deepEqual(f.normal(), ['two']);
  assert.deepEqual(f.node('managed-organization-select').children.map((entry) => entry.value), ['', 'two']);
  assert.equal(f.review().length, 3);
  assert.match(f.review()[0].children[1].textContent, /DNSFilter側に存在しません/);
  assert.match(f.review()[1].children[1].textContent, /停止済み/);
  assert.match(f.review()[2].children[1].textContent, /連携未完了/);
  assert.equal(f.stop().disabled, false);
  f.node('managed-organization-select').value = 'three';
  assert.equal(f.run('sgSelectedOrganization()'), undefined);
  assert.equal(f.patches().length, 0);
});

test('explicit cancel sends no request and does not suspend', async () => {
  const f = organizationUiFixture(); await f.sync();
  f.state.confirmed = false; const before = f.calls.length; await f.click();
  assert.equal(f.calls.length, before);
  assert.equal(f.state.local[1].status, 'active');
});

test('fresh remote reappearance or unavailable/malformed list forbids suspension', async () => {
  for (const mode of ['reappear', 'unavailable', 'malformed', 'duplicate']) {
    const f = organizationUiFixture(); await f.sync();
    if (mode === 'reappear') f.state.remote.push({ id: '2003' });
    if (mode === 'unavailable') f.state.remoteFail = true;
    if (mode === 'malformed') f.state.remote.push({ id: null });
    if (mode === 'duplicate') f.state.remote.push({ id: '2002' });
    await f.click();
    assert.equal(f.patches().length, 0, mode);
    assert.equal(f.stop().disabled, true, mode);
    assert.equal(f.state.local[1].status, 'active', mode);
  }
});

test('confirmed missing customer uses one existing status-only PATCH and retains history', async () => {
  const f = organizationUiFixture(); await f.sync();
  const handler = f.stop().handlers.click;
  await Promise.all([handler(), handler()]);
  assert.deepEqual(f.patches(), [{ path: '/organizations/three', method: 'PATCH', body: '{"status":"suspended"}' }]);
  assert.deepEqual(f.normal(), ['two']);
  assert.equal(f.state.local.length, 4);
  assert.equal(f.state.local[1].dnsfilterOrganizationId, '2003');
  assert.match(f.review()[0].children[1].textContent, /停止済み/);
  assert.equal(f.stop(), undefined);
  assert.ok(f.state.audit >= 2);
  await f.sync();
  assert.equal(f.patches().length, 1);
  assert.equal(f.state.local[1].status, 'suspended');
});

test('unknown PATCH outcome is not automatically or repeatedly sent before a new sync', async () => {
  const f = organizationUiFixture(); await f.sync(); f.state.patchFail = true;
  await f.click(); await f.click();
  assert.equal(f.patches().length, 1);
  assert.equal(f.stop().disabled, true);
  assert.match(f.node('organization-review-status').textContent, /結果が不明/);
});

test('failed sync retains previous review and does not permit stopping or invent a successful status', async () => {
  const f = organizationUiFixture(); await f.sync(); f.state.syncFail = true;
  await f.sync(); await f.click();
  assert.deepEqual(f.normal(), ['two']);
  assert.match(f.node('organizations').children[0].children[1].textContent, /連携状態未確認/);
  assert.equal(f.stop().disabled, true);
  assert.equal(f.patches().length, 0);
});

test('successful re-sync restores active mapping visibility, never auto-reactivates a suspended customer', async () => {
  const f = organizationUiFixture(); await f.sync();
  f.state.remote.push({ id: '2003' }, { id: '2004' });
  await f.sync();
  assert.deepEqual(f.normal(), ['two', 'three']);
  assert.equal(f.review().length, 2);
  assert.equal(f.patches().length, 0);
});
