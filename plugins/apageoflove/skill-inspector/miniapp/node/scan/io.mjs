import fs from 'node:fs';

// The scan engine touches the file system only through this object, so a test can wrap every
// call and record which absolute paths were opened. Nothing else in `scan/` imports node:fs.
export function createDefaultIo() {
  return {
    lstatSync: (target) => fs.lstatSync(target),
    readdirSync: (target) => fs.readdirSync(target),
    readFileSync: (target) => fs.readFileSync(target),
    readlinkSync: (target) => fs.readlinkSync(target),
    realpathSync: (target) => fs.realpathSync(target),
  };
}
