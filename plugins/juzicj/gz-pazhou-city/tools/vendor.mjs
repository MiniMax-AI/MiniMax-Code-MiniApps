import { copyFile, mkdir, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const source = new URL('../node_modules/three/build/', import.meta.url);
const target = new URL('../miniapp/client/vendor/', import.meta.url);
await mkdir(target, { recursive: true });
for (const name of ['three.module.js', 'three.core.js']) {
  const destination = new URL(name, target);
  await copyFile(new URL(name, source), destination);
  console.log(`${fileURLToPath(destination)}: ${(await stat(destination)).size} bytes`);
}
