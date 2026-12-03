/** `puxibot pastas`: as pastas liberadas aos agentes, gravadas em `sandbox` no config.json. */
import { mkdirSync, statSync } from "node:fs";
import path from "node:path";
import { loadConfig, saveConfig, puxibotHome } from "./config.js";
import { expandHome, realOrResolved } from "./isolation.js";

export interface Folders {
  writable: string[];
  readOnly: string[];
}

const fold = (p: string) => (process.platform === "win32" ? p.toLowerCase() : p);
const same = (a: string, b: string) => fold(a) === fold(b);
const inside = (p: string, dir: string) => same(p, dir) || fold(p).startsWith(fold(dir.endsWith(path.sep) ? dir : dir + path.sep));

export function listFolders(): Folders {
  const s = loadConfig().sandbox;
  return { writable: (s?.extraWritable ?? []).map(expandHome), readOnly: (s?.extraReadOnly ?? []).map(expandHome) };
}

/** Libera a pasta (criada se não existir) e devolve o caminho gravado. */
export function addFolder(input: string, access: "read" | "write"): string {
  const wanted = path.resolve(expandHome(input.trim()));
  mkdirSync(wanted, { recursive: true });
  const dir = realOrResolved(wanted);
  if (!statSync(dir).isDirectory()) throw new Error(`não é uma pasta: ${dir}`);
  if (path.parse(dir).root === dir) throw new Error("não dá para liberar um disco inteiro; escolha uma pasta");
  const home = realOrResolved(puxibotHome());
  if (inside(dir, home)) throw new Error("essa é a pasta do próprio Puxibot (guarda o token deste computador); escolha outra");
  const cfg = loadConfig();
  const without = (list: string[] | undefined) => (list ?? []).filter((p) => !same(realOrResolved(expandHome(p)), dir));
  const writable = without(cfg.sandbox?.extraWritable);
  const readOnly = without(cfg.sandbox?.extraReadOnly);
  (access === "write" ? writable : readOnly).push(dir);
  saveConfig({ ...cfg, sandbox: { ...cfg.sandbox, extraWritable: writable, extraReadOnly: readOnly } });
  return dir;
}

export function removeFolder(input: string): boolean {
  const dir = realOrResolved(path.resolve(expandHome(input.trim())));
  const cfg = loadConfig();
  const before = (cfg.sandbox?.extraWritable?.length ?? 0) + (cfg.sandbox?.extraReadOnly?.length ?? 0);
  const without = (list: string[] | undefined) => (list ?? []).filter((p) => !same(realOrResolved(expandHome(p)), dir));
  const writable = without(cfg.sandbox?.extraWritable);
  const readOnly = without(cfg.sandbox?.extraReadOnly);
  if (writable.length + readOnly.length === before) return false;
  saveConfig({ ...cfg, sandbox: { ...cfg.sandbox, extraWritable: writable, extraReadOnly: readOnly } });
  return true;
}
