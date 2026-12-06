import {lstat, mkdir, readFile, rm, symlink} from "node:fs/promises";
import path from "node:path";
import {fileURLToPath} from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const [workbenchArgument] = process.argv.slice(2).filter(value => value !== "--");
// Inside the research-assistant checkout the Workbench is the sibling of `plugins/`.
const workbench = path.resolve(workbenchArgument ?? path.join(root, "..", "..", "ra-workbench"));
const artifacts = path.join(workbench, "artifacts", "preview-host");
const link = path.join(root, "preview", ".dependencies", "workbench-preview");

/** The host package is content-addressed; `latest.json` names the current one. */
async function currentHost() {
  let pointer;
  try {
    pointer = JSON.parse(await readFile(path.join(artifacts, "latest.json"), "utf8"));
  } catch {
    console.error(`没有已构建的预览宿主：${artifacts}`);
    console.error("请先在 Workbench 里构建：cd ra-workbench && node scripts/build-preview-host.mts");
    return undefined;
  }
  const packageRoot = path.resolve(artifacts, pointer.package);
  const metadata = JSON.parse(await readFile(path.join(packageRoot, "package.json"), "utf8"));
  if (metadata.name !== "@research-assistant/workbench-preview") {
    throw new Error(`preview_host_package_invalid: ${packageRoot} 不是 @research-assistant/workbench-preview`);
  }
  return packageRoot;
}

const packageRoot = await currentHost();
if (packageRoot === undefined) process.exitCode = 1;
else {
  // A relative link keeps working when the whole checkout moves.
  const target = path.relative(path.dirname(link), packageRoot);
  await mkdir(path.dirname(link), {recursive: true});
  const existing = await lstat(link).catch(() => undefined);
  if (existing?.isDirectory() && !existing.isSymbolicLink()) {
    throw new Error(`preview_host_link_occupied: ${link} 是一个真实目录，请先手动移走`);
  }
  if (existing !== undefined) await rm(link, {force: true});
  await symlink(target, link, "dir");
  console.log(`已链接预览宿主：${path.relative(root, link)} -> ${packageRoot}`);
}
