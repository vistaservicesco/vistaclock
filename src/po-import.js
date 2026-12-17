import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";

const TEXT_EXT = new Set([".csv", ".tsv", ".txt", ".json", ".jsonl", ".log", ".md"]);
const HEADER_PO = /^(po|po[_ -]?number|purchase[_ -]?order|job|job[_ -]?number|job[_ -]?name)$/i;
const TOKEN = /\b(?:PO[-\s]?)?([A-Z0-9][A-Z0-9._/-]{2,59})\b/gi;

function cleanCode(raw) {
  const value = String(raw || "")
    .trim()
    .replace(/[\u0000-\u001F\u007F]/g, "");
  if (!value || value.length > 60) return null;
  if (/^https?:/i.test(value)) return null;
  if (/^(true|false|null|undefined)$/i.test(value)) return null;
  if (/^\d{4}-\d{2}-\d{2}/.test(value)) return null;
  return value;
}

function addCode(set, raw) {
  const code = cleanCode(raw);
  if (code) set.add(code);
}

function fromDelimited(text) {
  const codes = new Set();
  const lines = text.split(/\r?\n/).filter((line) => line.trim());
  if (!lines.length) return codes;
  const delim = lines[0].includes("\t") ? "\t" : ",";
  const headers = lines[0].split(delim).map((cell) => cell.trim().replace(/^"|"$/g, ""));
  const poIndexes = headers
    .map((header, index) => (HEADER_PO.test(header) ? index : -1))
    .filter((index) => index >= 0);
  const start = poIndexes.length ? 1 : 0;
  for (let i = start; i < lines.length; i += 1) {
    const cells = lines[i].split(delim).map((cell) => cell.trim().replace(/^"|"$/g, ""));
    if (poIndexes.length) {
      for (const index of poIndexes) addCode(codes, cells[index]);
    } else {
      for (const cell of cells) {
        if (HEADER_PO.test(cell)) continue;
        addCode(codes, cell);
      }
    }
  }
  return codes;
}

function fromJson(text) {
  const codes = new Set();
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    return codes;
  }
  const walk = (node) => {
    if (node == null) return;
    if (typeof node === "string") {
      addCode(codes, node);
      return;
    }
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    if (typeof node === "object") {
      for (const [key, value] of Object.entries(node)) {
        if (HEADER_PO.test(key) && (typeof value === "string" || typeof value === "number")) {
          addCode(codes, value);
        } else {
          walk(value);
        }
      }
    }
  };
  walk(data);
  return codes;
}

function fromFreeText(text) {
  const codes = new Set();
  for (const match of text.matchAll(TOKEN)) addCode(codes, match[1] || match[0]);
  return codes;
}

async function collectFiles(root) {
  const out = [];
  async function walk(dir) {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "node_modules" || entry.name === ".git") continue;
        await walk(full);
        continue;
      }
      if (!entry.isFile()) continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (!TEXT_EXT.has(ext)) continue;
      out.push(full);
    }
  }
  const info = await stat(root);
  if (info.isFile()) out.push(root);
  else await walk(root);
  return out;
}

export async function extractPoCodesFromDir(root) {
  if (!root || typeof root !== "string") return [];
  const files = await collectFiles(root);
  const codes = new Set();
  for (const file of files) {
    let text = "";
    try {
      text = await readFile(file, "utf8");
    } catch {
      continue;
    }
    if (!text.trim()) continue;
    const ext = path.extname(file).toLowerCase();
    let found = new Set();
    if (ext === ".json") found = fromJson(text);
    else if (ext === ".jsonl") {
      for (const line of text.split(/\r?\n/)) {
        if (!line.trim()) continue;
        for (const code of fromJson(line)) found.add(code);
      }
    } else if (ext === ".csv" || ext === ".tsv" || ext === ".txt" || ext === ".log" || ext === ".md") {
      found = fromDelimited(text);
      if (!found.size) found = fromFreeText(text);
    } else {
      found = fromFreeText(text);
    }
    for (const code of found) codes.add(code);
  }
  return [...codes].sort((a, b) => a.localeCompare(b));
}
