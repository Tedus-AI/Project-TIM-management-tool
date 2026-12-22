/* TIM Management Tool — application store: single source of truth, undo/redo,
 * change log, dirty tracking, autosave with optimistic-concurrency merge.
 * No DOM access; the storage backend is injected ({ kind, label(), head(), read(), write(text) }).
 */
(function (root, factory) {
  const isNode = typeof module === 'object' && module.exports;
  const util = isNode ? require('./util.js') : root.TIM.util;
  const schema = isNode ? require('./schema.js') : root.TIM.schema;
  const merge = isNode ? require('./merge.js') : root.TIM.merge;
  const released = isNode ? require('./released.js') : root.TIM.released;
  const mod = factory(util, schema, merge, released);
  if (isNode) module.exports = mod;
  else { root.TIM = root.TIM || {}; root.TIM.storeLib = mod; }
})(typeof self !== 'undefined' ? self : this, function (util, schema, merge, released) {
  'use strict';

  const UNDO_MAX = 80;
  const COALESCE_MS = 2500;        // consecutive edits of the same field → one undo step
  const LOG_COALESCE_MS = 90 * 1000; // … and one change-log entry
  const LOG_MAX = 5000;

  function createStore(opts) {
    opts = opts || {};
    const S = {
      db: null,
      backend: null,
      readonly: false,
      readonlyReason: '',
      status: { state: 'idle', at: null, error: '' },
      conflicts: [],
      version: 0,
      saveDelay: opts.saveDelay == null ? 800 : opts.saveDelay,
      onSaved: null,          // (taken) after every successful write: { projects:Set, materials:Set, contacts:Set, images:Set, settings, deletedProjects:Set, … }
    };
    const K = schema.RECORD_KINDS, D = schema.DELETED_KEY;
    const emptyRevs = rev => K.reduce((b, kind) => { b[kind] = {}; return b; }, { rev: rev || 0 });
    let base = emptyRevs(0);
    let dirty = freshDirty();
    const undo = {}, redo = {};
    let lastMut = { scope: null, key: null, at: 0 };
    const listeners = new Set();
    let userFn = () => '';
    let saveTimer = null, saving = null, saveAgain = false;

    function freshDirty() {
      const d = { images: new Set(), settings: false };
      K.forEach(kind => { d[kind] = new Set(); d[D[kind]] = new Set(); });
      return d;
    }
    function hasDirty() {
      return !!(dirty.images.size || dirty.settings || K.some(kind => dirty[kind].size || dirty[D[kind]].size));
    }
    /** Mark records written / deleted (the other set loses them). */
    function touch(kind, id) { dirty[kind].add(id); dirty[D[kind]].delete(id); }
    function drop(kind, id) { dirty[D[kind]].add(id); dirty[kind].delete(id); }

    function emit() {
      S.version++;
      listeners.forEach(fn => { try { fn(S); } catch (e) { console.error(e); } });
    }
    function subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); }
    function setStatus(state, error) {
      S.status = { state, at: util.nowIso(), error: error || '' };
    }
    function user() { try { return userFn() || ''; } catch (e) { return ''; } }
    function setUser(fn) { userFn = typeof fn === 'function' ? fn : () => fn; }

    function syncBaseFromDb() { base = revsOf(S.db); }

    /** Attach a freshly opened DB. opts.readonly + reason for corrupt / foreign files. */
    function attach(backend, db, o) {
      o = o || {};
      S.backend = backend;
      S.db = db;
      S.readonly = !!o.readonly;
      S.readonlyReason = o.reason || '';
      S.conflicts = [];
      dirty = freshDirty();
      Object.keys(undo).forEach(k => delete undo[k]);
      Object.keys(redo).forEach(k => delete redo[k]);
      lastMut = { scope: null, key: null, at: 0 };
      if (db) syncBaseFromDb();
      setStatus(S.readonly ? 'readonly' : 'saved');
      emit();
    }

    function detach() {
      clearTimeout(saveTimer);
      S.backend = null; S.db = null; S.readonly = false; S.readonlyReason = '';
      dirty = freshDirty();
      setStatus('idle');
      emit();
    }

    // ───────────── undo / redo ─────────────
    // undo scopes: 'p:<id>' a project, 'lib' the material library, 'ct' the contacts
    const LIST_SCOPE = { lib: 'materials', ct: 'contacts' };
    /** Content of a record without its rev (a save moves the rev on, that is not an edit). */
    const contentOf = rec => JSON.stringify(Object.assign({}, rec, { rev: 0 }));
    function scopeSnapshot(scope) {
      if (LIST_SCOPE[scope]) return JSON.stringify(S.db[LIST_SCOPE[scope]]);
      const pid = scope.slice(2);
      const p = S.db.projects[pid];
      return p ? JSON.stringify(p) : null;
    }
    function pushUndo(scope, coalesceKey) {
      const now = Date.now();
      const same = coalesceKey && lastMut.scope === scope && lastMut.key === coalesceKey && (now - lastMut.at) < COALESCE_MS;
      lastMut = { scope, key: coalesceKey || null, at: now };
      if (same) return;
      const snap = scopeSnapshot(scope);
      if (snap === null) return;
      (undo[scope] = undo[scope] || []).push(snap);
      if (undo[scope].length > UNDO_MAX) undo[scope].shift();
      redo[scope] = [];
    }
    function restoreScope(scope, snap) {
      if (LIST_SCOPE[scope]) {
        const kind = LIST_SCOPE[scope];
        const before = S.db[kind];
        const after = JSON.parse(snap);
        Object.keys(before).forEach(id => { if (!after[id]) drop(kind, id); });
        Object.keys(after).forEach(id => {
          if (before[id] && contentOf(before[id]) === contentOf(after[id])) after[id] = before[id];   // not part of this step
          else dirty[kind].add(id);
          dirty[D[kind]].delete(id);
        });
        S.db[kind] = after;
      } else {
        const pid = scope.slice(2);
        S.db.projects[pid] = JSON.parse(snap);
        dirty.projects.add(pid);
      }
    }
    function canUndo(scope) { return !S.readonly && !!(undo[scope] && undo[scope].length); }
    function canRedo(scope) { return !S.readonly && !!(redo[scope] && redo[scope].length); }
    function doUndo(scope) {
      if (!canUndo(scope)) return false;
      const cur = scopeSnapshot(scope);
      (redo[scope] = redo[scope] || []).push(cur);
      restoreScope(scope, undo[scope].pop());
      lastMut = { scope: null, key: null, at: 0 };
      changed();
      return true;
    }
    function doRedo(scope) {
      if (!canRedo(scope)) return false;
      const cur = scopeSnapshot(scope);
      (undo[scope] = undo[scope] || []).push(cur);
      restoreScope(scope, redo[scope].pop());
      lastMut = { scope: null, key: null, at: 0 };
      changed();
      return true;
    }
    function clearHistory(scope) { delete undo[scope]; delete redo[scope]; }
    /**
     * Shared lists: someone else changed / added / deleted the records `ids` (already in S.db). A step holds the whole
     * list, so their version goes into every step — undo and redo then only move our own edits. Steps left without
     * any difference are dropped (they would do nothing).
     */
    function rebaseHistory(scope, ids) {
      const live = S.db[LIST_SCOPE[scope]];
      const contentOfList = list => Object.keys(list).sort().map(id => id + contentOf(list[id])).join('\n');
      [undo, redo].forEach(stacks => {
        if (!stacks[scope]) return;
        let next = contentOfList(live);
        const kept = [];
        stacks[scope].slice().reverse().forEach(snap => {
          const list = JSON.parse(snap);
          ids.forEach(id => { if (live[id]) list[id] = live[id]; else delete list[id]; });
          const c = contentOfList(list);
          if (c === next) return;
          next = c;
          kept.unshift(JSON.stringify(list));
        });
        stacks[scope] = kept;
      });
      if (lastMut.scope === scope) lastMut = { scope: null, key: null, at: 0 };
    }

    // ───────────── change log ─────────────
    function appendChangelog(p, changes) {
      const who = user();
      const now = Date.now();
      p.changelog = p.changelog || [];
      changes.forEach(c => {
        const entry = {
          id: util.uid('chg'), ts: new Date(now).toISOString(), user: who,
          kind: c.kind || 'edit', target: c.target || 'item', target_id: c.target_id || null,
          item_no: c.item_no || '', field: c.field || '', from: c.from === undefined ? '' : util.displayValue(c.from),
          to: c.to === undefined ? '' : util.displayValue(c.to), text: c.text || '', ecn: c.ecn || '',
        };
        const last = p.changelog[p.changelog.length - 1];
        // text-only entries (batch summaries) are kept as they are: never merged, never "unchanged"
        if (entry.kind === 'edit' && !entry.text && last && last.kind === 'edit' && !last.text && last.user === who && last.target_id === entry.target_id &&
            last.field === entry.field && (now - new Date(last.ts).getTime()) < LOG_COALESCE_MS) {
          last.to = entry.to;
          last.ts = entry.ts;
          if (entry.item_no) last.item_no = entry.item_no;
          if (last.from === last.to) p.changelog.pop();   // edited back to the original value
          return;
        }
        if (entry.kind === 'edit' && !entry.text && entry.from === entry.to) return;
        p.changelog.push(entry);
      });
      if (p.changelog.length > LOG_MAX) p.changelog.splice(0, p.changelog.length - LOG_MAX);
    }

    // ───────────── mutations ─────────────
    function guard() {
      if (!S.db) return false;
      if (S.readonly) return false;
      return true;
    }

    /**
     * Mutate one project. fn(project) edits in place.
     * o.coalesce: key — consecutive same-key edits share one undo step.
     * o.changes:  [{kind, target, target_id, item_no, field, from, to, text}] — appended to the change log.
     * o.noUndo:   skip the undo snapshot.
     */
    function mutateProject(pid, fn, o) {
      o = o || {};
      if (!guard()) return false;
      const p = S.db.projects[pid];
      if (!p) return false;
      if (!o.noUndo) pushUndo('p:' + pid, o.coalesce);
      const pns = released.liveIndex([p]);
      const r = fn(p);
      if (r === false) return false;
      keepReleased(pns);
      if (o.changes && o.changes.length) appendChangelog(p, o.changes);
      p.updated_at = util.nowIso();
      p.updated_by = user();
      dirty.projects.add(pid);
      if (o.images) o.images.forEach(id => dirty.images.add(id));
      changed();
      return true;
    }

    /** Mutate a shared list: kind 'materials' (undo scope 'lib') or 'contacts' ('ct'). o.touched: ids changed, o.deleted: ids removed. */
    function mutateList(kind, scope, fn, o) {
      o = o || {};
      if (!guard()) return false;
      if (!o.noUndo) pushUndo(scope, o.coalesce);
      const r = fn(S.db[kind]);
      if (r === false) return false;
      const now = util.nowIso();
      (o.touched || []).forEach(id => { if (S.db[kind][id]) { S.db[kind][id].updated_at = now; touch(kind, id); } });
      (o.deleted || []).forEach(id => drop(kind, id));
      changed();
      return true;
    }
    function mutateMaterials(fn, o) { return mutateList('materials', 'lib', fn, o); }
    function mutateContacts(fn, o) { return mutateList('contacts', 'ct', fn, o); }

    /**
     * Structural DB change without undo (create / delete project, settings, cascades).
     * o: { projects:[ids touched], deletedProjects:[ids], materials:[ids], deletedMaterials:[ids], contacts:[ids], deletedContacts:[ids], images:[ids], settings:bool }
     */
    function mutateDb(fn, o) {
      o = o || {};
      if (!guard()) return false;
      const pns = released.liveIndex(Object.values(S.db.projects));
      const r = fn(S.db);
      if (r === false) return false;
      keepReleased(pns);
      K.forEach(kind => {
        (o[kind] || []).forEach(id => touch(kind, id));
        (o[D[kind]] || []).forEach(id => { drop(kind, id); if (kind === 'projects') clearHistory('p:' + id); });
      });
      (o.images || []).forEach(id => dirty.images.add(id));
      if (o.settings) dirty.settings = true;
      if (o.clearHistory) o.clearHistory.forEach(clearHistory);
      changed();
      return true;
    }

    /**
     * 已發行 TIM: a Delta P/N that no project uses any more after a change (item / project deleted, P/N changed) is
     * archived in db.released, so the list keeps it. Undo / redo do not archive: an undone P/N never happened.
     */
    function keepReleased(before) {
      released.archiveVanished(S.db, before, user()).forEach(id => touch('released', id));
    }

    /** Store an image record { data, w, h, name } and return its id. */
    function addImage(img) {
      const id = util.uid('img');
      S.db.images[id] = { data: img.data, w: img.w || 0, h: img.h || 0, name: img.name || '', bytes: img.bytes || (img.data ? img.data.length : 0) };
      dirty.images.add(id);
      return id;
    }

    function changed() {
      setStatus('dirty');
      emit();
      scheduleSave();
    }

    // ───────────── saving ─────────────
    function scheduleSave(delay) {
      if (!S.backend || S.readonly) return;
      clearTimeout(saveTimer);
      saveTimer = setTimeout(() => { saveNow(); }, delay == null ? S.saveDelay : delay);
    }

    function keepImageIds() {
      const keep = new Set();
      Object.keys(undo).concat(Object.keys(redo)).forEach(scope => {
        (undo[scope] || []).concat(redo[scope] || []).forEach(snap => merge.imageIdsInText(snap, keep));
      });
      return keep;
    }

    function takeDirty() { const t = dirty; dirty = freshDirty(); return t; }
    function restoreDirty(t) {
      K.forEach(kind => {
        t[kind].forEach(id => { if (!dirty[D[kind]].has(id)) dirty[kind].add(id); });
        t[D[kind]].forEach(id => { if (!dirty[kind].has(id)) dirty[D[kind]].add(id); });
      });
      t.images.forEach(id => dirty.images.add(id));
      if (t.settings) dirty.settings = true;
    }

    /** Read + validate the stored DB. Returns null for an empty file. Throws Error with .corrupt = true when unusable. */
    async function readDisk() {
      const text = await S.backend.read();
      if (!text || !String(text).trim()) return null;
      let obj;
      try { obj = JSON.parse(text); } catch (e) {
        const err = new Error('資料庫檔案 JSON 格式損毀，已切換為唯讀以保護資料'); err.corrupt = true; throw err;
      }
      const v = schema.validateDb(obj);
      if (!v.ok) { const err = new Error(v.error); err.corrupt = true; throw err; }
      return schema.normalizeDb(obj);
    }

    // Set when a remote change could not be adopted because the same record was edited
    // locally meanwhile; the next save must then take the merge path (never the fast path).
    let forceMerge = false;
    // Network storage (SharePoint): a write rejected because the file changed since we read it
    // (HTTP 412, error.conflict) is retried at once through the merge path, a few times in a row.
    let conflictStreak = 0;
    const CONFLICT_RETRIES = 4;
    // A write that failed in a way that may still have reached the server (timeout, dropped
    // connection; error.uncertain): { updated_at, base }. If the next head shows that stamp + rev,
    // the write did land — sync from its revs, so our own edits are not reported as conflicts.
    let unsure = null;
    const stampOf = head => { const m = String(head || '').match(/"updated_at"\s*:\s*"([^"]+)"/); return m ? m[1] : null; };
    function revsOf(db) {
      const b = emptyRevs(db.rev);
      K.forEach(kind => Object.values(db[kind] || {}).forEach(r => { b[kind][r.id] = r.rev || 0; }));
      return b;
    }
    /** Head just read: settle a pending uncertain write. */
    function settleUnsure(head) {
      if (!unsure) return;
      if (stampOf(head) === unsure.updated_at && merge.revFromHead(head) === unsure.base.rev) { base = unsure.base; forceMerge = true; }
      unsure = null;
    }

    /**
     * Adopt remote records after a merge / reload (keeps records edited meanwhile).
     * `written`: the ids of our own records this save wrote (merge path) — never someone else's change.
     * Returns the ids whose remote version was skipped: { projects:Set, materials:Set, contacts:Set }.
     */
    function adopt(merged, conflicts, written) {
      const db = S.db;
      const skipped = {};
      K.forEach(kind => {
        skipped[kind] = new Set();
        const theirs = new Set();      // changed, added or deleted by someone else
        const ours = (written && written[kind]) || new Set();
        db[kind] = db[kind] || {};
        merged[kind] = merged[kind] || {};
        const dirtyNow = dirty[kind];
        const deletedNow = dirty[D[kind]];
        Object.keys(merged[kind]).forEach(id => {
          if (db[kind][id] === merged[kind][id]) return;
          if (dirtyNow.has(id) || deletedNow.has(id)) {
            if (db[kind][id] && !ours.has(id) && (merged[kind][id].rev || 0) !== (base[kind][id] || 0)) skipped[kind].add(id);
            return;
          }
          if (!db[kind][id] || (merged[kind][id].rev || 0) !== (base[kind][id] || 0)) theirs.add(id);
          db[kind][id] = merged[kind][id];
          if (kind === 'projects') clearHistory('p:' + id);
        });
        Object.keys(db[kind]).forEach(id => {
          if (!merged[kind][id] && !dirtyNow.has(id)) { delete db[kind][id]; theirs.add(id); if (kind === 'projects') clearHistory('p:' + id); }
        });
        const scope = Object.keys(LIST_SCOPE).find(k => LIST_SCOPE[k] === kind);
        if (scope && theirs.size) rebaseHistory(scope, theirs);
      });
      const imgs = merged.images;
      dirty.images.forEach(id => { if (db.images[id]) imgs[id] = db.images[id]; });
      db.images = imgs;
      if (!dirty.settings) db.settings = merged.settings;
      if (conflicts && conflicts.length) S.conflicts = S.conflicts.concat(conflicts.map(c => Object.assign({ at: util.nowIso() }, c)));
      return skipped;
    }

    /** Remember the revs we are now in sync with (revsOf the database on disk). Skipped records keep their old base rev. */
    function recordBase(revs, skipped) {
      const old = base;
      base = revs;
      if (skipped) {
        K.forEach(kind => skipped[kind].forEach(id => {
          if (old[kind][id] === undefined) delete base[kind][id]; else base[kind][id] = old[kind][id];
          forceMerge = true;
        }));
      }
    }

    async function saveNow() {
      clearTimeout(saveTimer);
      if (!S.backend || S.readonly || !S.db) return;
      if (saving) { saveAgain = true; return saving; }
      if (!hasDirty()) { if (S.status.state === 'dirty') { setStatus('saved'); emit(); } return; }
      setStatus('saving'); emit();
      const t = takeDirty();
      let attempt = null;
      saving = (async () => {
        try {
          const head = String(await S.backend.head() || '');
          settleUnsure(head);
          const headRev = merge.revFromHead(head);
          const looksTim = /"schema"\s*:\s*"tim-db"/.test(head);
          let mergedDb, conflicts = [], fast = false, written = null;
          let disk = null;
          if (!head.trim()) {
            fast = true;   // empty file (new, or emptied by someone) → write our full copy
            if (base.rev > 0) conflicts.push({ kind: 'db', type: 'rewritten', name: '資料庫檔案為空，已用目前資料重新寫入' });
          } else if (looksTim && headRev === base.rev && !forceMerge) {
            fast = true;   // nobody else wrote since our last sync
          } else {
            disk = await readDisk();   // throws .corrupt for foreign / broken files
            if (!disk) fast = true;
          }
          if (fast) {
            K.forEach(kind => t[kind].forEach(id => { const r = S.db[kind] && S.db[kind][id]; if (r) r.rev = (base[kind][id] || 0) + 1; }));
            mergedDb = S.db;
            mergedDb.rev = Math.max(base.rev, headRev || 0) + 1;
          } else {
            const r = merge.mergeForSave(disk, S.db, base, t);
            mergedDb = r.merged; conflicts = conflicts.concat(r.conflicts);
            mergedDb.rev = (disk.rev || 0) + 1;
            written = {};
            K.forEach(kind => { written[kind] = new Set(Array.from(t[kind]).filter(id => S.db[kind][id] && mergedDb[kind][id] === S.db[kind][id])); });
          }
          mergedDb.updated_at = util.nowIso();
          merge.pruneImages(mergedDb, keepImageIds());
          // the revs as written: the live records can change while the write is on its way (undo puts older ones back)
          attempt = { updated_at: mergedDb.updated_at, base: revsOf(mergedDb) };
          await S.backend.write(merge.serializeDb(mergedDb));
          forceMerge = false;
          conflictStreak = 0;
          let skipped = null;
          if (mergedDb !== S.db) {
            skipped = adopt(mergedDb, conflicts, written);
            S.db.rev = mergedDb.rev; S.db.updated_at = mergedDb.updated_at;
          } else if (conflicts.length) {
            S.conflicts = S.conflicts.concat(conflicts.map(c => Object.assign({ at: util.nowIso() }, c)));
          }
          recordBase(attempt.base, skipped);
          setStatus(hasDirty() ? 'dirty' : 'saved');
          if (S.onSaved) {
            // what this save wrote (records, deletions, images, settings) — e.g. to copy it elsewhere
            const copies = conflicts.filter(c => c.type === 'conflict' && c.copyId);
            copies.forEach(c => { if (t[c.kind]) t[c.kind].add(c.copyId); });
            try { S.onSaved(t); } catch (x) { console.error(x); }
          }
        } catch (e) {
          if (e && e.corrupt) {
            S.readonly = true; S.readonlyReason = e.message;
            setStatus('readonly', e.message);
            console.warn('[store] database became unreadable — switched to read-only:', e.message);
          } else if (e && e.conflict && conflictStreak < CONFLICT_RETRIES) {
            // someone saved between our read and our write → re-read, merge, write again
            conflictStreak++;
            restoreDirty(t);
            forceMerge = true;
            saveAgain = true;
            setStatus('dirty');
          } else {
            restoreDirty(t);
            if (e && e.conflict) forceMerge = true;
            if (e && e.uncertain && attempt) unsure = attempt;
            conflictStreak = 0;
            setStatus('error', (e && e.message) || String(e));
            console.error('[store] save failed', e);
          }
        }
      })();
      try { await saving; } finally {
        saving = null;
        emit();
        if (!S.readonly && (saveAgain || hasDirty())) {
          saveAgain = false;
          scheduleSave(S.status.state === 'error' ? 5000 : 0);
        }
      }
    }

    /** Wait until pending changes are written (used before export / navigation away). */
    async function flush() {
      if (saving) await saving;
      if (hasDirty()) await saveNow();
      if (saving) await saving;
    }

    /**
     * Pull in other users' changes. When nothing is dirty locally, reload records whose rev
     * changed; otherwise run a save (which merges). Returns true when something changed.
     */
    async function syncCheck() {
      if (!S.backend || !S.db || saving) return false;
      let head;
      try { head = String(await S.backend.head() || ''); } catch (e) { return false; }
      if (saving) return false;
      settleUnsure(head);
      const headRev = merge.revFromHead(head);
      if (!head.trim() || (headRev === base.rev && !forceMerge)) return false;
      if (S.readonly) return false;
      if (hasDirty()) { await saveNow(); return true; }
      try {
        const disk = await readDisk();
        if (!disk || saving) return false;
        const skipped = adopt(disk, []);
        S.db.rev = disk.rev; S.db.updated_at = disk.updated_at;
        forceMerge = false;          // in sync with the disk now (recordBase re-arms it for skipped records)
        recordBase(revsOf(disk), skipped);
        setStatus(hasDirty() ? 'dirty' : 'saved');
        emit();
        return true;
      } catch (e) {
        if (e && e.corrupt) { S.readonly = true; S.readonlyReason = e.message; setStatus('readonly', e.message); emit(); }
        return false;
      }
    }

    function dismissConflicts() { S.conflicts = []; emit(); }

    function hasUnsaved() { return !!(hasDirty() || saving); }

    return Object.assign(S, {
      subscribe, emit, attach, detach, setUser, user,
      mutateProject, mutateMaterials, mutateContacts, mutateDb, addImage,
      undo: doUndo, redo: doRedo, canUndo, canRedo, clearHistory,
      saveNow, scheduleSave, flush, syncCheck, hasUnsaved, dismissConflicts,
      _debug: () => ({ base, dirty, undo, redo }),
    });
  }

  return { createStore };
});
