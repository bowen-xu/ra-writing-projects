// End-to-end acceptance test for the four transfer operations of
// writing_projects' PluginBackend: the import preview, a project imported from
// a directory or a ZIP archive, a duplicated manuscript, and resource files
// imported into one. Every file comes from outside the profile through Core's
// `core.external-files` participant; the package's own code only decides.
// No native operation service is registered.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {crc32} from 'node:zlib';
import {callOp, createProfile, openProfile, uuid, type OpReply, type Runtime} from './writing-backend-harness.mts';

interface ManuscriptRow {readonly id: string; readonly title: string; readonly rootPath: string; readonly projectId: string}
interface FileRow {readonly relativePath: string; readonly kind: string; readonly sizeBytes: number; readonly sha256: string}
interface EntryRow {readonly citationKey: string; readonly originalKey: string}
interface ImportResult {readonly manuscript: ManuscriptRow; readonly fileCount: number; readonly rootCandidates: readonly string[]}
interface Preview {readonly fileCount: number; readonly byteSize: number; readonly rootCandidates: readonly string[]}
interface ResourceResult {readonly importedPaths: readonly string[]; readonly byteSize: number}
interface FileContent {readonly content: string; readonly sha256: string}

const sha = (content: string | Buffer): string => createHash('sha256').update(content).digest('hex');
const size = (content: string | Buffer): number => typeof content === 'string' ? Buffer.byteLength(content, 'utf8') : content.byteLength;

/** A ZIP archive stored without compression: local headers, then its directory. */
function zip(entries: Readonly<Record<string, string>>): Buffer {
  const local: Buffer[] = [], central: Buffer[] = [];
  let offset = 0;
  for (const [name, content] of Object.entries(entries)) {
    const bytes = Buffer.from(content, 'utf8'), nameBytes = Buffer.from(name, 'utf8');
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0); header.writeUInt16LE(20, 4); header.writeUInt16LE(0, 6); header.writeUInt16LE(0, 8);
    header.writeUInt32LE(crc32(bytes), 14); header.writeUInt32LE(bytes.byteLength, 18); header.writeUInt32LE(bytes.byteLength, 22);
    header.writeUInt16LE(nameBytes.byteLength, 26);
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50, 0); record.writeUInt16LE(20, 4); record.writeUInt16LE(20, 6); record.writeUInt16LE(0, 8);
    record.writeUInt16LE(0, 10); record.writeUInt32LE(crc32(bytes), 16); record.writeUInt32LE(bytes.byteLength, 20);
    record.writeUInt32LE(bytes.byteLength, 24); record.writeUInt16LE(nameBytes.byteLength, 28); record.writeUInt32LE(offset, 42);
    local.push(Buffer.concat([header, nameBytes, bytes])); central.push(Buffer.concat([record, nameBytes]));
    offset += header.byteLength + nameBytes.byteLength + bytes.byteLength;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(local.length, 8); end.writeUInt16LE(local.length, 10);
  end.writeUInt32LE(directory.byteLength, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}

async function write(directory: string, files: Readonly<Record<string, string | Buffer>>): Promise<void> {
  for (const [name, content] of Object.entries(files)) {
    await mkdir(path.join(directory, name, '..'), {recursive: true});
    await writeFile(path.join(directory, name), content);
  }
}

const PAPER_MAIN = '\\documentclass{article}\n\\begin{document}\nCites \\cite{Smith2019} and \\cite{2020survey, taken_key}.\n\\bibliography{refs}\n\\end{document}\n';
const PAPER_INTRO = '\\chapter{Intro}\n\\cite{Smith2019}\n';
const PAPER_BIB = '@article{Smith2019,\n  title = {A study},\n  year = {2019}\n}\n\n@misc{2020survey,\n  title = {Survey}\n}\n\n@article{taken_key,\n  title = {Taken}\n}\n';
const PDF = Buffer.from('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n');
const ZIP_MAIN = '\\documentclass{article}\n\\begin{document}\nZeta~\\cite{zeta2020}.\n\\bibliography{refs}\n\\end{document}\n';
const ZIP_BIB = '@article{zeta2020,\n  title = {Zeta},\n  year = {2020}\n}\n';
const EXTRA_BIB = '@article{Smith2019,\n  title = {Another}\n}\n\n@article{Extra_2021,\n  title = {Extra}\n}\n';
const GUARD_BIB = '@article{Extra_2021,\n  title = {G}\n}\n';
const GUARDED_MAIN = '\\documentclass{article}\n\\begin{document}\n\\cite{Extra_2021}, and also \\cite{a, b}.\n\\end{document}\n';
const APPENDIX = '\\section{Appendix}\\cite{Extra_2021}\n';

const profile = await createProfile();
try {
  let runtime: Runtime = await openProfile(profile);
  const user = await mkdtemp(path.join(profile.root, 'user-'));
  let requests = 0;
  const call = (operation: string, payload: Readonly<Record<string, unknown>>, requestId?: string): Promise<OpReply> =>
    callOp(runtime.context, runtime.packageKey, operation, payload, requestId);
  const preview = (sourcePath: string): Promise<OpReply> =>
    callOp(runtime.context, runtime.packageKey, 'preview_runtime_writing_project_import', {sourcePath}, undefined, 'writing.import-preview');
  const value = (reply: OpReply, step: string): unknown => {
    assert.equal(reply.ok, true, `${step}: ${reply.ok ? '' : JSON.stringify(reply.error)}`);
    return reply.value;
  };
  const refusal = (reply: OpReply, code: string, step: string, message?: string): void => {
    assert.equal(reply.ok, false, `${step}: expected ${code}`);
    assert.equal(reply.error.code, code, `${step}: ${JSON.stringify(reply.error)}`);
    if (message !== undefined) assert.equal(reply.error.message, message, step);
  };
  const messageOf = (reply: OpReply): string => reply.ok ? '' : String(reply.error.message);
  const sourceOf = (id: string): string => path.join(profile.root, 'data', 'manuscripts', id, 'source');
  const read = async (id: string, relativePath: string): Promise<string> => await readFile(path.join(sourceOf(id), relativePath), 'utf8');
  const filesOf = async (id: string): Promise<FileRow[]> => {
    const rows = value(await call('list_runtime_manuscript_files', {manuscriptId: id}), `files of ${id}`) as FileRow[];
    return [...rows].sort((a, b) => a.relativePath.localeCompare(b.relativePath));
  };
  const textOf = async (id: string, relativePath: string): Promise<string> => {
    const file = value(await call('read_runtime_manuscript_file', {manuscriptId: id, relativePath}), `read ${relativePath}`) as FileContent;
    return file.content;
  };
  const entriesOf = async (id: string): Promise<EntryRow[]> => {
    const rows = value(await call('list_runtime_manuscript_bibliography_entries', {manuscriptId: id, includeUnusedAutomatic: true}, `list-${++requests}`), `entries of ${id}`) as EntryRow[];
    return rows.map(({citationKey, originalKey}) => ({citationKey, originalKey})).sort((a, b) => a.citationKey.localeCompare(b.citationKey));
  };
  /** Every indexed file has the size and hash of what is on disk. */
  const consistent = async (id: string, step: string): Promise<FileRow[]> => {
    const rows = await filesOf(id);
    for (const row of rows) {
      const bytes = await readFile(path.join(sourceOf(id), row.relativePath));
      assert.equal(sha(bytes), row.sha256, `${step}: ${row.relativePath} hash`);
      assert.equal(bytes.byteLength, row.sizeBytes, `${step}: ${row.relativePath} size`);
    }
    return rows;
  };
  /** A directory exists for exactly the manuscripts that are listed. */
  const noOrphans = async (step: string): Promise<void> => {
    const listed = value(await call('list_runtime_manuscripts', {}), step) as ManuscriptRow[];
    assert.deepEqual((await readdir(path.join(profile.root, 'data', 'manuscripts'))).sort(), listed.map(manuscript => manuscript.id).sort(), step);
  };

  // A. The preview reports a directory without the hidden names a file
  //    dialog adds, a single file as itself, or the files of an archive.
  const paper = path.join(user, 'paper');
  await write(paper, {'paper.tex': PAPER_MAIN, 'chapters/intro.tex': PAPER_INTRO, 'refs.bib': PAPER_BIB, 'figure.pdf': PDF, '.latexmkrc': '$pdf_mode = 1;\n', '__MACOSX/._paper.tex': 'x'});
  const directory = value(await preview(paper), 'preview directory') as Preview;
  assert.deepEqual(directory, {fileCount: 4, byteSize: size(PAPER_MAIN) + size(PAPER_INTRO) + size(PAPER_BIB) + PDF.byteLength, rootCandidates: ['chapters/intro.tex', 'paper.tex', 'refs.bib']});
  await write(user, {'notes.bib': ZIP_BIB});
  const single = value(await preview(path.join(user, 'notes.bib')), 'preview file') as Preview;
  assert.deepEqual(single, {fileCount: 1, byteSize: size(ZIP_BIB), rootCandidates: ['notes.bib']});
  const zipped = path.join(user, 'zipped.zip');
  await writeFile(zipped, zip({'project/main.tex': ZIP_MAIN, 'project/refs.bib': ZIP_BIB, '__MACOSX/._junk': 'x', '.DS_Store': 'x'}));
  // As the original preview did, any file is reported as itself, archive or not.
  const archive = value(await preview(zipped), 'preview archive') as Preview;
  assert.deepEqual(archive, {fileCount: 1, byteSize: (await readFile(zipped)).byteLength, rootCandidates: ['zipped.zip']});
  refusal(await preview(path.join(user, 'missing')), 'storage_error', 'preview missing', '稿件路径无法读取');
  refusal(await preview('  '), 'invalid_input', 'preview empty', '稿件路径无效');
  refusal(await preview('relative/paper'), 'unsafe_path', 'preview relative', '稿件路径不在允许范围内');
  refusal(await callOp(runtime.context, runtime.packageKey, 'preview_runtime_writing_project_import', {sourcePath: paper}, undefined, 'writing.project-files'), 'plugin_operation_unavailable', 'preview under another capability');

  // B. A directory is imported whole — hidden names included, as the original
  //    did — and its bibliography keys are normalized in the `.bib` and `.tex` files together.
  const imported = value(await call('import_runtime_manuscript_project', {title: '  Imported Paper  ', sourcePath: paper, rootPath: ''}, 'import-paper'), 'import directory') as ImportResult;
  const paperId = imported.manuscript.id;
  assert.deepEqual([imported.manuscript.title, imported.manuscript.rootPath, imported.manuscript.projectId, imported.fileCount, imported.rootCandidates],
    ['Imported Paper', 'paper.tex', '__standalone_writing__', 6, ['paper.tex']]);
  const rows = await consistent(paperId, 'imported files');
  assert.deepEqual(rows.map(row => [row.relativePath, row.kind]), [
    ['__MACOSX/._paper.tex', 'tex'], ['.latexmkrc', 'other'], ['chapters/intro.tex', 'tex'], ['figure.pdf', 'image'], ['paper.tex', 'tex'], ['refs.bib', 'bib'],
  ]);
  const digest = sha('2020survey').slice(0, 12);
  const main = await textOf(paperId, 'paper.tex');
  assert.equal(main.includes('\\cite{smith2019}') && main.includes(`\\cite{reference${digest},taken_key}`), true, main);
  assert.equal((await textOf(paperId, 'chapters/intro.tex')).includes('\\cite{smith2019}'), true);
  const bibliography = await textOf(paperId, 'refs.bib');
  for (const key of ['@article{smith2019,', `@misc{reference${digest},`, '@article{taken_key,']) assert.equal(bibliography.includes(key), true, `${key} in ${bibliography}`);
  assert.deepEqual(await entriesOf(paperId), [
    {citationKey: `reference${digest}`, originalKey: '2020survey'}, {citationKey: 'smith2019', originalKey: 'Smith2019'}, {citationKey: 'taken_key', originalKey: 'taken_key'},
  ]);
  await consistent(paperId, 'after listing entries');
  // The same request again is the same import, not a second manuscript.
  const replay = value(await call('import_runtime_manuscript_project', {title: '  Imported Paper  ', sourcePath: paper, rootPath: ''}, 'import-paper'), 'replay') as ImportResult;
  assert.equal(replay.manuscript.id, paperId);
  await noOrphans('after the replay');

  // C. An archive is imported with its wrapper folder dropped and its noise
  //    skipped. A refused import leaves neither a manuscript nor a directory.
  const fromZip = value(await call('import_runtime_manuscript_project', {title: 'Zipped', sourcePath: zipped, rootPath: 'main.tex'}, 'import-zip'), 'import archive') as ImportResult;
  const zipId = fromZip.manuscript.id;
  assert.deepEqual([fromZip.manuscript.rootPath, fromZip.fileCount, fromZip.rootCandidates], ['main.tex', 2, ['main.tex']]);
  assert.deepEqual((await consistent(zipId, 'archive files')).map(row => row.relativePath), ['main.tex', 'refs.bib']);
  assert.equal(await textOf(zipId, 'main.tex'), ZIP_MAIN);
  const refusedImports: readonly [string, Readonly<Record<string, unknown>>, string, string][] = [
    ['empty title', {title: '   ', sourcePath: paper, rootPath: ''}, 'invalid_input', '稿件信息无效'],
    ['relative path', {title: 'X', sourcePath: 'relative/paper', rootPath: ''}, 'invalid_input', '稿件路径必须是绝对路径'],
    ['missing path', {title: 'X', sourcePath: path.join(user, 'missing'), rootPath: ''}, 'storage_error', '稿件路径读取失败：找不到源路径。'],
    ['root not a candidate', {title: 'X', sourcePath: zipped, rootPath: 'other.tex'}, 'invalid_input', '稿件根文件不存在'],
    ['root not a path', {title: 'X', sourcePath: zipped, rootPath: '../main.tex'}, 'invalid_input', '稿件根文件路径无效'],
  ];
  for (const [label, payload, code, message] of refusedImports) {
    refusal(await call('import_runtime_manuscript_project', payload, `refused-${label}`), code, label, message);
    await noOrphans(`after ${label}`);
  }
  const bibOnly = path.join(user, 'bib-only.zip');
  await writeFile(bibOnly, zip({'refs.bib': ZIP_BIB}));
  refusal(await call('import_runtime_manuscript_project', {title: 'X', sourcePath: bibOnly, rootPath: ''}, 'refused-bib-only'), 'invalid_input', 'archive without a TeX root', '稿件根文件候选为空');
  const corrupt = Buffer.from(await readFile(zipped));
  const at = corrupt.indexOf(Buffer.from(ZIP_MAIN));
  corrupt[at] = corrupt[at]! ^ 0xff;
  const corruptPath = path.join(user, 'corrupt.zip');
  await writeFile(corruptPath, corrupt);
  const corruptReply = await call('import_runtime_manuscript_project', {title: 'X', sourcePath: corruptPath, rootPath: ''}, 'refused-corrupt');
  refusal(corruptReply, 'invalid_input', 'corrupt archive');
  assert.equal(messageOf(corruptReply).startsWith('ZIP 归档检查失败：'), true, messageOf(corruptReply));
  await symlink(paper, path.join(user, 'linked-paper'));
  refusal(await call('import_runtime_manuscript_project', {title: 'X', sourcePath: path.join(user, 'linked-paper'), rootPath: ''}, 'refused-symlink'), 'unsafe_path', 'symbolic-linked directory');
  await noOrphans('after the refused imports');

  // D. A duplicate is the same project imported again under a marked title.
  //    Its managed bibliography is adopted again with its header and is
  //    published as it was.
  const duplicate = value(await call('duplicate_runtime_manuscript', {manuscriptId: paperId}, 'duplicate-paper'), 'duplicate') as ManuscriptRow;
  assert.deepEqual([duplicate.title, duplicate.rootPath], ['Imported Paper（副本）', 'paper.tex']);
  const identity = (rows: readonly FileRow[]): string[] => rows.map(row => JSON.stringify([row.relativePath, row.kind, row.sizeBytes, row.sha256]));
  // A duplicate is an import of the files as they are now, so its entries
  // are named by the keys they already carry.
  assert.deepEqual(identity(await consistent(duplicate.id, 'duplicate files')), identity(await filesOf(paperId)));
  assert.deepEqual((await entriesOf(duplicate.id)).map(entry => entry.citationKey), (await entriesOf(paperId)).map(entry => entry.citationKey));
  const duplicateManaged = await read(duplicate.id, 'refs.bib');
  assert.equal(duplicateManaged.split('% Managed by Research Assistant').length, 2, duplicateManaged);
  refusal(await call('duplicate_runtime_manuscript', {manuscriptId: uuid('0')}, 'duplicate-missing'), 'not_found', 'duplicate of an unknown manuscript');
  await noOrphans('after the duplicate');

  // E. Resource files are imported under their own names. A `.bib` file gets
  //    keys the manuscript does not use yet; a taken key is renamed by force.
  const figures = path.join(user, 'figures');
  const fig = path.join(figures, 'fig.png'), extra = path.join(figures, 'extra.bib');
  await write(figures, {'fig.png': PDF, 'extra.bib': EXTRA_BIB});
  const resources = value(await call('import_runtime_manuscript_resources', {manuscriptId: duplicate.id, destinationDirectory: ' figures ', sourcePaths: [fig, extra]}, 'import-resources'), 'resources') as ResourceResult;
  assert.deepEqual(resources.importedPaths, ['figures/fig.png', 'figures/extra.bib']);
  const importedRows = await consistent(duplicate.id, 'resource files');
  // The reported size is that of the files as imported — keys normalized, and
  // the `.bib` file laid out as support text, then its entries — before the
  // manager maintains that file in place.
  const normalizedExtra = `\n\n\n\n${EXTRA_BIB.replace('{Smith2019,', '{smith20192,').replace('{Extra_2021,', '{extra_2021,')}`;
  assert.equal(resources.byteSize, PDF.byteLength + size(normalizedExtra));
  assert.equal(importedRows.find(row => row.relativePath === 'figures/fig.png')?.sha256, sha(PDF));
  const importedBib = await textOf(duplicate.id, 'figures/extra.bib');
  assert.equal(importedBib.includes('@article{smith20192,') && importedBib.includes('@article{extra_2021,'), true, importedBib);
  // The duplicate's own entries keep the keys its files carried; the imported
  // file's entries keep the keys they arrived with.
  assert.deepEqual(await entriesOf(duplicate.id), [
    {citationKey: 'extra_2021', originalKey: 'Extra_2021'}, {citationKey: `reference${digest}`, originalKey: `reference${digest}`}, {citationKey: 'smith2019', originalKey: 'smith2019'},
    {citationKey: 'smith20192', originalKey: 'Smith2019'}, {citationKey: 'taken_key', originalKey: 'taken_key'},
  ]);
  // Listing the entries is itself a write operation; what follows compares
  // with the state it left.
  const withResources = await consistent(duplicate.id, 'after listing entries');
  await write(user, {'elsewhere/fig.png': PDF});
  const refusedResources: readonly [string, Readonly<Record<string, unknown>>, string][] = [
    ['taken name', {destinationDirectory: 'figures', sourcePaths: [fig]}, 'file_conflict'],
    ['same name twice', {destinationDirectory: 'more', sourcePaths: [fig, path.join(user, 'elsewhere', 'fig.png')]}, 'file_conflict'],
    ['too many files', {destinationDirectory: 'more', sourcePaths: Array.from({length: 257}, () => fig)}, 'file_too_large'],
    ['no file', {destinationDirectory: 'more', sourcePaths: []}, 'file_too_large'],
    ['destination above the manuscript', {destinationDirectory: '../figures', sourcePaths: [fig]}, 'invalid_input'],
    ['no destination', {destinationDirectory: '', sourcePaths: [fig]}, 'invalid_input'],
    ['relative source', {destinationDirectory: 'more', sourcePaths: ['figures/fig.png']}, 'invalid_input'],
    ['missing source', {destinationDirectory: 'more', sourcePaths: [path.join(user, 'missing.png')]}, 'storage_error'],
    ['unknown manuscript', {manuscriptId: uuid('0'), destinationDirectory: 'more', sourcePaths: [fig]}, 'not_found'],
  ];
  for (const [label, payload, code] of refusedResources) {
    refusal(await call('import_runtime_manuscript_resources', {manuscriptId: duplicate.id, ...payload}, `refused-resources-${label}`), code, label);
    assert.deepEqual(await consistent(duplicate.id, `after ${label}`), withResources, `after ${label}`);
  }
  await symlink(fig, path.join(figures, 'linked.png'));
  refusal(await call('import_runtime_manuscript_resources', {manuscriptId: duplicate.id, destinationDirectory: 'more', sourcePaths: [path.join(figures, 'linked.png')]}, 'refused-resources-symlink'), 'unsafe_path', 'symbolic-linked source');
  assert.deepEqual(await filesOf(duplicate.id), withResources, 'after the refused imports');

  // F. An existing document keeps the keys it cites: a resource import that
  //    would rename one is refused and leaves nothing behind. A rename the
  //    document does not name is fine, whatever the spacing of its key lists.
  const guarded = value(await call('create_runtime_manuscript', {draft: {title: 'Guarded'}}, 'create-guarded'), 'create guarded') as ManuscriptRow;
  const template = value(await call('read_runtime_manuscript_file', {manuscriptId: guarded.id, relativePath: 'main.tex'}), 'template') as FileContent;
  value(await call('save_runtime_manuscript_file', {request: {manuscriptId: guarded.id, relativePath: 'main.tex', content: GUARDED_MAIN, expectedSha256: template.sha256}}, 'save-guarded'), 'save guarded');
  const guardedFiles = await consistent(guarded.id, 'guarded files');
  await write(figures, {'guard.bib': GUARD_BIB, 'other.bib': '@article{Other_2022,\n  title = {O}\n}\n', 'appendix.tex': APPENDIX});
  const refusedKey = await call('import_runtime_manuscript_resources', {manuscriptId: guarded.id, destinationDirectory: 'uploads', sourcePaths: [path.join(figures, 'guard.bib')]}, 'refused-guard');
  refusal(refusedKey, 'bibliography_import', 'a key the document cites');
  assert.equal(messageOf(refusedKey).includes('现有正文使用了需要规范化的引用键'), true, messageOf(refusedKey));
  assert.deepEqual(await consistent(guarded.id, 'after the refused key'), guardedFiles, 'the refused import left nothing');
  const other = value(await call('import_runtime_manuscript_resources', {manuscriptId: guarded.id, destinationDirectory: 'uploads', sourcePaths: [path.join(figures, 'other.bib')]}, 'import-other'), 'other key') as ResourceResult;
  assert.deepEqual(other.importedPaths, ['uploads/other.bib']);
  assert.deepEqual((await entriesOf(guarded.id)).map(entry => entry.citationKey), ['other_2022']);
  assert.equal(await textOf(guarded.id, 'main.tex'), GUARDED_MAIN);

  // G. A TeX file imported with the bibliography it cites is rewritten with it.
  const rewritten = value(await call('create_runtime_manuscript', {draft: {title: 'Rewritten'}}, 'create-rewritten'), 'create rewritten') as ManuscriptRow;
  const staged = value(await call('import_runtime_manuscript_resources', {
    manuscriptId: rewritten.id, destinationDirectory: 'chapters', sourcePaths: [path.join(figures, 'appendix.tex'), path.join(figures, 'guard.bib')],
  }, 'import-rewritten'), 'rewritten resources') as ResourceResult;
  assert.deepEqual(staged.importedPaths, ['chapters/appendix.tex', 'chapters/guard.bib']);
  assert.equal(await textOf(rewritten.id, 'chapters/appendix.tex'), '\\section{Appendix}\\cite{extra_2021}\n');
  await consistent(rewritten.id, 'rewritten files');
  assert.deepEqual((await entriesOf(rewritten.id)).map(entry => [entry.citationKey, entry.originalKey]), [['extra_2021', 'Extra_2021']]);

  // H. A cold reopen finds every import, duplicate and resource as it was.
  const manuscripts = [paperId, zipId, duplicate.id, guarded.id, rewritten.id];
  const beforeReopen = await Promise.all(manuscripts.map(id => consistent(id, `before reopen ${id}`)));
  await runtime.close();
  runtime = await openProfile(profile);
  assert.deepEqual(await Promise.all(manuscripts.map(id => consistent(id, `reopened ${id}`))), beforeReopen);
  assert.equal(await textOf(zipId, 'main.tex'), ZIP_MAIN);
  assert.equal(await textOf(rewritten.id, 'chapters/appendix.tex'), '\\section{Appendix}\\cite{extra_2021}\n');
  assert.equal((await entriesOf(duplicate.id)).length, 5);
  await noOrphans('after the reopen');
  await runtime.close();

  console.log(JSON.stringify({
    status: 'passed', operationsVerified: 4, nativeServiceRegistered: false,
    importedFromDirectory: true, importedFromArchive: true, duplicated: true, resourcesImported: true, coldReopenVerified: true,
  }));
} finally {
  await rm(profile.root, {recursive: true, force: true});
}
