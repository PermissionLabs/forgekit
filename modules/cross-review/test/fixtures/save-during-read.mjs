// Preload (node --import): saves SAVE_FILE again at a fixed point of the program's own read of it, so a test can have
// "the file changed while it was being read" without a race. SAVE_WHEN: before | after the content is read.
// SAVE_HOW: write (same file, new content) | rename (another file takes its place). The new content is SAVE_TEXT,
// its time SAVE_SEC (seconds). SAVE_DONE is created once it happened.
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";

const { SAVE_FILE: file, SAVE_TEXT: text, SAVE_WHEN: when, SAVE_HOW: how, SAVE_SEC: sec, SAVE_DONE: done } = process.env;
const { openSync, readFileSync, writeFileSync, renameSync, utimesSync } = fs;
const fds = new Set();
let saved = false;
function save() {
  if (saved) return;
  saved = true;
  const target = how === "rename" ? `${file}.new` : file;
  writeFileSync(target, text);
  utimesSync(target, Number(sec), Number(sec));
  if (how === "rename") renameSync(target, file);
  writeFileSync(done, "");
}
fs.openSync = (p, ...rest) => { const fd = openSync(p, ...rest); if (p === file) fds.add(fd); return fd; };
fs.readFileSync = (p, ...rest) => {
  if (p !== file && !fds.has(p)) return readFileSync(p, ...rest);
  if (when === "before") save();
  const content = readFileSync(p, ...rest);
  if (when === "after") save();
  return content;
};
syncBuiltinESMExports();
