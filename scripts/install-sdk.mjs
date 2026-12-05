import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = process.argv.slice(2).filter(value => value !== '--')[0];
if (!source) throw new Error('Usage: pnpm sdk:install -- <SDK artifact directory>');
const result = spawnSync(process.execPath, ['--experimental-strip-types', path.resolve(source, 'install-sdk.mts'), path.resolve(source), root], {stdio: 'inherit'});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
// The shared Agent lifecycle contracts are published beside the SDK (plan 5.18, fourth
// step, seventh slice); this package's backend consumes them from the installed copy, so
// the installed artifact is made self-contained here, where the bundler is available.
const agentCore = path.join(root, '.dependencies', 'sdk', 'web', 'agent-core');
const {createRequire} = await import('node:module');
const vitePath = createRequire(path.join(root, 'package.json')).resolve('vite');
const vite = await import(vitePath);
await vite.build({
  configFile: false, logLevel: 'silent', root,
  resolve: {alias: [
    {find: "@research-assistant/agent-api", replacement: path.join(root, ".dependencies/sdk/web/agent-api/lib")},
    {find: "@research-assistant/workbench-backend-sdk", replacement: path.join(root, ".dependencies/sdk/web/workbench-backend-sdk/lib")},
    // The digest library rides the workspace's store; the tooling aliases it the same way.
    {find: "cborg/json", replacement: path.resolve(root, "../../ra-workbench/node_modules/.pnpm/cborg@7.0.0/node_modules/cborg/lib/json/json.js")},
    {find: "cborg", replacement: path.resolve(root, "../../ra-workbench/node_modules/.pnpm/cborg@7.0.0/node_modules/cborg/cborg.js")},
    {find: "@noble/hashes", replacement: path.resolve(root, "../../ra-workbench/node_modules/.pnpm/@noble+hashes@2.4.0/node_modules/@noble/hashes")},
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
