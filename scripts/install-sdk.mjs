import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2).filter(value => value !== '--');
const source = args.find(value => value !== '--artifacts-only');
if (!source || args.filter(value => value === '--artifacts-only').length > 1
  || args.some(value => value !== source && value !== '--artifacts-only'))
  throw new Error('Usage: node scripts/install-sdk.mjs <SDK artifact directory> [--artifacts-only]');
const result = spawnSync(process.execPath, ['--experimental-strip-types', path.resolve(source, 'install-sdk.mts'), path.resolve(source), root], {stdio: 'inherit'});
if (result.error) throw result.error;
if (result.status !== 0) process.exit(result.status ?? 1);
// A clean checkout needs SDK package archives before pnpm can install the
// project's locked dependencies; finish the bundle after that installation.
if (args.includes('--artifacts-only')) process.exit(0);
// The shared Agent lifecycle contracts are published beside the SDK (plan 5.18, fourth
// step, seventh slice); this package's backend consumes them from the installed copy, so
// the installed artifact is made self-contained here, where the bundler is available.
const agentCore = path.join(root, '.dependencies', 'sdk', 'web', 'agent-core');
const {createRequire} = await import('node:module');
let vitePath;
try {vitePath = createRequire(path.join(root, 'package.json')).resolve('vite');}
catch (cause) {throw new Error('plugin_build_dependency_missing: run pnpm install --frozen-lockfile in the plugin project', {cause});}
const vite = await import(vitePath);
const {resolveProjectBackendAliases} = await import('../.dependencies/sdk/tooling/project-build-dependencies.mjs');
await vite.build({
  configFile: false, logLevel: 'silent', root,
  resolve: {alias: [
    {find: "@research-assistant/agent-api", replacement: path.join(root, ".dependencies/sdk/web/agent-api/lib")},
    {find: "@research-assistant/workbench-backend-sdk", replacement: path.join(root, ".dependencies/sdk/web/workbench-backend-sdk/lib")},
    ...await resolveProjectBackendAliases(root),
  ]},
  build: {
    lib: {entry: path.join(agentCore, 'lib', 'index.mjs'), formats: ['es'], fileName: () => 'index.mjs'},
    outDir: path.join(agentCore, 'lib'), emptyOutDir: false,
    rollupOptions: {external: [], treeshake: false, output: {entryFileNames: 'index.mjs', chunkFileNames: '[name].mjs'}},
  },
});
const metadataPath = path.join(agentCore, 'package.json');
const metadata = JSON.parse(await import('node:fs/promises').then(fs => fs.readFile(metadataPath, 'utf8')));
const bundled = {};
for (const [key, value] of Object.entries(metadata.exports)) {
  bundled[key] = typeof value === 'string' ? './lib/index.mjs' : {types: './lib/index.d.mts', default: './lib/index.mjs'};
}
metadata.exports = bundled;
await import('node:fs/promises').then(fs => fs.writeFile(metadataPath, JSON.stringify(metadata, null, 2) + '\n'));
