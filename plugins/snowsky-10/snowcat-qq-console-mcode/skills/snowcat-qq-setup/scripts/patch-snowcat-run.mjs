import fs from 'node:fs';

const [file, shell, build] = process.argv.slice(2);
if (!file || !shell || !build) {
  console.error('usage: node patch-snowcat-run.mjs <snowcat-run.ps1> <shellDir> <buildDir>');
  process.exit(2);
}
const quote = (value) => "'" + String(value).replace(/'/g, "''") + "'";
let source = fs.readFileSync(file, 'utf8');
const before = source;
source = source.replace(/\[string\]\$QqUin = '[^']*',/, "[string]$QqUin = '',");
source = source.replace(/\[string\]\$Shell = '[^']*',/, '[string]$Shell = ' + quote(shell) + ',');
source = source.replace(/\$Build = '[^']*'/, '$Build = ' + quote(build));
if (source === before || !source.includes(quote(shell)) || !source.includes(quote(build))) {
  console.error('Unexpected snowcat-run.ps1 layout. This script is tested with SnowCatQQ v6.0.0.');
  process.exit(1);
}
fs.writeFileSync(file, source, 'utf8');
console.log('patched ' + file);
