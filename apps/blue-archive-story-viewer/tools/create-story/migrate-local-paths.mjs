#!/usr/bin/env node
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseLocalJson, serializeLocalJson, storyAppRoot } from "./local-paths.mjs";
import { loadEnvFiles } from "../create-story-workbench/server/lib/utils.mjs";

export function planLocalPathMigration(root) {
  const changes = [];
  function walk(directory) {
    if (!fs.existsSync(directory)) return;
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) walk(file);
      else if (entry.isFile() && entry.name.endsWith(".json")) {
        const original = fs.readFileSync(file, "utf8");
        const decoded = parseLocalJson(original);
        const encoded = serializeLocalJson(decoded);
        // Conversion must retain all task IDs, fingerprints, approvals and edits.
        assert.deepStrictEqual(parseLocalJson(encoded), decoded, `Migration changed data: ${file}`);
        if (JSON.stringify(JSON.parse(original)) !== JSON.stringify(JSON.parse(encoded))) {
          changes.push({ file, original, encoded: `${encoded}\n` });
        }
      }
    }
  }
  for (const directory of ["tts", "covers", "create-story", "cn-proofread-cache"]) {
    walk(path.join(root, directory));
  }
  return changes;
}

function main() {
  loadEnvFiles();
  const args = process.argv.slice(2);
  if (args.some(arg => arg !== "--write")) throw new Error("Usage: node migrate-local-paths.mjs [--write] (defaults to dry run)");
  const root = path.join(storyAppRoot, ".local-files");
  const changes = planLocalPathMigration(root);
  if (!args.includes("--write")) {
    console.log(`Dry run: ${changes.length} JSON files need relative paths; no files changed.`);
    return;
  }
  const backupRoot = path.join(root, "tmp", "path-migration-backups", `${Date.now()}-${process.pid}`);
  // Preflight every file before writing; refuse concurrent producer changes.
  for (const change of changes) {
    if (fs.readFileSync(change.file, "utf8") !== change.original) throw new Error(`File changed during migration: ${change.file}`);
  }
  for (const change of changes) {
    const backup = path.join(backupRoot, path.relative(root, change.file));
    fs.mkdirSync(path.dirname(backup), { recursive: true });
    fs.writeFileSync(backup, change.original, { flag: "wx" });
    if (fs.readFileSync(change.file, "utf8") !== change.original) throw new Error(`File changed during migration: ${change.file}`);
    const temporary = `${change.file}.${process.pid}.paths.tmp`;
    fs.writeFileSync(temporary, change.encoded, { flag: "wx" });
    fs.renameSync(temporary, change.file);
  }
  console.log(`Migrated ${changes.length} JSON files. Backup: ${backupRoot}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  try { main(); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
