/**
 * Small file-input helpers for commands. All failures are UsageErrors (exit 2, nothing
 * was sent to the server) — the droid exec convention of failing fast on bad input.
 */

import { readFileSync, statSync } from "node:fs";
import { UsageError } from "./errors.mjs";

/** @returns {Record<string, unknown>} */
export function readJsonFile(path, label = "file") {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    throw new UsageError(`cannot read ${label} ${path}: ${error.code ?? error.message}`);
  }
  try {
    return JSON.parse(text);
  } catch (error) {
    throw new UsageError(`${label} ${path} is not valid JSON: ${error.message}`);
  }
}

/** @returns {Buffer} */
export function readFileBytes(path, label = "file") {
  try {
    return readFileSync(path);
  } catch (error) {
    throw new UsageError(`cannot read ${label} ${path}: ${error.code ?? error.message}`);
  }
}

export function fileExists(path) {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}
