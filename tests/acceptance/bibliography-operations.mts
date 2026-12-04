// End-to-end acceptance test for the nine bibliography operations of
// writing_projects' PluginBackend: adoption, publication, verification,
// citation-key migration, binding, linking, editing, cleanup and restore.
// The scenario runs twice: without the literature plugin, where every library
// request is refused, and beside the built literature package, where the
// catalog is reached through `core.plugin-operations`. No native operation
// service is registered.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readdir, readFile, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import type {AppStore} from '../../../../ra-workbench/services/core/src/storage/app-store.mts';
import {at, callOp, createProfile, openProfile, uuid, type OpReply, type Runtime} from './writing-backend-harness.mts';

interface Entry {
  readonly id: string;
  readonly citationKey: string;
  readonly originalKey: string;
  readonly bibtexEntry: string;
  readonly libraryItemId: string | null;
  readonly libraryItem: {readonly some: {readonly id: string}} | null;
  readonly paths: readonly string[];
}

interface Migration {
  readonly files: {readonly relativePath: string; readonly sha256: string; readonly content: string}[];
  readonly checkpoints: {readonly revision: number; readonly checkpoint: {version: number; reviewBaseline: string}}[];
}

const sha = (content: string): string => createHash('sha256').update(content).digest('hex');

const ALPHA = '@article{alpha2020,\n  author = {Ada Lovelace},\n  title = {Alpha},\n  journal = {Journal},\n  year = {2020}\n}';
const BETA = '@book{beta-2001,\n  author = {Bob Builder},\n  title = {Beta},\n  publisher = {Press},\n  year = {2001}\n}';
// Its title, year and first author are those of the catalog item `itemA`.
const GAMMA = '@article{gamma2019,\n  author = {Lovelace, Ada},\n  title = {Alpha through the catalog},\n  journal = {Journal},\n  year = {2020}\n}';
const IMPORTED = `% Imported bibliography\n${ALPHA}\n\n${BETA}\n\n${GAMMA}\n`;
const MANAGED = '% Managed by Research Assistant. Edit entries in the bibliography manager.';

function document(cite: string): string {
  return `\\documentclass{article}\n\\usepackage[utf8]{inputenc}\n\\title{Bib Paper}\n\\begin{document}\n\\maketitle\n\nAlpha~\\cite{${cite}}.\n\n\\bibliographystyle{plain}\n\\bibliography{references}\n\\end{document}\n`;
}

const itemA = uuid('a');
const itemB = uuid('b');
const creatorA = uuid('c');

async function seedLiterature(store: AppStore): Promise<void> {
  const guard = await store.connection();
  try {
    const db = guard.raw;
    await db.run("insert into bibliographic_items(id,item_type,title,issued_year,created_at,updated_at) values(?1,'journalArticle','Alpha through the catalog',2020,?2,?2)", [itemA, at]);
    await db.run("insert into bibliographic_items(id,item_type,title,created_at,updated_at) values(?1,'book','Beta through the catalog',?2,?2)", [itemB, at]);
    await db.run("insert into creators(id,family_name,given_name,literal_name) values(?1,'Lovelace','Ada','')", [creatorA]);
    await db.run("insert into item_creators(item_id,creator_id,role,position) values(?1,?2,'author',0)", [itemA, creatorA]);
  } finally {
    await guard.close();
  }
}

/** The value of a successful operation; a failure fails the run. */
function passed(label: string, reply: OpReply, step: string): unknown {
  assert.equal(reply.ok, true, `${label} / ${step}: ${reply.ok ? '' : JSON.stringify(reply.error)}`);
  return reply.value;
}

/** The operation must fail with this code. */
function refused(label: string, reply: OpReply, code: string, step: string): void {
  assert.equal(reply.ok, false, `${label} / ${step}: expected failure ${code}`);
  assert.equal(reply.error.code, code, `${label} / ${step}: ${JSON.stringify(reply.error)}`);
}

async function scenario(label: string, withLiterature: boolean): Promise<void> {
  const profile = await createProfile(withLiterature ? {withLiterature: true} : {});
  let runtime: Runtime = await openProfile(profile);
  const {store, context, packageKey} = runtime;
  const bib = (operation: string, payload: Readonly<Record<string, unknown>> = {}, requestId?: string) =>
    callOp(context, packageKey, operation, payload, requestId);
  const ok = (reply: OpReply, step: string): unknown => passed(label, reply, step);
  const failed = (reply: OpReply, code: string, step: string): void => refused(label, reply, code, step);
  const rows = async <Value>(sql: string, params: readonly unknown[] = []): Promise<Value[]> =>
    await store.query(query => query.all(sql, params)) as Value[];
  try {
    if (withLiterature) await seedLiterature(store);

    // A manuscript with a template root, an imported bibliography file that
    // the file index knows, and a source that cites one of its keys.
    const manuscriptId = (ok(await callOp(context, packageKey, 'create_runtime_manuscript', {draft: {title: 'Bib Paper'}}, 'req-create-1'), 'create') as {id: string}).id;
    const source = path.join(profile.root, 'data', 'manuscripts', manuscriptId, 'source');
    const read = async (name: string): Promise<string> => await readFile(path.join(source, name), 'utf8');
    const logs = async (): Promise<readonly string[]> => (await readdir(source)).filter(name => name.startsWith('.ra-tmp-bibliography-undo-')).sort();
    const template = await read('main.tex');
    ok(await callOp(context, packageKey, 'save_runtime_manuscript_file', {
      request: {manuscriptId, relativePath: 'main.tex', content: document('alpha2020'), expectedSha256: sha(template)},
    }, 'req-save-1'), 'save source');
    await writeFile(path.join(source, 'refs.bib'), IMPORTED);
    await store.query(query => query.run(
      "insert into manuscript_files(manuscript_id,relative_path,file_kind,byte_size,sha256,modified_at) values(?1,'refs.bib','bib',?2,?3,?4)",
      [manuscriptId, Buffer.byteLength(IMPORTED, 'utf8'), sha(IMPORTED), at],
    ));
    const keys = async (): Promise<string[]> => (await rows<{citation_key: string}>(
      'select citation_key from manuscript_bibliography_entries where manuscript_id = ?1 order by citation_key', [manuscriptId],
    )).map(row => row.citation_key);

    // 1. Listing adopts the imported file and publishes it. It is a write
    //    operation, so it needs a request id.
    assert.equal((ok(await bib('get_runtime_manuscript_bibliography_status', {manuscriptId}), 'status before') as {status: string}).status, 'ready');
    failed(await bib('list_runtime_manuscript_bibliography_entries', {manuscriptId}), 'plugin_operation_request_id_required', 'list without request id');
    const listed = ok(await bib('list_runtime_manuscript_bibliography_entries', {manuscriptId, includeUnusedAutomatic: true}, 'req-list-1'), 'list') as Entry[];
    assert.deepEqual(listed.map(entry => [entry.citationKey, entry.originalKey, entry.paths, entry.libraryItemId, entry.libraryItem?.some.id ?? null]), [
      ['alpha2020', 'alpha2020', ['refs.bib'], null, null], ['beta-2001', 'beta-2001', ['refs.bib'], null, null],
      // An imported entry that matches exactly one catalog item is linked to it at adoption.
      ['gamma2019', 'gamma2019', ['refs.bib'], withLiterature ? itemA : null, withLiterature ? itemA : null],
    ]);
    const [alpha, beta, gamma] = listed as [Entry, Entry, Entry];
    assert.equal(await read('references.bib').then(() => false, () => true), true, 'the default file is registered by restore, not by list');
    const projected = await read('refs.bib');
    assert.equal(projected.startsWith(MANAGED), true, projected);
    assert.equal(projected.includes(ALPHA) && projected.includes(BETA) && projected.includes('% Imported bibliography'), true, projected);
    // A linked entry takes the library item's text.
    assert.equal(projected.includes(GAMMA), !withLiterature, projected);
    assert.equal(projected.includes('gamma2019,'), true, projected);
    // The previous content of a written file is logged beside it until the
    // next operation settles the log.
    const logged = JSON.parse(await read((await logs())[0]!)) as {path: string; previous: string; written: string};
    assert.deepEqual([logged.path, logged.previous, logged.written], ['refs.bib', IMPORTED, sha(projected)]);
    assert.deepEqual(await rows<{relative_path: string; original_content: string}>(
      'select relative_path,original_content from manuscript_bibliography_files where manuscript_id = ?1', [manuscriptId]),
    [{relative_path: 'refs.bib', original_content: IMPORTED}]);

    // 2. Restore registers the default file. The entries of the undeclared
    //    `refs.bib` are published into it as supplemental entries.
    const restored = ok(await bib('restore_runtime_manuscript_bibliography', {manuscriptId}, 'req-restore-1'), 'restore') as {relativePath: string; status: string; contentHash: string};
    assert.deepEqual([restored.status, restored.relativePath, restored.contentHash], ['ready', 'references.bib', sha(await read('references.bib'))]);
    const reference = await read('references.bib');
    assert.equal(reference.startsWith(MANAGED) && reference.includes(ALPHA) && reference.includes(BETA), true, reference);
    // The next write operation settled the first operation's log and left
    // its own, for the file it registered.
    assert.equal(await read('.ra-tmp-bibliography-undo-1.json').then(() => false, () => true), true);
    const own = JSON.parse(await read((await logs())[0]!)) as {path: string; previous: string | null; written: string | null};
    assert.deepEqual([own.path, own.previous, own.written], ['references.bib', null, sha(reference)]);

    // 3. The status is derived from the files. An edit outside the manager
    //    is a conflict until restore keeps a copy and regenerates.
    const status = ok(await bib('get_runtime_manuscript_bibliography_status', {manuscriptId}), 'status') as {status: string; contentHash: string};
    assert.deepEqual([status.status, status.contentHash], ['ready', sha(reference)]);
    const edited = `${reference}% hand edit\n`;
    await writeFile(path.join(source, 'references.bib'), edited);
    assert.equal((ok(await bib('get_runtime_manuscript_bibliography_status', {manuscriptId}), 'status after edit') as {status: string}).status, 'conflict');
    failed(await bib('sync_runtime_manuscript_bibliography', {manuscriptId, entries: []}, 'req-sync-1'), 'bibliography_conflict', 'sync over a hand edit');
    assert.equal(await read('references.bib'), edited, 'a refused operation leaves the file as the user wrote it');
    assert.equal((ok(await bib('restore_runtime_manuscript_bibliography', {manuscriptId}, 'req-restore-2'), 'restore after edit') as {status: string}).status, 'ready');
    assert.equal(await read('references.bib'), reference);
    const backups = (await readdir(source)).filter(name => name.startsWith('references.bib.backup-'));
    assert.equal(backups.length, 1);
    assert.equal(await read(backups[0]!), edited);
    assert.deepEqual(await rows<{file_kind: string}>('select file_kind from manuscript_files where manuscript_id = ?1 and relative_path = ?2', [manuscriptId, backups[0]!]), [{file_kind: 'other'}]);

    // 4. A migration moves the cited key in the source, in the entries and
    //    in the published files, and records the base key of each entry.
    const first = [
      {referenceId: alpha.id, baseKey: 'alpha', from: 'alpha2020', to: 'alovelace2020'},
      {referenceId: beta.id, baseKey: 'beta', from: 'beta-2001', to: 'gamma2001'},
    ];
    const migration = ok(await bib('rekey_runtime_manuscript_citations', {manuscriptId, assignments: first}, 'req-rekey-1'), 'rekey') as Migration;
    assert.deepEqual(migration, {assignments: first, files: [{relativePath: 'main.tex', sha256: sha(document('alovelace2020')), content: document('alovelace2020')}], checkpoints: []});
    assert.equal(await read('main.tex'), document('alovelace2020'));
    assert.deepEqual(await keys(), ['alovelace2020', 'gamma2001', 'gamma2019']);
    for (const name of ['refs.bib', 'references.bib']) {
      const text = await read(name);
      assert.equal(text.includes('alovelace2020,') && text.includes('gamma2001,'), true, `${name}: ${text}`);
      assert.equal(text.includes('alpha2020') || text.includes('beta-2001'), false, name);
    }
    assert.deepEqual(await rows<{base_key: string}>('select base_key from manuscript_citation_key_bases where manuscript_id = ?1 order by base_key', [manuscriptId]), [{base_key: 'alpha'}, {base_key: 'beta'}]);
    failed(await bib('rekey_runtime_manuscript_citations', {manuscriptId, assignments: [
      {referenceId: alpha.id, baseKey: 'alpha', from: 'alpha2020', to: 'again2020'},
    ]}, 'req-rekey-2'), 'checkpoint_conflict', 'rekey from a key the entry no longer has');
    failed(await bib('rekey_runtime_manuscript_citations', {manuscriptId, assignments: [
      {referenceId: uuid('e'), baseKey: 'x', from: 'alovelace2020', to: 'again2020'},
    ]}, 'req-rekey-3'), 'citation_source_not_found', 'rekey of an unknown entry');

    // 5. A document checkpoint follows the migration of a key its baseline cites.
    const current = await read('main.tex');
    const checkpoint = {
      schemaVersion: 1, manuscriptId, relativePath: 'main.tex', version: 1, savedVersion: 1, content: current,
      reviewBaseline: 'Compare \\cite{gamma2001}.', savedSha256: sha(current), operations: [], saveIntent: null, editorReceipt: null,
    };
    ok(await callOp(context, packageKey, 'save_runtime_writing_document_checkpoint', {write: {checkpoint, expectedRevision: null}}, 'req-checkpoint-1'), 'save checkpoint');
    const withCheckpoint = ok(await bib('rekey_runtime_manuscript_citations', {manuscriptId, assignments: [
      {referenceId: beta.id, baseKey: 'beta', from: 'gamma2001', to: 'delta2001'},
    ]}, 'req-rekey-4'), 'rekey with checkpoint') as Migration;
    assert.deepEqual([withCheckpoint.files, withCheckpoint.checkpoints.map(item => [item.revision, item.checkpoint.version, item.checkpoint.reviewBaseline, item.checkpoint.savedVersion])], [[], [[2, 2, 'Compare \\cite{delta2001}.', 2]]]);

    // 6. A second source cites the same key. A migration that rewrote the
    //    first source and then met a file changed outside the editor puts
    //    the first one back; its key changes roll back with its SQL.
    const secondText = `% Second chapter\n\\cite{delta2001}\n`;
    const secondPath = path.join(source, 'second.tex');
    await writeFile(secondPath, secondText);
    await store.query(query => query.run(
      "insert into manuscript_files(manuscript_id,relative_path,file_kind,byte_size,sha256,modified_at) values(?1,'second.tex','tex',?2,?3,?4)",
      [manuscriptId, Buffer.byteLength(secondText, 'utf8'), sha(secondText), at],
    ));
    await writeFile(secondPath, `${secondText}% edited elsewhere\n`);
    const before = await read('main.tex');
    assert.equal((await read('.ra-tmp-bibliography-undo-0.json').then(() => true, () => false)), true, 'the previous operation left its log');
    failed(await bib('rekey_runtime_manuscript_citations', {manuscriptId, assignments: [
      {referenceId: beta.id, baseKey: 'beta', from: 'delta2001', to: 'epsilon2001'},
    ]}, 'req-rekey-5'), 'file_conflict', 'a source changed outside the editor');
    assert.equal(await read('main.tex'), before, 'the rewritten source is put back');
    assert.deepEqual(await keys(), ['alovelace2020', 'delta2001', 'gamma2019']);
    assert.deepEqual((await rows<{checkpoint_json: string}>('select checkpoint_json from writing_document_checkpoints where manuscript_id = ?1', [manuscriptId])).map(row => (JSON.parse(row.checkpoint_json) as {reviewBaseline: string}).reviewBaseline), ['Compare \\cite{delta2001}.']);
    assert.deepEqual(await logs(), [], 'a failed operation clears its log');
    assert.equal((ok(await bib('get_runtime_manuscript_bibliography_status', {manuscriptId}), 'status after undo') as {status: string}).status, 'ready');
    await rm(secondPath);
    await store.query(query => query.run("delete from manuscript_files where manuscript_id = ?1 and relative_path = 'second.tex'", [manuscriptId]));

    // 7. A hand edit of a published file is a conflict for every later
    //    operation until restore has regenerated it.
    const settled = await read('references.bib');
    await writeFile(path.join(source, 'references.bib'), `${settled}% hand edit\n`);
    failed(await bib('remove_unused_runtime_imported_bibliography_entries', {manuscriptId}, 'req-remove-0'), 'bibliography_conflict', 'cleanup over a hand edit');
    failed(await bib('rekey_runtime_manuscript_citations', {manuscriptId, assignments: [
      {referenceId: beta.id, baseKey: 'beta', from: 'delta2001', to: 'epsilon2001'},
    ]}, 'req-rekey-6'), 'bibliography_conflict', 'rekey over a hand edit');
    assert.equal((ok(await bib('get_runtime_manuscript_bibliography_status', {manuscriptId}), 'status after edit') as {status: string}).status, 'conflict');
    assert.equal((ok(await bib('restore_runtime_manuscript_bibliography', {manuscriptId}, 'req-restore-3'), 'restore') as {status: string}).status, 'ready');
    assert.equal(await read('references.bib'), settled);
    assert.equal((await readdir(source)).filter(name => name.startsWith('references.bib.backup-')).length, 2);

    // 8. Edits. A draft needs a title and the editor's text must be current.
    const entries = ok(await bib('list_runtime_manuscript_bibliography_entries', {manuscriptId}, 'req-list-2'), 'list') as Entry[];
    const editedAlpha = entries.find(entry => entry.id === alpha.id)!;
    failed(await bib('update_runtime_manuscript_bibliography_entry', {
      manuscriptId, entryId: alpha.id, expectedBibtex: editedAlpha.bibtexEntry, draft: {title: '   '},
    }, 'req-update-1'), 'invalid_bibtex_entry', 'edit without a title');
    failed(await bib('update_runtime_manuscript_bibliography_entry', {
      manuscriptId, entryId: alpha.id, expectedBibtex: '@article{other,', draft: {title: 'Alpha Revised'},
    }, 'req-update-2'), 'file_conflict', 'edit over another text');
    assert.equal(ok(await bib('update_runtime_manuscript_bibliography_entry', {
      manuscriptId, entryId: alpha.id, expectedBibtex: editedAlpha.bibtexEntry, draft: {title: 'Alpha Revised'},
    }, 'req-update-3'), 'edit'), null);
    // The edited entry is rendered from its own text. The split runtime used
    // the whole parsed file as the template, which appended the other
    // entries' fields to the edited one.
    const revised = (ok(await bib('list_runtime_manuscript_bibliography_entries', {manuscriptId}, 'req-list-6'), 'list after edit') as Entry[]).find(entry => entry.id === alpha.id)!;
    assert.deepEqual([revised.bibtexEntry.startsWith('@article{alovelace2020,'), revised.bibtexEntry.includes('title = {Alpha {Revised}}'), revised.bibtexEntry.trimEnd().endsWith('}')], [true, true, true], revised.bibtexEntry);
    const editedFile = await read('references.bib');
    assert.equal(editedFile.includes('Alpha {Revised}'), true, editedFile);
    assert.equal(editedFile.includes('publisher={Press}'), false, editedFile);
    assert.equal((await read('refs.bib')).includes('Alpha {Revised}'), true);

    if (withLiterature) {
      // 8. Beside the literature plugin the catalog supplies candidates,
      //    sources and live items.
      const candidates = ok(await bib('search_runtime_manuscript_citations', {manuscriptId, query: 'through the catalog', scope: 'library'}), 'search') as {literatureItemId: string; warnings: readonly string[]}[];
      assert.deepEqual(candidates.map(candidate => candidate.literatureItemId).sort(), [itemA, itemB].sort());
      assert.deepEqual(candidates.map(candidate => [candidate.literatureItemId, candidate.warnings]), [[itemA, []], [itemB, ['缺少作者', '缺少年份']]]);
      const binding = ok(await bib('bind_runtime_manuscript_citation', {
        manuscriptId, entry: {literatureItemId: itemA, requestedKey: 'ada2020', bibtexEntry: '@article{ada2020,\n  title = {Alpha through the catalog}\n}'},
      }, 'req-bind-1'), 'bind') as {citationKey: string; literatureItemId: string; state: string};
      // The key follows the entry already linked to the same catalog item, and
      // takes the first free suffix while that entry holds it.
      assert.deepEqual([binding.citationKey, binding.literatureItemId, binding.state], ['gamma20192', itemA, 'active']);
      // A binding contributes an automatic entry. It is published only while
      // a source cites it, so it is listed only on request.
      const bound = ok(await bib('list_runtime_manuscript_bibliography_entries', {manuscriptId, includeUnusedAutomatic: true}, 'req-list-3'), 'list with binding') as Entry[];
      assert.equal(bound.find(entry => entry.id === `binding:${itemA}`)?.libraryItem?.some.id, itemA);
      const cited = ok(await bib('list_runtime_manuscript_bibliography_entries', {manuscriptId}, 'req-list-4'), 'list cited') as Entry[];
      assert.equal(cited.some(entry => entry.id === `binding:${itemA}`), false);
      assert.equal(await read('references.bib').then(text => text.includes('gamma20192,')), false);
      assert.equal(ok(await bib('link_runtime_manuscript_bibliography_entry', {manuscriptId, entryId: alpha.id, literatureItemId: itemB}, 'req-link-1'), 'link'), null);
      const linked = ok(await bib('list_runtime_manuscript_bibliography_entries', {manuscriptId}, 'req-list-5'), 'list after link') as Entry[];
      const relinked = linked.find(entry => entry.id === alpha.id);
      assert.equal(relinked?.libraryItemId, itemB);
      assert.match(relinked?.bibtexEntry ?? '', /Beta through the catalog/);
      failed(await bib('update_runtime_manuscript_bibliography_entry', {
        manuscriptId, entryId: alpha.id, expectedBibtex: editedAlpha.bibtexEntry, draft: {title: 'Again'},
      }, 'req-update-4'), 'managed_bibliography', 'a linked entry changes through the library');
      assert.equal((await read('references.bib')).includes('Beta through the catalog'), true);
      failed(await bib('update_runtime_manuscript_bibliography_entry', {
        manuscriptId, entryId: gamma.id, expectedBibtex: gamma.bibtexEntry, draft: {title: 'Again'},
      }, 'req-update-5'), 'managed_bibliography', 'an entry linked at adoption changes through the library');
    } else {
      // 8. Without the literature plugin every library request is refused
      //    with the original codes.
      failed(await bib('search_runtime_manuscript_citations', {manuscriptId, query: 'alpha', scope: 'library'}), 'literature_citations_unavailable', 'search without the plugin');
      failed(await bib('search_runtime_manuscript_citations', {manuscriptId, query: 'alpha', scope: 'shelf'}), 'invalid_input', 'unknown scope');
      failed(await bib('bind_runtime_manuscript_citation', {manuscriptId, entry: {literatureItemId: itemA, requestedKey: null, bibtexEntry: ALPHA}}, 'req-bind-1'), 'citation_source_not_found', 'bind without the plugin');
      failed(await bib('link_runtime_manuscript_bibliography_entry', {manuscriptId, entryId: `binding:${itemA}`, literatureItemId: itemB}, 'req-link-1'), 'citation_source_not_found', 'a binding-sized entry that is not bound');
      failed(await bib('link_runtime_manuscript_bibliography_entry', {manuscriptId, entryId: alpha.id, literatureItemId: itemB}, 'req-link-2'), 'literature_citations_unavailable', 'link without the plugin');
      // An entry that stayed unlinked is edited like any other.
      assert.equal(ok(await bib('update_runtime_manuscript_bibliography_entry', {
        manuscriptId, entryId: gamma.id, expectedBibtex: entries.find(entry => entry.id === gamma.id)!.bibtexEntry, draft: {title: 'Gamma Revised'},
      }, 'req-update-5'), 'edit an unlinked entry'), null);
      assert.equal((await read('references.bib')).includes('Gamma {Revised}'), true);
    }
    assert.equal((ok(await bib('sync_runtime_manuscript_bibliography', {manuscriptId, entries: [{literatureItemId: uuid('f'), requestedKey: null, bibtexEntry: ALPHA}]}, 'req-sync-2'), 'sync') as {status: string}).status, 'ready');
    failed(await bib('sync_runtime_manuscript_bibliography', {manuscriptId, entries: [{literatureItemId: 7}]}, 'req-sync-3'), 'invalid_input', 'malformed source');

    // 9. Cleanup removes the imported entry no source cites.
    assert.equal(ok(await bib('remove_unused_runtime_imported_bibliography_entries', {manuscriptId}, 'req-remove-1'), 'remove unused'), 2);
    assert.deepEqual(await keys(), ['alovelace2020']);
    const cleaned = await read('references.bib');
    assert.equal(cleaned.includes('alovelace2020,'), true, cleaned);
    assert.equal(cleaned.includes('delta2001') || cleaned.includes('gamma'), false, cleaned);
    failed(await bib('get_runtime_manuscript_bibliography_status', {manuscriptId: uuid('0')}), 'not_found', 'status of an unknown manuscript');

    // 10. A cold reopen finds the bibliography as the last operation left it.
    await runtime.close();
    runtime = await openProfile(profile);
    const reopened = passed(label, await callOp(runtime.context, runtime.packageKey, 'get_runtime_manuscript_bibliography_status', {manuscriptId}), 'status after reopen') as {status: string; contentHash: string};
    assert.deepEqual([reopened.status, reopened.contentHash], ['ready', sha(await read('references.bib'))]);
    const persisted = passed(label, await callOp(runtime.context, runtime.packageKey, 'list_runtime_manuscript_bibliography_entries', {manuscriptId}, 'req-reopen-1'), 'list after reopen') as Entry[];
    assert.deepEqual(persisted.map(entry => entry.citationKey), ['alovelace2020']);
  } finally {
    await runtime.close();
    await rm(profile.root, {recursive: true, force: true});
  }
}

/** A manuscript from before the managed bibliography: its own
 * `references.bib` is not in the file index. Restore keeps it as `local.bib`
 * and generates the default file. This is the one flow that removes a file. */
async function legacyScenario(): Promise<void> {
  const label = 'an unregistered references.bib';
  const profile = await createProfile();
  const runtime = await openProfile(profile);
  const bib = (operation: string, payload: Readonly<Record<string, unknown>> = {}, requestId?: string) =>
    callOp(runtime.context, runtime.packageKey, operation, payload, requestId);
  try {
    const manuscriptId = (passed(label, await bib('create_runtime_manuscript', {draft: {title: 'Legacy Paper'}}, 'req-legacy-1'), 'create') as {id: string}).id;
    const source = path.join(profile.root, 'data', 'manuscripts', manuscriptId, 'source');
    const read = async (name: string): Promise<string> => await readFile(path.join(source, name), 'utf8');
    const own = '% My references\n@book{user2001,\n  author = {Ursula User},\n  title = {Own Entry},\n  year = {2001}\n}\n';
    await writeFile(path.join(source, 'references.bib'), own);
    const restored = passed(label, await bib('restore_runtime_manuscript_bibliography', {manuscriptId}, 'req-legacy-2'), 'restore') as {relativePath: string; status: string; contentHash: string};
    const generated = await read('references.bib');
    assert.deepEqual([restored.relativePath, restored.status, restored.contentHash], ['references.bib', 'ready', sha(generated)]);
    // The user's file is kept beside the generated one, with its comment.
    assert.equal(await read('local.bib'), generated);
    assert.equal(generated.startsWith(MANAGED) && generated.includes('% My references') && generated.includes('@book{user2001,'), true, generated);
    assert.equal((await readdir(source)).includes('references.bib.backup-'), false);
    const logs = async (): Promise<number> => (await readdir(source)).filter(name => name.startsWith('.ra-tmp-bibliography-undo-')).length;
    // The logs of an operation stay until the next one has settled them.
    assert.equal(await logs(), 2);
    const [entry] = passed(label, await bib('list_runtime_manuscript_bibliography_entries', {manuscriptId}, 'req-legacy-3'), 'list') as Entry[];
    assert.deepEqual([entry?.citationKey, entry?.paths], ['user2001', ['local.bib']]);
    assert.deepEqual((await runtime.store.query(query => query.all(
      "select relative_path,file_kind from manuscript_files where manuscript_id = ?1 and file_kind = 'bib' order by relative_path", [manuscriptId],
    ))).map(row => [row.relative_path, row.file_kind]), [['local.bib', 'bib'], ['references.bib', 'bib']]);
    assert.equal(await logs(), 0, 'the listing settled them and wrote nothing');
    passed(label, await bib('sync_runtime_manuscript_bibliography', {manuscriptId, entries: []}, 'req-legacy-4'), 'sync');
    assert.equal(await read('local.bib'), await read('references.bib'));
  } finally {
    await runtime.close();
    await rm(profile.root, {recursive: true, force: true});
  }
}

await scenario('without the literature plugin', false);
await scenario('beside the literature plugin', true);
await legacyScenario();
console.log(JSON.stringify({status: 'passed', operationsVerified: 9, nativeServiceRegistered: false, crossPluginLiterature: true, coldReopenVerified: true}));
