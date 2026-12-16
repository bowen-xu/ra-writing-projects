import {randomUUID} from 'node:crypto';
import type {startElectronDevelopment} from '../../../../ra-workbench/scripts/electron-development.mts';

export type ElectronDevOwner = Awaited<ReturnType<typeof startElectronDevelopment>>;

interface RuntimePluginOperationDecl {
  readonly name: string;
  readonly capability: string;
  readonly access?: string;
}

interface RuntimePluginPackageInfo {
  readonly packageKey: string;
  readonly manifest?: {
    readonly id?: string;
    readonly native?: {readonly role?: string};
    readonly provides?: readonly {readonly id?: string; readonly version?: number}[];
    readonly data?: {readonly operations?: readonly RuntimePluginOperationDecl[]};
  };
}

interface InvokeReply {
  readonly ok: boolean;
  readonly result?: unknown;
  readonly error?: unknown;
  readonly rawError?: unknown;
}

export async function invokeCoreCommand<T = unknown>(
  owner: ElectronDevOwner,
  command: string,
  args: Record<string, unknown> = {},
  errorPrefix = 'ELECTRON_ACCEPTANCE_COMMAND_FAILED',
): Promise<T> {
  const reply = await owner.verify('invoke-command', undefined, {command, args}) as InvokeReply;
  if (!reply.ok) {
    throw new Error(`${errorPrefix}:${command}:${JSON.stringify(reply.rawError ?? reply.error)}`);
  }
  return reply.result as T;
}

export async function listRuntimePackages(owner: ElectronDevOwner): Promise<readonly RuntimePluginPackageInfo[]> {
  const listing = await invokeCoreCommand<{packages?: readonly RuntimePluginPackageInfo[]}>(
    owner,
    'list_runtime_plugin_packages',
    {},
    'ELECTRON_ACCEPTANCE_PLUGIN_LIST_FAILED',
  );
  return listing.packages ?? [];
}

export async function findRuntimePackage(
  owner: ElectronDevOwner,
  operation: string,
  fallbackRole?: string,
  packageKey?: string,
): Promise<RuntimePluginPackageInfo | undefined> {
  const packages = await listRuntimePackages(owner);
  if (packageKey !== undefined) {
    const exact = packages.find(item => item.packageKey === packageKey);
    if (exact) return exact;
  }
  return packages.find(item => item.manifest?.data?.operations?.some(op => op.name === operation))
    ?? (fallbackRole !== undefined ? packages.find(item => item.manifest?.native?.role === fallbackRole) : undefined);
}

export async function callRuntimePluginOp<T = unknown>(
  owner: ElectronDevOwner,
  pkg: RuntimePluginPackageInfo | undefined,
  operation: string,
  payload: Record<string, unknown> = {},
  errorPrefix = 'ELECTRON_ACCEPTANCE_PLUGIN_FAILED',
): Promise<T> {
  const decl = pkg?.manifest?.data?.operations?.find(op => op.name === operation);
  if (!pkg || typeof pkg.packageKey !== 'string' || !decl) {
    throw new Error(`${errorPrefix}:${operation}:UNDECLARED`);
  }
  const reply = await owner.verify('plugin-operation', undefined, {
    packageKey: pkg.packageKey,
    capability: decl.capability,
    operation,
    payload,
    ...(decl.access === 'write' ? {requestId: randomUUID()} : {}),
  }) as InvokeReply;
  if (!reply.ok) {
    throw new Error(`${errorPrefix}:${operation}:${JSON.stringify(reply.error)}`);
  }
  return reply.result as T;
}

export async function verifyLiteratureCatalogCheck(owner: ElectronDevOwner): Promise<{
  packageKey: string;
  itemId: string;
  listed: boolean;
  fetched: boolean;
  trashed: boolean;
  restored: boolean;
}> {
  const listOp = 'list_runtime_literature';
  const pkg = await findRuntimePackage(owner, listOp, 'source');
  if (!pkg || typeof pkg.packageKey !== 'string') throw new Error('DESKTOP_DEV_LITERATURE_PACKAGE_MISSING');
  const invoke = async <T = unknown>(command: string, payload: Record<string, unknown>): Promise<T> => {
    for (let attempt = 0; ; attempt++) {
      try {
        return await callRuntimePluginOp<T>(owner, pkg, command, payload, 'DESKTOP_DEV_LITERATURE_COMMAND_FAILED');
      } catch (cause) {
        if (attempt >= 120 || !String(cause).includes('plugin_host_busy')) throw cause;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
    }
  };
  const draft = {
    id: null,
    itemType: 'journalArticle',
    title: 'Synthetic Electron Literature',
    abstractText: 'Synthetic catalog fixture',
    issuedYear: 2026,
    containerTitle: 'Synthetic Journal',
    conferenceName: '',
    proceedingsTitle: '',
    place: '',
    volume: '',
    issue: '',
    pages: '1-2',
    doi: '10.1000/synthetic-electron',
    url: 'https://example.invalid/synthetic',
    language: 'en',
    bibtexKey: 'syntheticElectron',
    rawBibtex: null,
    creators: [{familyName: 'Doe', givenName: 'Ada', literalName: '', role: 'author'}],
    tags: ['electron'],
    sourceKind: 'electron-test',
  };
  let ready = false;
  for (let attempt = 0; attempt < 120 && !ready; attempt++) {
    try {
      await invoke(listOp, {query: ''});
      ready = true;
    } catch (cause) {
      if (!String(cause).includes('plugin_host_busy')) throw cause;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  }
  if (!ready) throw new Error('DESKTOP_DEV_LITERATURE_STARTUP_READ_TIMEOUT');
  const saved = await invoke<{id: string}>('save_runtime_literature_item', {draft});
  const listed = await invoke<{id: string}[]>(listOp, {query: 'Synthetic Electron Literature'});
  if (typeof saved.id !== 'string' || !listed.some(item => item.id === saved.id)) {
    throw new Error('DESKTOP_DEV_LITERATURE_SAVE_LIST_MISSING');
  }
  const fetched = await invoke<{id: string; title: string}>('get_runtime_literature_item', {id: saved.id});
  if (fetched.id !== saved.id || fetched.title !== draft.title) {
    throw new Error('DESKTOP_DEV_LITERATURE_GET_MISMATCH');
  }
  await invoke('apply_runtime_literature_lifecycle', {request: {kind: 'trash', itemId: saved.id}});
  const trashed = await invoke<{id: string}[]>('list_runtime_trashed_literature', {query: 'Synthetic Electron Literature'});
  if (!trashed.some(item => item.id === saved.id)) throw new Error('DESKTOP_DEV_LITERATURE_TRASH_MISSING');
  await invoke('apply_runtime_literature_lifecycle', {request: {kind: 'restoreTrash', itemId: saved.id}});
  return {packageKey: pkg.packageKey, itemId: saved.id, listed: true, fetched: true, trashed: true, restored: true};
}

export async function verifyLiteratureCatalogRead(
  owner: ElectronDevOwner,
  input: {packageKey: string; itemId: string; expectedTitle?: string},
): Promise<{packageKey: string; itemId: string; title: string}> {
  const getOp = 'get_runtime_literature_item';
  const pkg = await findRuntimePackage(owner, getOp, 'source', input.packageKey);
  const item = await callRuntimePluginOp<{id: string; title: string}>(
    owner,
    pkg,
    getOp,
    {id: input.itemId},
    'DESKTOP_DEV_LITERATURE_READ_FAILED',
  );
  const expectedTitle = input.expectedTitle ?? 'Synthetic Electron Literature';
  if (item.id !== input.itemId || item.title !== expectedTitle) {
    throw new Error('DESKTOP_DEV_LITERATURE_READ_MISMATCH');
  }
  return {packageKey: input.packageKey, itemId: item.id, title: item.title};
}

export async function verifyWritingCompile(owner: ElectronDevOwner): Promise<{
  packageKey: string;
  manuscriptId: string;
  runId: string;
  status: string;
  pdfBytes: number;
  forwardPage: number;
  inversePath: string;
  inverseLine: number;
}> {
  const mainSource = String.raw`\documentclass{article}
\begin{document}
\input{sections/introduction}
\end{document}
`;
  const introSource = '\\section{Forward and inverse SyncTeX target.}\nSynthetic migration fixture.\n';
  const createOp = 'create_runtime_manuscript';
  const pkg = await findRuntimePackage(owner, createOp, 'project');
  if (!pkg || typeof pkg.packageKey !== 'string') throw new Error('DESKTOP_DEV_WRITING_PACKAGE_MISSING');
  const invoke = <T = unknown>(command: string, args: Record<string, unknown>) =>
    callRuntimePluginOp<T>(owner, pkg, command, args, 'DESKTOP_DEV_WRITING_COMMAND_FAILED');
  const manuscript = await invoke<{id: string}>(createOp, {draft: {projectId: null, title: 'Synthetic Electron TeX', rootPath: 'main.tex'}});
  const manuscriptId = manuscript.id;
  try {
    await invoke('save_runtime_manuscript_file', {request: {manuscriptId, relativePath: 'main.tex', content: mainSource, expectedSha256: null}});
    await invoke('create_runtime_manuscript_file', {manuscriptId, relativePath: 'sections/introduction.tex', content: introSource});
    const toolchain = await invoke<{available: boolean; supportedEngines?: string[]}>('detect_runtime_latex_toolchain', {});
    if (!toolchain.available || !toolchain.supportedEngines?.includes('xelatex')) throw new Error('DESKTOP_DEV_WRITING_TEX_UNAVAILABLE');
    const run = await invoke<{id: string}>('start_runtime_manuscript_compile', {manuscriptId, engine: 'xelatex', options: {draft: false, stopOnFirstError: false, fromScratch: true}});
    const deadline = performance.now() + 120_000;
    let current: {status: string};
    do {
      await new Promise(resolve => setTimeout(resolve, 100));
      current = await invoke<{status: string}>('get_runtime_manuscript_compile_run', {runId: run.id});
    } while ((current.status === 'queued' || current.status === 'running') && performance.now() < deadline);
    if (current.status !== 'succeeded') throw new Error(`DESKTOP_DEV_WRITING_COMPILE_FAILED:${current.status}`);
    const rawPdf = await invoke<ArrayBuffer | Uint8Array | number[]>('read_runtime_manuscript_compile_pdf', {runId: run.id});
    const pdf = rawPdf instanceof Uint8Array ? rawPdf : rawPdf instanceof ArrayBuffer ? new Uint8Array(rawPdf) : Uint8Array.from(rawPdf);
    if (pdf.length < 5 || String.fromCharCode(...pdf.slice(0, 5)) !== '%PDF-') throw new Error('DESKTOP_DEV_WRITING_PDF_INVALID');
    const forward = await invoke<{page: number; x: number; y: number}[]>('forward_runtime_manuscript_synctex', {runId: run.id, relativePath: 'sections/introduction.tex', line: 1, column: 1});
    if (!Array.isArray(forward) || forward.length === 0) throw new Error('DESKTOP_DEV_WRITING_SYNCTEX_FORWARD_EMPTY');
    const location = forward[0]!;
    const inverse = await invoke<{relativePath: string; line: number}[]>('inverse_runtime_manuscript_synctex', {runId: run.id, page: location.page, x: location.x, y: location.y});
    if (!Array.isArray(inverse) || !inverse.some(item => item.relativePath === 'sections/introduction.tex' && item.line === 1)) {
      throw new Error('DESKTOP_DEV_WRITING_SYNCTEX_INVERSE_MISMATCH');
    }
    return {packageKey: pkg.packageKey, manuscriptId, runId: run.id, status: current.status, pdfBytes: pdf.length, forwardPage: location.page, inversePath: 'sections/introduction.tex', inverseLine: 1};
  } finally {
    await invoke('delete_runtime_manuscript', {manuscriptId}).catch(() => undefined);
  }
}

export async function verifyWritingCompileFailure(owner: ElectronDevOwner): Promise<{
  status: string;
  diagnosticCount: number;
  artifactKinds: string[];
}> {
  const invalidSource = String.raw`\documentclass{article}
\begin{document}
\undefinedMigrationCommand
\end{document}
`;
  const createOp = 'create_runtime_manuscript';
  const pkg = await findRuntimePackage(owner, createOp, 'project');
  if (!pkg || typeof pkg.packageKey !== 'string') throw new Error('DESKTOP_DEV_WRITING_PACKAGE_MISSING');
  const invoke = <T = unknown>(command: string, args: Record<string, unknown>) =>
    callRuntimePluginOp<T>(owner, pkg, command, args, 'DESKTOP_DEV_WRITING_COMMAND_FAILED');
  const manuscript = await invoke<{id: string}>(createOp, {draft: {projectId: null, title: 'Synthetic Failed TeX', rootPath: 'main.tex'}});
  const manuscriptId = manuscript.id;
  try {
    await invoke('save_runtime_manuscript_file', {request: {manuscriptId, relativePath: 'main.tex', content: invalidSource, expectedSha256: null}});
    const toolchain = await invoke<{available: boolean; supportedEngines?: string[]}>('detect_runtime_latex_toolchain', {});
    if (!toolchain.available || !toolchain.supportedEngines?.includes('xelatex')) throw new Error('DESKTOP_DEV_WRITING_TEX_UNAVAILABLE');
    const run = await invoke<{id: string}>('start_runtime_manuscript_compile', {manuscriptId, engine: 'xelatex', options: {draft: false, stopOnFirstError: true, fromScratch: true}});
    const deadline = performance.now() + 120_000;
    let current: {status: string; diagnostics: {severity: string}[]; artifacts: {kind: string}[]};
    do {
      await new Promise(resolve => setTimeout(resolve, 100));
      current = await invoke('get_runtime_manuscript_compile_run', {runId: run.id});
    } while ((current.status === 'queued' || current.status === 'running') && performance.now() < deadline);
    if (current.status !== 'failed') throw new Error(`DESKTOP_DEV_WRITING_FAILURE_STATUS_INVALID:${current.status}`);
    if (!current.diagnostics.some(item => item.severity === 'error')) throw new Error('DESKTOP_DEV_WRITING_FAILURE_DIAGNOSTIC_MISSING');
    return {status: current.status, diagnosticCount: current.diagnostics.length, artifactKinds: current.artifacts.map(item => item.kind)};
  } finally {
    await invoke('delete_runtime_manuscript', {manuscriptId}).catch(() => undefined);
  }
}

export async function verifyWritingAgentBound(owner: ElectronDevOwner): Promise<{
  packageKey: string;
  manuscriptId: string;
  conversationId: string;
  proof: string;
  status: string;
  metadata: string;
}> {
  const errPrefix = 'DESKTOP_DEV_WRITING_AGENT_COMMAND_FAILED';
  const createOp = 'create_runtime_manuscript';
  const pkg = await findRuntimePackage(owner, createOp, 'project');
  if (!pkg || typeof pkg.packageKey !== 'string') throw new Error('DESKTOP_DEV_WRITING_AGENT_PACKAGE_MISSING');
  const manuscript = await callRuntimePluginOp<{id: string}>(owner, pkg, createOp, {draft: {projectId: null, title: 'Synthetic Electron Agent Manuscript', rootPath: 'main.tex'}}, errPrefix);
  const manuscriptId = manuscript.id;
  const conversationId = randomUUID(), operationId = randomUUID();
  const request = {operationId, id: conversationId, binding: {kind: 'manuscript', resourceId: manuscriptId}};
  try {
    const proof = await invokeCoreCommand<{conversationId: string; operationId: string; family: string}>(owner, 'agent_create_bound_conversation', {request}, errPrefix);
    if (proof.conversationId !== conversationId || proof.operationId !== operationId || proof.family !== 'agent.conversation.create_bound') {
      throw new Error('DESKTOP_DEV_WRITING_AGENT_BOUND_PROOF_INVALID');
    }
    const status = await invokeCoreCommand<{conversationId: string; operationId: string; status?: {type: string}}>(owner, 'agent_read_bound_conversation_creation_status', {request}, errPrefix);
    if (status.conversationId !== conversationId || status.operationId !== operationId || status.status?.type !== 'committed') {
      throw new Error('DESKTOP_DEV_WRITING_AGENT_BOUND_STATUS_INVALID');
    }
    const metadata = await invokeCoreCommand<{conversation?: {id: string}}>(owner, 'agent_read_conversation_metadata', {request: {id: conversationId, binding: {kind: 'manuscript', resourceId: manuscriptId}}}, errPrefix);
    if (metadata.conversation?.id !== conversationId) throw new Error('DESKTOP_DEV_WRITING_AGENT_BOUND_METADATA_INVALID');
    return {packageKey: pkg.packageKey, manuscriptId, conversationId, proof: proof.family, status: status.status.type, metadata: metadata.conversation.id};
  } finally {
    await invokeCoreCommand(owner, 'agent_delete_conversation', {request: {schemaVersion: 1, requestId: randomUUID(), conversationId, binding: {kind: 'manuscript', resourceId: manuscriptId}, expectedTitle: '新对话', expectedDurableCount: 0, force: true, expectedEpoch: null}}, errPrefix).catch(() => undefined);
    await callRuntimePluginOp(owner, pkg, 'delete_runtime_manuscript', {manuscriptId}, errPrefix).catch(() => undefined);
  }
}

export async function verifyWritingBibliographyLink(
  owner: ElectronDevOwner,
  input: {packageKey: string; itemId: string},
): Promise<{
  manuscriptId: string;
  literatureItemId: string;
  citationKey: string;
  linked: boolean;
  entryCount: number;
}> {
  const createOp = 'create_runtime_manuscript';
  const writing = await findRuntimePackage(owner, createOp, 'project');
  if (!writing || typeof writing.packageKey !== 'string' || input.packageKey.length !== 64 || input.itemId.length === 0) {
    throw new Error('DESKTOP_DEV_WRITING_BIBLIOGRAPHY_PACKAGE_MISSING');
  }
  const invoke = <T = unknown>(command: string, args: Record<string, unknown>) =>
    callRuntimePluginOp<T>(owner, writing, command, args, 'DESKTOP_DEV_WRITING_BIBLIOGRAPHY_COMMAND_FAILED');
  const manuscript = await invoke<{id: string}>(createOp, {draft: {projectId: null, title: 'Synthetic Bibliography Manuscript', rootPath: 'main.tex'}});
  const manuscriptId = manuscript.id;
  try {
    const entry = {literatureItemId: input.itemId, requestedKey: null, bibtexEntry: '@article{linkedLiterature, title={Synthetic Electron Literature}, author={Doe, Ada}, year={2026}}'};
    await invoke('list_runtime_manuscript_bibliography_entries', {manuscriptId, includeUnusedAutomatic: true});
    await invoke('sync_runtime_manuscript_bibliography', {manuscriptId, entries: []});
    await invoke('restore_runtime_manuscript_bibliography', {manuscriptId}).catch(() => undefined);
    await invoke('create_runtime_manuscript_file', {manuscriptId, relativePath: 'notes/README.md', content: 'Synthetic bibliography source.'});
    let binding: {literatureItemId: string; manuscriptId: string};
    try {
      binding = await invoke('bind_runtime_manuscript_citation', {manuscriptId, entry});
    } catch (cause) {
      const status = await invoke('get_runtime_manuscript_bibliography_status', {manuscriptId}).catch(error => ({error: String(error)}));
      const files = await invoke('list_runtime_manuscript_files', {manuscriptId}).catch(error => ({error: String(error)}));
      throw new Error(`${String(cause)} status=${JSON.stringify(status)} files=${JSON.stringify(files)}`);
    }
    const entries = await invoke<{libraryItemId?: string; citationKey: string}[]>('list_runtime_manuscript_bibliography_entries', {manuscriptId, includeUnusedAutomatic: true});
    const linked = entries.find(item => item.libraryItemId === input.itemId);
    if (!linked || binding.literatureItemId !== input.itemId || binding.manuscriptId !== manuscriptId) {
      throw new Error('DESKTOP_DEV_WRITING_BIBLIOGRAPHY_LINK_INVALID');
    }
    return {manuscriptId, literatureItemId: input.itemId, citationKey: linked.citationKey, linked: true, entryCount: entries.length};
  } finally {
    await invoke('delete_runtime_manuscript', {manuscriptId}).catch(() => undefined);
  }
}

export async function verifyWritingNoteCatalog(owner: ElectronDevOwner): Promise<{
  manuscriptId: string;
  noteId: string;
  processedCount: number;
  pendingCount: number;
  errorCount: number;
  itemId: string;
  title: string;
  snippet: string;
  linked: boolean;
}> {
  const createOp = 'create_runtime_manuscript';
  const writing = await findRuntimePackage(owner, createOp, 'project');
  if (!writing || typeof writing.packageKey !== 'string') throw new Error('DESKTOP_DEV_WRITING_NOTE_CATALOG_PACKAGE_MISSING');
  const invoke = <T = unknown>(command: string, args: Record<string, unknown>) =>
    callRuntimePluginOp<T>(owner, writing, command, args, 'DESKTOP_DEV_WRITING_NOTE_CATALOG_COMMAND_FAILED');
  const manuscript = await invoke<{id: string}>(createOp, {draft: {projectId: null, title: 'Synthetic Writing Note Catalog Manuscript', rootPath: 'main.tex'}});
  const manuscriptId = manuscript.id, noteId = randomUUID();
  try {
    const content = JSON.stringify({schemaVersion: 1, noteId, blocks: [{id: 'synthetic-note-block', type: 'paragraph', props: {}, content: {kind: 'inline', items: [{type: 'text', text: 'Synthetic writing note catalog entry.', styles: []}]}, children: []}]});
    await invoke('create_runtime_manuscript_file', {manuscriptId, relativePath: 'notes/synthetic.ranote', content});
    const prepared = await invoke<{processedCount: number; pendingCount: number; errorCount: number}>('prepare_runtime_writing_note_catalog', {retryErrors: false, scope: null});
    const page = await invoke<{items?: {id: string; title: string; snippet: string; target?: {manuscriptId?: string; path?: string}; owner?: {id?: string}}[]}>('query_runtime_writing_note_catalog', {
      query: {category: 'all', view: 'recent', limit: 20, cursor: null, search: null, sort: {field: 'updatedAt', direction: 'descending'}},
    });
    const item = page.items?.find(entry => entry.target?.manuscriptId === manuscriptId && entry.target?.path === 'notes/synthetic.ranote');
    if (!item || item.owner?.id !== manuscriptId) throw new Error('DESKTOP_DEV_WRITING_NOTE_CATALOG_PROJECTION_INVALID');
    return {manuscriptId, noteId, processedCount: prepared.processedCount, pendingCount: prepared.pendingCount, errorCount: prepared.errorCount, itemId: item.id, title: item.title, snippet: item.snippet, linked: true};
  } finally {
    await invoke('delete_runtime_manuscript', {manuscriptId}).catch(() => undefined);
  }
}

export async function verifyNoteMissingWriting(owner: ElectronDevOwner): Promise<{
  pageId: string;
  coreNoteRetained: boolean;
  coreNoteVisible: boolean;
  writingMissingDiagnostic: string;
  writingRestored: boolean;
}> {
  const errPrefix = 'DESKTOP_DEV_NOTE_MISSING_WRITING_COMMAND_FAILED';
  const created = await invokeCoreCommand<{page: {id: string; title: string; revision: number}}>(owner, 'create_note_page', {draft: {title: 'Synthetic Core note while writing is absent'}}, errPrefix);
  const page = created.page;
  const packages = await listRuntimePackages(owner);
  const writingPackage = packages.find(item =>
    item.manifest?.native?.role === 'project'
    || (Array.isArray(item.manifest?.provides) && item.manifest.provides.some(cap => cap?.id === 'project.sources')
      && item.manifest?.data?.operations?.some(op => typeof op.name === 'string' && op.name.endsWith('_note_catalog'))));
  const writingPluginId = writingPackage?.manifest?.id;
  if (typeof writingPluginId !== 'string') throw new Error('DESKTOP_DEV_NOTE_MISSING_WRITING_PACKAGE_MISSING');
  try {
    await owner.verify('view-probe', undefined, {navigation: '笔记', ready: '.notes-workspace'});
    await owner.verify('deactivate-runtime-plugins', undefined, {pluginIds: [writingPluginId]});
    const diagnostic = await owner.verify('wait-dom-text', undefined, {
      selector: '.notes-index-feedback',
      includes: 'writing_note_catalog_unavailable',
      timeoutMs: 20000,
    }) as {matched: string};
    const loaded = await invokeCoreCommand<{page?: {id: string}}>(owner, 'load_note_document', {pageId: page.id}, errPrefix);
    if (loaded.page?.id !== page.id) throw new Error('DESKTOP_DEV_NOTE_MISSING_WRITING_CORE_RECORD_LOST');
    await owner.verify('load-runtime-plugins');
    return {pageId: page.id, coreNoteRetained: true, coreNoteVisible: true, writingMissingDiagnostic: diagnostic.matched, writingRestored: true};
  } finally {
    await invokeCoreCommand(owner, 'set_note_page_status', {request: {id: page.id, status: 'trashed', expectedRevision: page.revision}}, errPrefix).catch(() => undefined);
  }
}

export async function verifyWritingRecordsCreate(owner: ElectronDevOwner): Promise<{
  packageKey: string;
  manuscriptId: string;
  assetId: string;
  baseSha256: string;
  sessionPath: string;
  recoveryPath: string;
}> {
  const createOp = 'create_runtime_manuscript';
  const writing = await findRuntimePackage(owner, createOp, 'project');
  if (!writing || typeof writing.packageKey !== 'string') throw new Error('DESKTOP_DEV_WRITING_RECORDS_PACKAGE_MISSING');
  const invoke = <T = unknown>(command: string, args: Record<string, unknown>) =>
    callRuntimePluginOp<T>(owner, writing, command, args, 'DESKTOP_DEV_WRITING_RECORDS_COMMAND_FAILED');
  const manuscript = await invoke<{id: string}>(createOp, {draft: {projectId: null, title: 'Synthetic Writing Records Manuscript', rootPath: 'main.tex'}});
  const manuscriptId = manuscript.id;
  try {
    const file = await invoke<{sha256: string}>('save_runtime_manuscript_file', {request: {manuscriptId, relativePath: 'main.tex', content: 'Synthetic persisted manuscript source.', expectedSha256: null}});
    await invoke('save_runtime_writing_session', {draft: {manuscriptId, openPaths: ['main.tex'], activePath: 'main.tex', cursorState: {line: 1, column: 0}, layoutState: {split: 'single'}}});
    const asset = await invoke<{assetId: string}>('import_runtime_writing_note_asset', {manuscriptId, displayName: 'synthetic.png', mimeType: 'image/png', bytes: [1, 2, 3, 4]});
    const recovery = await invoke<{manuscriptId: string; relativePath: string}>('save_runtime_manuscript_recovery_draft', {draft: {manuscriptId, relativePath: 'main.tex', baseSha256: file.sha256, content: 'Synthetic recovered manuscript source.'}});
    if (typeof asset.assetId !== 'string' || recovery.manuscriptId !== manuscriptId || recovery.relativePath !== 'main.tex') {
      throw new Error('DESKTOP_DEV_WRITING_RECORDS_CREATE_INVALID');
    }
    return {packageKey: writing.packageKey, manuscriptId, assetId: asset.assetId, baseSha256: file.sha256, sessionPath: 'main.tex', recoveryPath: recovery.relativePath};
  } catch (error) {
    await invoke('delete_runtime_manuscript', {manuscriptId}).catch(() => undefined);
    throw error;
  }
}

export async function verifyWritingRecordsRead(
  owner: ElectronDevOwner,
  input: {packageKey: string; manuscriptId: string; assetId: string; deleteAfter?: boolean},
): Promise<{
  packageKey: string;
  requestedPackageKey: string;
  manuscriptId: string;
  sessionRestored: boolean;
  assetRestored: boolean;
  recoveryRestored: boolean;
  assetBytes: number;
  recoveryPath: string;
}> {
  const getSessionOp = 'get_runtime_writing_session';
  const writing = await findRuntimePackage(owner, getSessionOp, 'project', input.packageKey);
  if (!writing || typeof writing.packageKey !== 'string') throw new Error('DESKTOP_DEV_WRITING_RECORDS_READ_PACKAGE_MISSING');
  const invoke = <T = unknown>(command: string, args: Record<string, unknown>) =>
    callRuntimePluginOp<T>(owner, writing, command, args, 'DESKTOP_DEV_WRITING_RECORDS_READ_COMMAND_FAILED');
  try {
    const session = await invoke<{manuscriptId: string; openPaths: string[]; activePath: string} | null>(getSessionOp, {manuscriptId: input.manuscriptId});
    const asset = await invoke<number[]>('read_runtime_writing_note_asset', {manuscriptId: input.manuscriptId, assetId: input.assetId});
    const drafts = await invoke<{manuscriptId: string; relativePath: string; content: string}[]>('list_runtime_manuscript_recovery_drafts', {manuscriptId: input.manuscriptId});
    const draft = drafts.find(item => item.relativePath === 'main.tex');
    if (session === null || session.manuscriptId !== input.manuscriptId || !session.openPaths.includes('main.tex') || session.activePath !== 'main.tex'
      || !Array.isArray(asset) || asset.length !== 4 || draft === undefined || draft.manuscriptId !== input.manuscriptId
      || draft.content !== 'Synthetic recovered manuscript source.') {
      throw new Error('DESKTOP_DEV_WRITING_RECORDS_READ_INVALID');
    }
    return {packageKey: writing.packageKey, requestedPackageKey: input.packageKey, manuscriptId: input.manuscriptId, sessionRestored: true, assetRestored: true, recoveryRestored: true, assetBytes: asset.length, recoveryPath: draft.relativePath};
  } finally {
    if (input.deleteAfter !== false) {
      await invoke('delete_runtime_manuscript', {manuscriptId: input.manuscriptId}).catch(() => undefined);
    }
  }
}

export async function verifyWritingGitPrepare(owner: ElectronDevOwner, manuscriptId: string): Promise<{root: string}> {
  const op = 'initialize_runtime_manuscript_git_repository';
  const writing = await findRuntimePackage(owner, op, 'project');
  if (!writing || typeof writing.packageKey !== 'string') throw new Error('DESKTOP_DEV_WRITING_GIT_PACKAGE_MISSING');
  const value = await callRuntimePluginOp<{root: string}>(owner, writing, op, {manuscriptId}, 'DESKTOP_DEV_WRITING_GIT_INIT_FAILED');
  if (typeof value.root !== 'string') throw new Error('DESKTOP_DEV_WRITING_GIT_ROOT_INVALID');
  return value;
}

export async function verifyWritingGitFirstVersion(owner: ElectronDevOwner, manuscriptId: string): Promise<{sha: string}> {
  const op = 'create_runtime_manuscript_git_version';
  const writing = await findRuntimePackage(owner, op, 'project');
  if (!writing || typeof writing.packageKey !== 'string') throw new Error('DESKTOP_DEV_WRITING_GIT_PACKAGE_MISSING');
  const value = await callRuntimePluginOp<{commit: {sha: string}}>(owner, writing, op, {manuscriptId, message: 'Initial manuscript revision'}, 'DESKTOP_DEV_WRITING_GIT_FIRST_FAILED');
  return value.commit;
}

export async function verifyWritingGitSecondVersionDiff(owner: ElectronDevOwner, manuscriptId: string): Promise<{
  firstRevision: string;
  secondRevision: string;
  commitCount: number;
  diffKind: string;
  diffBytes: number;
}> {
  const createOp = 'create_runtime_manuscript_git_version';
  const writing = await findRuntimePackage(owner, createOp, 'project');
  if (!writing || typeof writing.packageKey !== 'string') throw new Error('DESKTOP_DEV_WRITING_GIT_PACKAGE_MISSING');
  await callRuntimePluginOp(owner, writing, createOp, {manuscriptId, message: 'Second manuscript revision'}, 'DESKTOP_DEV_WRITING_GIT_SECOND_FAILED');
  const history = await callRuntimePluginOp<{commits: {sha: string}[]}>(owner, writing, 'list_runtime_manuscript_git_versions', {manuscriptId, limit: 10}, 'DESKTOP_DEV_WRITING_GIT_HISTORY_FAILED');
  const commits = history.commits;
  if (!Array.isArray(commits) || commits.length < 2) throw new Error('DESKTOP_DEV_WRITING_GIT_HISTORY_INVALID');
  const latest = commits[0]!, previous = commits[1]!;
  const value = await callRuntimePluginOp<{kind: string; content: string; byteSize: number}>(owner, writing, 'diff_runtime_manuscript_git_versions', {manuscriptId, fromRevision: previous.sha, toRevision: latest.sha}, 'DESKTOP_DEV_WRITING_GIT_DIFF_FAILED');
  if (value.kind !== 'text' || !String(value.content).includes('Second manuscript revision.')) throw new Error('DESKTOP_DEV_WRITING_GIT_DIFF_INVALID');
  return {firstRevision: previous.sha, secondRevision: latest.sha, commitCount: commits.length, diffKind: value.kind, diffBytes: value.byteSize};
}
