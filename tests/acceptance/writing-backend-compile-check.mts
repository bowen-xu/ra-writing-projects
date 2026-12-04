/** Operations 36-38 of the writing backend acceptance: a manuscript with a
 * LaTeX source, a refused engine, and when the host has pdflatex a real
 * compile with PDF readback and forward and inverse SyncTeX, through
 * `core.process`, `core.workspace-files` and `core.content-objects`. */
import assert from 'node:assert/strict';
import type {OpReply} from './writing-backend-harness.mts';

type Call = (operation: string, payload: Readonly<Record<string, unknown>>, requestId: string) => Promise<OpReply>;

export async function checkLiveCompile(options: {readonly call: Call; readonly projectId: string; readonly supportedEngines: readonly string[]}): Promise<void> {
  const {call, projectId} = options;
  const texPaper = await call('create_runtime_manuscript', {
    draft: {projectId, title: 'Live Compile Paper', rootPath: null},
  }, 'req-create-tex');
  assert.equal(texPaper.ok, true);
  const texMsId = (texPaper.value as {id: string}).id;
  await call('save_runtime_manuscript_file', {
    request: {
      manuscriptId: texMsId,
      relativePath: 'main.tex',
      content: '\\documentclass{article}\n\\begin{document}\nHello PluginBackend LaTeX Compile and SyncTeX!\n\\end{document}\n',
      expectedSha256: null,
    },
  }, 'req-save-tex');

  const badEngine = await call('start_runtime_manuscript_compile', {
    manuscriptId: texMsId, engine: 'badengine',
  }, 'req-compile-bad-engine');
  assert.equal(badEngine.ok, false);
  assert.equal(badEngine.error.code, 'invalid_input');

  // A host without pdflatex still checks the refusal above.
  if (options.supportedEngines.includes('pdflatex')) {
    const compiled = await call('start_runtime_manuscript_compile', {
      manuscriptId: texMsId, engine: 'pdflatex', options: {stopOnFirstError: true, draft: false, fromScratch: false},
    }, 'req-compile-real-1');
    assert.equal(compiled.ok, true, compiled.ok ? '' : JSON.stringify(compiled.error));
    const runVal = compiled.value as {id: string; status: string; artifacts: {kind: string; byteSize: number}[]};
    assert.equal(runVal.status, 'succeeded', JSON.stringify(compiled.value));
    assert.equal(runVal.artifacts.some(a => a.kind === 'pdf' && a.byteSize > 100), true);
    assert.equal(runVal.artifacts.some(a => a.kind === 'synctex'), true);

    const compiledPdf = await call('read_runtime_manuscript_compile_pdf', {runId: runVal.id});
    assert.equal(compiledPdf.ok, true, compiledPdf.ok ? '' : JSON.stringify(compiledPdf.error));
    assert.equal(Buffer.from(compiledPdf.value as number[]).subarray(0, 5).toString('utf8'), '%PDF-');

    const compiledCur = await call('is_runtime_manuscript_compile_current', {runId: runVal.id});
    assert.equal(compiledCur.ok, true);
    assert.equal(compiledCur.value, true);

    const forward = await call('forward_runtime_manuscript_synctex', {
      runId: runVal.id, relativePath: 'main.tex', line: 3, column: 1,
    });
    assert.equal(forward.ok, true, forward.ok ? '' : JSON.stringify(forward.error));
    const fwdLoc = (forward.value as {page: number; x: number; y: number}[])[0];
    assert.ok(fwdLoc && fwdLoc.page === 1, JSON.stringify(forward.value));

    const inverse = await call('inverse_runtime_manuscript_synctex', {
      runId: runVal.id, page: fwdLoc.page, x: fwdLoc.x, y: fwdLoc.y,
    });
    assert.equal(inverse.ok, true, inverse.ok ? '' : JSON.stringify(inverse.error));
    assert.equal((inverse.value as {relativePath: string; line: number}[])[0]?.relativePath, 'main.tex');
  }
}
