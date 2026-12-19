import fs from 'node:fs';

const file = process.argv[2];
if (!file) {
  console.error('usage: node patch-napcat-mcp.mjs <path-to-napcat.mjs>');
  process.exit(2);
}

let source = fs.readFileSync(file, 'utf8');
const anchor = 'await this.networkManager.openAllAdapters(), this.initMsgListener()';
const count = source.split(anchor).length - 1;
if (count !== 1) {
  console.error('Unexpected napcat.mjs layout (anchor count ' + count + '). This script is tested with SnowCatQQ v6.0.0.');
  process.exit(1);
}
if (source.includes('n.network.mcpServers ?? [])\n      i.enable')) {
  console.log('napcat.mjs is already patched');
  process.exit(0);
}
const insert = 'for (const i of n.network.mcpServers ?? [])\n' +
  '      i.enable && this.networkManager.registerAdapter(\n' +
  '        new W3e(\n' +
  '          i.name,\n' +
  '          i,\n' +
  '          this.core,\n' +
  '          this,\n' +
  '          this.actions\n' +
  '        )\n' +
  '      );\n' +
  '    ';
source = source.replace(anchor, insert + anchor);
fs.writeFileSync(file, source, 'utf8');
console.log('patched ' + file);
