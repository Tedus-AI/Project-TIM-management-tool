'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const schema = require('../../js/core/schema.js');
const merge = require('../../js/core/merge.js');
const { createStore } = require('../../js/core/store.js');

/** In-memory backend shared by several "clients" (simulates one JSON file on a network drive). */
function memFile(initialText) {
  const f = { text: initialText || '', writes: 0 };
  return {
    file: f,
    backend: () => ({
      kind: 'mem',
      label: () => 'mem.json',
      head: async () => f.text.slice(0, 512),
      read: async () => f.text,
      write: async (t) => { f.text = t; f.writes++; },
    }),
  };
}

async function open(file, name) {
  const st = createStore({ saveDelay: 1 });
  st.setUser(name || 'u');
  const text = file.file.text;
  const db = text ? schema.normalizeDb(JSON.parse(text)) : schema.newDb();
  st.attach(file.backend(), db);
  return st;
}

function addProject(st, name) {
  const p = schema.newProject({ name });
  st.mutateDb(db => { db.projects[p.id] = p; }, { projects: [p.id] });
  return p.id;
}

test('serializeDb puts rev in the head', () => {
  const db = schema.newDb(); db.rev = 42;
  const s = merge.serializeDb(db);
  assert.equal(merge.revFromHead(s.slice(0, 120)), 42);
  assert.ok(s.indexOf('"images"') > s.indexOf('"projects"'));
});

test('save, undo coalescing and change log', async () => {
  const file = memFile('');
  const st = await open(file, 'alice');
  const pid = addProject(st, 'Alpha');
  const it = schema.newItem({ item_no: 'A1', location_id: st.db.projects[pid].locations[0].id });
  st.mutateProject(pid, p => { p.items.push(it); }, { changes: [{ kind: 'add', target_id: it.id, item_no: 'A1' }] });
  // three keystrokes → one undo step, one log entry
  ['A', 'A9', 'A99'].forEach(v => st.mutateProject(pid, p => { p.items[0].vendor = v; },
    { coalesce: 'v', changes: [{ target_id: it.id, item_no: 'A1', field: 'vendor', from: '', to: v }] }));
  const log = st.db.projects[pid].changelog;
  assert.equal(log.length, 2);
  assert.equal(log[1].to, 'A99'); assert.equal(log[1].from, '（空）'); assert.equal(log[1].user, 'alice');
  assert.equal(st.undo('p:' + pid), true);
  assert.equal(st.db.projects[pid].items[0].vendor, '');
  assert.equal(st.redo('p:' + pid), true);
  assert.equal(st.db.projects[pid].items[0].vendor, 'A99');
  // text-only entries (batch summaries) are logged as they are, one after another, without merging
  st.mutateProject(pid, p => { p.items[0].note = 'x'; }, { changes: [{ kind: 'edit', text: '批次修改（31 個欄位）' }, { kind: 'edit', text: '覆蓋元件帶入用過的資料（元件快選）：LDO-A' }] });
  assert.deepEqual(st.db.projects[pid].changelog.slice(2).map(c => c.text), ['批次修改（31 個欄位）', '覆蓋元件帶入用過的資料（元件快選）：LDO-A']);
  await st.flush();
  const saved = JSON.parse(file.file.text);
  assert.equal(saved.schema, 'tim-db');
  assert.equal(saved.projects[pid].items[0].vendor, 'A99');
  assert.equal(saved.rev, st.db.rev);
  assert.equal(st.status.state, 'saved');
});

test('two clients editing different projects both survive', async () => {
  const file = memFile('');
  const a = await open(file, 'alice');
  const p1 = addProject(a, 'P1');
  const p2 = addProject(a, 'P2');
  await a.flush();
  const b = await open(file, 'bob');
  a.mutateProject(p1, p => { p.customer = 'from alice'; });
  b.mutateProject(p2, p => { p.customer = 'from bob'; });
  await a.flush();
  await b.flush();                         // b must merge, not overwrite alice
  const disk = JSON.parse(file.file.text);
  assert.equal(disk.projects[p1].customer, 'from alice');
  assert.equal(disk.projects[p2].customer, 'from bob');
  assert.equal(b.db.projects[p1].customer, 'from alice');   // b adopted alice's change
  assert.equal(b.conflicts.length, 0);
  await a.syncCheck();
  assert.equal(a.db.projects[p2].customer, 'from bob');     // a pulled bob's change
});

test('same project edited by two clients → conflict copy, nothing lost', async () => {
  const file = memFile('');
  const a = await open(file, 'alice');
  const p1 = addProject(a, 'Shared');
  await a.flush();
  const b = await open(file, 'bob');
  a.mutateProject(p1, p => { p.customer = 'A'; });
  b.mutateProject(p1, p => { p.customer = 'B'; });
  await a.flush();
  await b.flush();
  const disk = JSON.parse(file.file.text);
  const projects = Object.values(disk.projects);
  assert.equal(projects.length, 2);
  assert.equal(disk.projects[p1].customer, 'A');
  const copy = projects.find(p => p.id !== p1);
  assert.equal(copy.customer, 'B');
  assert.match(copy.name, /衝突副本/);
  assert.equal(b.conflicts[0].type, 'conflict');
});

test('delete vs remote edit keeps the edited project', async () => {
  const file = memFile('');
  const a = await open(file, 'alice');
  const p1 = addProject(a, 'X');
  await a.flush();
  const b = await open(file, 'bob');
  a.mutateProject(p1, p => { p.customer = 'edited'; });
  await a.flush();
  b.mutateDb(db => { delete db.projects[p1]; }, { deletedProjects: [p1] });
  await b.flush();
  const disk = JSON.parse(file.file.text);
  assert.equal(disk.projects[p1].customer, 'edited');
  assert.equal(b.conflicts[0].type, 'delete_skipped');
  assert.equal(b.db.projects[p1].customer, 'edited');
});

test('corrupt or foreign file → read-only, never overwritten', async () => {
  const file = memFile('');
  const a = await open(file, 'alice');
  addProject(a, 'X');
  await a.flush();
  file.file.text = '{"thermal_reports": {}}';
  a.mutateDb(db => { db.settings.pressure_warn_pct = 75; }, { settings: true });
  await a.flush();
  assert.equal(a.readonly, true);
  assert.equal(file.file.text, '{"thermal_reports": {}}');
  assert.equal(a.mutateDb(db => { db.settings.pressure_warn_pct = 70; }, { settings: true }), false);
});

test('edit during an in-flight save is not lost and does not clobber remote edits', async () => {
  const file = memFile('');
  const a = await open(file, 'alice');
  const p1 = addProject(a, 'P1');
  await a.flush();
  // slow writer to open a window for concurrent edits
  const slow = a.backend.write;
  a.backend.write = async (t) => { await new Promise(r => setTimeout(r, 30)); return slow(t); };
  a.mutateProject(p1, p => { p.customer = 'first'; });
  const pending = a.saveNow();
  await new Promise(r => setTimeout(r, 5));
  a.mutateProject(p1, p => { p.code = 'second'; });
  await pending;
  await a.flush();
  const disk = JSON.parse(file.file.text);
  assert.equal(disk.projects[p1].customer, 'first');
  assert.equal(disk.projects[p1].code, 'second');
});

test('orphan images are pruned but undo history keeps them alive', async () => {
  const file = memFile('');
  const a = await open(file, 'alice');
  const pid = addProject(a, 'Img');
  let imgId;
  a.mutateProject(pid, p => {
    imgId = a.addImage({ data: 'data:image/png;base64,AAAA', w: 1, h: 1 });
    p.views.push(schema.newView({ image_id: imgId }));
  });
  await a.flush();
  assert.ok(JSON.parse(file.file.text).images[imgId]);
  a.mutateProject(pid, p => { p.views = []; });
  await a.flush();
  assert.ok(JSON.parse(file.file.text).images[imgId], 'kept while undo can restore the view');
  a.clearHistory('p:' + pid);
  a.mutateProject(pid, p => { p.customer = 'x'; }, { noUndo: true });
  await a.flush();
  assert.equal(JSON.parse(file.file.text).images[imgId], undefined);
});

test('remote edit adopted mid-save + local edit of the same project → conflict copy, not overwrite', async () => {
  const file = memFile('');
  const a = await open(file, 'alice');
  const P = addProject(a, 'P');
  const Q = addProject(a, 'Q');
  await a.flush();
  const b = await open(file, 'bob');
  b.mutateProject(P, p => { p.customer = 'bob'; });
  await b.flush();                                   // disk now has bob's P
  const slow = a.backend.write;
  a.backend.write = async (t) => { await new Promise(r => setTimeout(r, 30)); return slow(t); };
  a.mutateProject(Q, p => { p.customer = 'alice-q'; });
  const pending = a.saveNow();                       // merge path (disk rev moved)
  await new Promise(r => setTimeout(r, 5));
  a.mutateProject(P, p => { p.code = 'alice-p'; });  // edits P while the save is in flight
  await pending;
  await a.flush();
  const disk = JSON.parse(file.file.text);
  assert.equal(disk.projects[P].customer, 'bob', "bob's edit must survive");
  const copy = Object.values(disk.projects).find(p => p.id !== P && p.id !== Q);
  assert.ok(copy, 'alice edit kept as a conflict copy');
  assert.equal(copy.code, 'alice-p');
  assert.equal(disk.projects[Q].customer, 'alice-q');
});

/**
 * File with an eTag (simulates SharePoint): a write is rejected with 412 (error.conflict) when
 * the file changed since this client's last head / read. `f.fail` injects one failing write;
 * `land: true` means it reached the server anyway (timeout after the upload).
 */
function etagFile() {
  const f = { text: '', etag: 1, writes: 0, rejected: 0, fail: null };
  return {
    file: f,
    backend: () => {
      let seen = null;
      return {
        kind: 'sp', label: () => 'sp',
        head: async () => { seen = f.etag; return f.text.slice(0, 512); },
        read: async () => { seen = f.etag; return f.text; },
        write: async (t) => {
          if (f.fail) { const x = f.fail; f.fail = null; if (x.land) { f.text = t; f.etag++; } throw x.err; }
          if (seen !== f.etag) { f.rejected++; throw Object.assign(new Error('412'), { conflict: true, status: 412 }); }
          f.text = t; f.etag++; seen = f.etag; f.writes++;
        },
      };
    },
  };
}

test('eTag storage: two saves at the same moment → the 412 loser merges and writes again', async () => {
  const file = etagFile();
  const a = await open(file, 'alice');
  const P = addProject(a, 'P');
  const Q = addProject(a, 'Q');
  await a.flush();
  const b = await open(file, 'bob');
  a.mutateProject(P, p => { p.customer = 'alice'; });
  b.mutateProject(Q, p => { p.customer = 'bob'; });
  await Promise.all([a.saveNow(), b.saveNow()]);     // both read the same eTag, then both write
  await a.flush(); await b.flush();
  assert.equal(file.file.rejected, 1, 'one write was rejected with 412');
  const disk = JSON.parse(file.file.text);
  assert.equal(disk.projects[P].customer, 'alice');
  assert.equal(disk.projects[Q].customer, 'bob');
  assert.equal(Object.keys(disk.projects).length, 2, 'no conflict copies');
  assert.equal(a.conflicts.length + b.conflicts.length, 0);
  assert.equal(b.status.state, 'saved');
  await a.syncCheck();
  assert.equal(a.db.projects[Q].customer, 'bob', 'the other client picks it up');
});

test('eTag storage: a timed-out write that did land is not reported as a conflict with ourselves', async () => {
  const file = etagFile();
  const a = await open(file, 'alice');
  const P = addProject(a, 'P');
  await a.flush();
  a.mutateProject(P, p => { p.customer = 'v1'; });
  file.file.fail = { land: true, err: Object.assign(new Error('SharePoint 連線逾時'), { network: true, uncertain: true }) };
  await a.saveNow();
  assert.equal(a.status.state, 'error');
  assert.equal(JSON.parse(file.file.text).projects[P].customer, 'v1', 'the write reached the file');
  a.mutateProject(P, p => { p.customer = 'v2'; });
  await a.saveNow();
  await a.flush();
  const disk = JSON.parse(file.file.text);
  assert.equal(Object.keys(disk.projects).length, 1, 'no conflict copy of our own edit');
  assert.equal(disk.projects[P].customer, 'v2');
  assert.equal(a.conflicts.length, 0);
  assert.equal(a.status.state, 'saved');
});

test('eTag storage: a failed write that did not land is simply retried', async () => {
  const file = etagFile();
  const a = await open(file, 'alice');
  const P = addProject(a, 'P');
  await a.flush();
  a.mutateProject(P, p => { p.customer = 'v1'; });
  file.file.fail = { land: false, err: Object.assign(new Error('SharePoint 連線逾時'), { network: true, uncertain: true }) };
  await a.saveNow();
  assert.equal(a.status.state, 'error');
  await a.saveNow();
  const disk = JSON.parse(file.file.text);
  assert.equal(disk.projects[P].customer, 'v1');
  assert.equal(Object.keys(disk.projects).length, 1);
  assert.equal(a.status.state, 'saved');
});

test('contacts: shared by every project, merged per record like projects and materials', async () => {
  const file = memFile('');
  const a = await open(file, 'alice');
  const f = schema.newContactOrg({ kind: 'factory', name: '甲廠', is_default: true });
  const s = schema.newContactOrg({ kind: 'supplier', name: 'Vendor-A', brands: ['Vendor-A'] });
  a.mutateContacts(c => { c[f.id] = f; c[s.id] = s; }, { touched: [f.id, s.id] });
  await a.flush();
  const b = await open(file, 'bob');
  assert.equal(b.db.contacts[f.id].name, '甲廠');
  // different organisations → both survive
  a.mutateContacts(c => { c[f.id].note = 'from alice'; }, { touched: [f.id] });
  b.mutateContacts(c => { c[s.id].people.push(schema.newContactPerson({ name: 'Amy', email: 'amy@vendor-a.example' })); }, { touched: [s.id] });
  await a.flush();
  await b.flush();
  let disk = JSON.parse(file.file.text);
  assert.equal(disk.contacts[f.id].note, 'from alice');
  assert.equal(disk.contacts[s.id].people[0].name, 'Amy');
  assert.equal(b.conflicts.length, 0);
  // same organisation → theirs stays, ours is a copy that is never the default factory
  await a.syncCheck();
  a.mutateContacts(c => { c[f.id].note = 'A'; }, { touched: [f.id] });
  b.mutateContacts(c => { c[f.id].note = 'B'; }, { touched: [f.id] });
  await a.flush();
  await b.flush();
  disk = JSON.parse(file.file.text);
  const orgs = Object.values(disk.contacts);
  assert.equal(orgs.length, 3);
  assert.equal(disk.contacts[f.id].note, 'A');
  const copy = orgs.find(o => o.id !== f.id && o.id !== s.id);
  assert.equal(copy.note, 'B');
  assert.match(copy.name, /^甲廠 \(衝突副本/);
  assert.equal(copy.is_default, false);
  assert.equal(b.conflicts[0].kind, 'contacts');
  // undo scope 'ct'; deleting is merge-safe too
  b.mutateContacts(c => { delete c[s.id]; }, { deleted: [s.id] });
  assert.equal(b.db.contacts[s.id], undefined);
  assert.equal(b.undo('ct'), true);
  assert.equal(b.db.contacts[s.id].name, 'Vendor-A');
  b.mutateContacts(c => { delete c[s.id]; }, { deleted: [s.id] });
  await b.flush();
  assert.equal(JSON.parse(file.file.text).contacts[s.id], undefined);
});

test('older database files without contacts or preps load with empty ones', () => {
  const old = JSON.parse(merge.serializeDb(schema.newDb()));
  delete old.contacts;
  const p = schema.newProject({ name: 'Old' });
  delete p.preps;
  old.projects[p.id] = p;
  const db = schema.normalizeDb(old);
  assert.deepEqual(db.contacts, {});
  assert.deepEqual(db.projects[p.id].preps, []);
  const n = schema.normalizeDb(Object.assign(old, { contacts: { x: { name: '乙廠', kind: 'factory' } } }));
  const org = Object.values(n.contacts)[0];
  assert.equal(org.id, 'x', 'the key is the id, as for projects and materials');
  assert.deepEqual(org.people, []);
});

test('schema version 3 (released archive): older files open, newer ones are refused (an older tool stays read-only)', () => {
  const db = JSON.parse(merge.serializeDb(schema.newDb()));
  assert.equal(db.schema_version, 3);
  assert.deepEqual(db.released, {});
  assert.equal(schema.validateDb(Object.assign({}, db, { schema_version: 1 })).ok, true);
  assert.equal(schema.validateDb(Object.assign({}, db, { schema_version: 2 })).ok, true);
  assert.equal(schema.validateDb(db).ok, true);
  const v4 = schema.validateDb(Object.assign({}, db, { schema_version: 4 }));
  assert.equal(v4.ok, false);
  assert.match(v4.error, /比此工具新/);
  const v2 = JSON.parse(merge.serializeDb(schema.newDb()));
  delete v2.released; v2.schema_version = 2;
  assert.deepEqual(schema.normalizeDb(v2).released, {}, 'a version 2 file gets an empty archive');
});

// ───────────── undo with several people on one file ─────────────

/** Library with X and Y on disk, opened by two clients. */
async function twoLibraries() {
  const file = memFile('');
  const a = await open(file, 'alice');
  const X = schema.newMaterial({ vendor: 'Vendor-A', model: 'X' }), Y = schema.newMaterial({ vendor: 'Vendor-A', model: 'Y' });
  a.mutateMaterials(m => { m[X.id] = X; m[Y.id] = Y; }, { touched: [X.id, Y.id] });
  await a.flush();
  const b = await open(file, 'bob');
  return { file, a, b, x: X.id, y: Y.id, disk: () => JSON.parse(file.file.text) };
}
const setK = (st, id, k) => st.mutateMaterials(m => { m[id].k = k; }, { touched: [id] });

test('library undo only takes back our own edit, not what others changed, added or deleted meanwhile', async () => {
  const { a, b, x, y, disk } = await twoLibraries();
  const W = schema.newMaterial({ vendor: 'Vendor-A', model: 'W' });
  a.mutateMaterials(m => { m[W.id] = W; }, { touched: [W.id] });
  await a.flush();
  setK(a, x, 3); await a.flush();
  await b.syncCheck();
  const Z = schema.newMaterial({ vendor: 'Vendor-B', model: 'Z' });
  b.mutateMaterials(m => { m[y].k = 9; m[Z.id] = Z; delete m[W.id]; }, { touched: [y, Z.id], deleted: [W.id] });
  await b.flush();
  await a.syncCheck();
  assert.equal(a.db.materials[y].k, 9);

  assert.equal(a.undo('lib'), true);
  await a.flush();
  assert.equal(disk().materials[x].k, null, 'our own edit is undone');
  assert.equal(disk().materials[y].k, 9, 'their edit stays');
  assert.ok(disk().materials[Z.id], 'their new material stays');
  assert.ok(!disk().materials[W.id], 'what they deleted does not come back');
  assert.equal(a.redo('lib'), true);
  await a.flush();
  assert.deepEqual([disk().materials[x].k, disk().materials[y].k, !!disk().materials[Z.id], !!disk().materials[W.id]], [3, 9, true, false]);
  assert.equal(a.conflicts.length, 0);
});

test('library undo after a save that merged someone else\'s changes keeps them too', async () => {
  const { a, b, x, y, disk } = await twoLibraries();
  setK(b, y, 9); await b.flush();
  setK(a, x, 3); await a.flush();            // not synced before: this save takes the merge path
  a.undo('lib'); await a.flush();
  assert.deepEqual([disk().materials[x].k, disk().materials[y].k], [null, 9]);
  assert.equal(a.conflicts.length, 0);
});

test('library undo: a material someone else edited after us keeps their version, and the step that would do nothing is dropped', async () => {
  const { a, b, x, y, disk } = await twoLibraries();
  setK(a, y, 5); await a.flush();
  setK(a, x, 3); await a.flush();
  await b.syncCheck();
  setK(b, x, 7); await b.flush();
  await a.syncCheck();
  assert.equal(a.undo('lib'), true);          // straight to the edit of Y
  await a.flush();
  assert.deepEqual([disk().materials[x].k, disk().materials[y].k], [7, null]);
});

test('library undo does not mark records as edited when only their rev moved on', async () => {
  const { a, b, x, y, disk } = await twoLibraries();
  setK(a, x, 3); setK(a, y, 5);
  await a.flush();
  await b.syncCheck();
  setK(b, x, 7); await b.flush();             // alice has not seen this yet
  a.undo('lib');                              // takes back Y only
  await a.flush();
  assert.deepEqual([disk().materials[x].k, disk().materials[y].k], [7, null]);
  assert.equal(a.conflicts.length, 0, 'no false conflict on X');
});

test('contacts undo keeps what others changed', async () => {
  const file = memFile('');
  const a = await open(file, 'alice');
  const f = schema.newContactOrg({ kind: 'factory', name: '甲廠' }), g = schema.newContactOrg({ kind: 'supplier', name: 'Vendor-A' });
  a.mutateContacts(c => { c[f.id] = f; c[g.id] = g; }, { touched: [f.id, g.id] });
  await a.flush();
  const b = await open(file, 'bob');
  a.mutateContacts(c => { c[f.id].note = 'mine'; }, { touched: [f.id] }); await a.flush();
  await b.syncCheck();
  b.mutateContacts(c => { c[g.id].note = 'theirs'; }, { touched: [g.id] }); await b.flush();
  await a.syncCheck();
  a.undo('ct'); await a.flush();
  const disk = JSON.parse(file.file.text).contacts;
  assert.deepEqual([disk[f.id].note || '', disk[g.id].note], ['', 'theirs']);
});

/** Backend whose next write waits until release() — to act while a save is on its way. */
function slowWrites(file) {
  let gate = null;
  const be = file.backend(), write = be.write;
  be.write = async t => { if (gate) await gate.p; return write(t); };
  return { be, hold() { let r; const p = new Promise(x => { r = x; }); gate = { p }; return () => { gate = null; r(); }; } };
}
const tick = () => new Promise(r => setTimeout(r, 5));

test('undo while a save is on its way: the next save does not take our own project for someone else\'s', async () => {
  for (const merging of [false, true]) {
    const file = memFile('');
    const slow = slowWrites(file);
    const a = createStore({ saveDelay: 1e6 });
    a.setUser('alice'); a.attach(slow.be, schema.newDb());
    const pid = addProject(a, 'P');
    await a.flush();
    for (const v of ['1', '2']) { a.mutateProject(pid, p => { p.note = v; }); await a.flush(); }
    if (merging) { const c = await open(file, 'carol'); addProject(c, 'Other'); await c.flush(); }
    const release = slow.hold();
    a.mutateProject(pid, p => { p.note = '3'; });
    const saving = a.saveNow();
    await tick();
    a.undo('p:' + pid); a.undo('p:' + pid);
    release();
    await saving;
    const onDisk = () => JSON.parse(file.file.text);
    assert.equal(a._debug().base.projects[pid], onDisk().projects[pid].rev, 'base = the rev that was written (merging: ' + merging + ')');
    const b = await open(file, 'bob');
    addProject(b, 'P2'); await b.flush();
    await a.flush();
    assert.equal(a.conflicts.length, 0, 'no conflict with ourselves (merging: ' + merging + ')');
    assert.deepEqual(Object.values(onDisk().projects).map(p => p.name).sort(), merging ? ['Other', 'P', 'P2'] : ['P', 'P2']);
    assert.equal(onDisk().projects[pid].note, '1');
  }
});

test('a project created while a save is on its way is not reported as restored', async () => {
  const file = memFile('');
  const slow = slowWrites(file);
  const a = createStore({ saveDelay: 1e6 });
  a.setUser('alice'); a.attach(slow.be, schema.newDb());
  addProject(a, 'P1');
  const release = slow.hold();
  const saving = a.saveNow();
  await tick();
  addProject(a, 'P2');
  release();
  await saving;
  const b = await open(file, 'bob');
  addProject(b, 'P3'); await b.flush();
  await a.flush();
  assert.equal(a.conflicts.length, 0);
  assert.deepEqual(Object.values(JSON.parse(file.file.text).projects).map(p => p.name).sort(), ['P1', 'P2', 'P3']);
});
