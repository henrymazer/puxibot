/**
 * Drive do time guardado neste computador.
 *
 * Quando este runner é o "computador do Drive" (um runner do dono do workspace), o conteúdo dos
 * arquivos do Drive fica numa pasta daqui, com os mesmos nomes e pastas que aparecem na interface.
 * O hub manda uma fila de trabalho: guardar um arquivo novo, mandar a cópia de um arquivo que
 * alguém quer abrir, renomear e apagar. Os bytes vão e vêm por HTTP, com o token do runner.
 *
 * A pasta fica fora do alcance dos agentes (eles usam o Drive pelas ferramentas do hub, que
 * respeitam quem pode ver cada arquivo). Nada aqui segue link simbólico nem sai da pasta.
 */
import { createWriteStream, mkdirSync, openAsBlob, promises as fs, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { DriveWorkDTO } from "@puxibot/shared";
import { loadConfig, puxibotHome, safeSegment, saveConfig, type RunnerConfig } from "./config.js";
import { expandHome, realOrResolved } from "./isolation.js";
import type { Logger } from "./log.js";

/** Pasta dos anexos de conversa grandes demais para ficar no hub. */
export const ATTACHMENTS_FOLDER = "Anexos das conversas";

export function driveEnabled(cfg: RunnerConfig): boolean {
  return cfg.drive?.enabled !== false;
}

export function driveRoot(cfg: RunnerConfig): string {
  if (cfg.drive?.path) return path.resolve(expandHome(cfg.drive.path));
  return path.join(puxibotHome(), "drive", safeSegment(cfg.workspaceId ?? "workspace"));
}

const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/** Nome que vale no Windows, no macOS e no Linux. */
export function diskName(raw: string): string {
  let n = raw.replace(/[<>:"/\\|?*\u0000-\u001f\u007f]+/g, "_").replace(/[. ]+$/g, "").trim();
  if (n.length > 150) {
    const ext = path.extname(n).slice(0, 20);
    n = n.slice(0, 150 - ext.length) + ext;
  }
  if (!n || n === "." || n === "..") n = "arquivo";
  if (RESERVED.test(n)) n = `_${n}`;
  return n;
}

function folderSegments(folder: string | null, attachment: boolean): string[] {
  const segs = (folder ?? "")
    .split(/[\\/]+/)
    .map((s) => s.trim())
    .filter((s) => s && s !== "." && s !== "..")
    .map(diskName);
  return attachment && !segs.length ? [ATTACHMENTS_FOLDER] : segs;
}

export class DrivePathError extends Error {}

/** Caminho absoluto de uma chave (caminho relativo com `/`), recusando o que sai da pasta. */
export function keyPath(root: string, key: string): string {
  const segs = key.split("/");
  if (!key || segs.some((s) => !s || s === "." || s === ".." || /[\\\u0000]/.test(s)) || path.isAbsolute(key) || /^[A-Za-z]:/.test(key)) {
    throw new DrivePathError(`caminho inválido vindo do hub: ${key}`);
  }
  const abs = path.join(root, ...segs);
  const rel = path.relative(root, abs);
  if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) throw new DrivePathError(`caminho fora da pasta do Drive: ${key}`);
  return abs;
}

async function lstatOrNull(p: string) {
  try {
    return await fs.lstat(p);
  } catch {
    return null;
  }
}

/** Nenhuma parte do caminho abaixo da raiz pode ser link simbólico. */
async function assertNoLinks(root: string, abs: string): Promise<void> {
  let cur = root;
  for (const seg of path.relative(root, abs).split(path.sep)) {
    cur = path.join(cur, seg);
    const st = await lstatOrNull(cur);
    if (st?.isSymbolicLink()) throw new DrivePathError(`link simbólico na pasta do Drive: ${cur}`);
  }
}

async function ensureDir(root: string, dir: string): Promise<void> {
  await fs.mkdir(root, { recursive: true });
  await assertNoLinks(root, dir);
  await fs.mkdir(dir, { recursive: true });
}

/** Escolhe um nome livre em `dir`: `nome.ext`, `nome (2).ext`... */
async function freeName(dir: string, name: string, keep?: string): Promise<string> {
  const ext = path.extname(name);
  const base = name.slice(0, name.length - ext.length);
  for (let i = 1; i <= 200; i++) {
    const candidate = i === 1 ? name : `${base} (${i})${ext}`;
    const abs = path.join(dir, candidate);
    if (abs === keep || !(await lstatOrNull(abs))) return candidate;
  }
  return `${base} ${Date.now()}${ext}`;
}

const toKey = (root: string, abs: string) => path.relative(root, abs).split(path.sep).join("/");

export interface DriveSyncOptions {
  hubUrl: string;
  workspaceId: string;
  token: string;
  root: string;
  logger: Logger;
  fetchImpl?: typeof fetch;
}

export class DriveSync {
  private running: Promise<void> | null = null;
  private again = false;
  private readonly base: string;
  private readonly http: typeof fetch;

  constructor(private readonly opts: DriveSyncOptions) {
    this.base = `${opts.hubUrl.replace(/\/+$/, "")}/api/workspaces/${encodeURIComponent(opts.workspaceId)}/drive/host`;
    this.http = opts.fetchImpl ?? fetch;
  }

  /** Processa a fila de trabalho (uma rodada por vez; um aviso no meio agenda outra). */
  kick(): Promise<void> {
    if (this.running) {
      this.again = true;
      return this.running;
    }
    this.running = (async () => {
      try {
        do {
          this.again = false;
          await this.drain();
        } while (this.again);
      } catch (e) {
        this.opts.logger.warn(`drive: ${e instanceof Error ? e.message : String(e)}`);
      } finally {
        this.running = null;
      }
    })();
    return this.running;
  }

  private async call(pathname: string, init: RequestInit = {}): Promise<Response> {
    return this.http(this.base + pathname, { ...init, headers: { Authorization: `Bearer ${this.opts.token}`, ...(init.headers as Record<string, string> | undefined) } });
  }

  private async ok(pathname: string, init: RequestInit = {}): Promise<Response> {
    const res = await this.call(pathname, init);
    if (!res.ok) throw new Error(`o hub respondeu ${res.status} em ${pathname}`);
    return res;
  }

  private async drain(): Promise<void> {
    for (let round = 0; round < 100; round++) {
      const res = await this.call("/work");
      // 403: este computador não é o que guarda o Drive. Nada a fazer.
      if (res.status === 403) return;
      if (!res.ok) throw new Error(`o hub respondeu ${res.status} ao pedir o trabalho do Drive`);
      const work = (await res.json()) as DriveWorkDTO;
      const total = work.store.length + work.fetch.length + work.relocate.length + work.delete.length;
      if (!total) return;
      let done = 0;
      const each = async (label: string, fn: () => Promise<void>) => {
        try {
          await fn();
          done += 1;
        } catch (e) {
          this.opts.logger.warn(`drive: ${label}: ${e instanceof Error ? e.message : String(e)}`);
        }
      };
      // Quem está esperando para abrir um arquivo vem primeiro.
      for (const f of work.fetch) await each(`enviar ${f.key}`, () => this.sendCopy(f));
      for (const f of work.store) await each(`guardar ${f.name}`, () => this.store(f));
      for (const f of work.relocate) await each(`mover ${f.key}`, () => this.relocate(f));
      for (const f of work.delete) await each(`apagar ${f.key}`, () => this.remove(f));
      // Nada andou nesta rodada: para em vez de repetir o mesmo erro sem parar.
      if (!done) return;
    }
  }

  private async store(f: DriveWorkDTO["store"][number]): Promise<void> {
    const root = this.opts.root;
    const dir = path.join(root, ...folderSegments(f.folder, f.attachment));
    await ensureDir(root, dir);
    const res = await this.ok(`/files/${encodeURIComponent(f.id)}/content`);
    if (!res.body) throw new Error("resposta sem conteúdo");
    const part = path.join(dir, `.puxibot-${safeSegment(f.id)}.part`);
    try {
      await pipeline(Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]), createWriteStream(part, { flags: "w", mode: 0o600 }));
      const target = path.join(dir, await freeName(dir, diskName(f.name)));
      await fs.rename(part, target);
      await this.ok(`/files/${encodeURIComponent(f.id)}/stored`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ key: toKey(root, target) }),
      });
      this.opts.logger.info(`drive: guardado ${toKey(root, target)}`);
    } finally {
      await fs.rm(part, { force: true }).catch(() => {});
    }
  }

  private async sendCopy(f: DriveWorkDTO["fetch"][number]): Promise<void> {
    const id = encodeURIComponent(f.id);
    let abs: string;
    try {
      abs = keyPath(this.opts.root, f.key);
      await assertNoLinks(this.opts.root, abs);
    } catch (e) {
      await this.ok(`/files/${id}/missing`, { method: "POST" });
      throw e;
    }
    const st = await lstatOrNull(abs);
    if (!st?.isFile()) {
      await this.ok(`/files/${id}/missing`, { method: "POST" });
      this.opts.logger.warn(`drive: ${f.key} não está mais na pasta`);
      return;
    }
    await this.ok(`/files/${id}/cache`, { method: "PUT", body: await openAsBlob(abs) });
  }

  private async relocate(f: DriveWorkDTO["relocate"][number]): Promise<void> {
    const root = this.opts.root;
    const report = (key: string) =>
      this.ok(`/files/${encodeURIComponent(f.id)}/stored`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ key }) });
    const src = keyPath(root, f.key);
    await assertNoLinks(root, src);
    const st = await lstatOrNull(src);
    // Sumiu da pasta: fica como está (abrir o arquivo vai avisar que ele não existe mais).
    if (!st?.isFile()) return void (await report(f.key));
    const dir = path.join(root, ...folderSegments(f.folder, f.attachment));
    await ensureDir(root, dir);
    const target = path.join(dir, await freeName(dir, diskName(f.name), src));
    if (target !== src) await fs.rename(src, target);
    await report(toKey(root, target));
    if (target !== src) await this.pruneEmptyDirs(path.dirname(src));
  }

  private async remove(f: DriveWorkDTO["delete"][number]): Promise<void> {
    const root = this.opts.root;
    try {
      const abs = keyPath(root, f.key);
      await assertNoLinks(root, abs);
      const st = await lstatOrNull(abs);
      if (st?.isFile()) {
        await fs.rm(abs, { force: true });
        await this.pruneEmptyDirs(path.dirname(abs));
      }
    } catch (e) {
      // Caminho inválido não vai melhorar: avisa e tira da fila mesmo assim.
      if (!(e instanceof DrivePathError)) throw e;
      this.opts.logger.warn(`drive: ${e.message}`);
    }
    await this.ok(`/deletes/${encodeURIComponent(f.id)}/done`, { method: "POST" });
  }

  /** Remove pastas que ficaram vazias, sem nunca remover a raiz. */
  private async pruneEmptyDirs(dir: string): Promise<void> {
    const root = this.opts.root;
    let cur = dir;
    while (cur !== root && cur.startsWith(root + path.sep)) {
      try {
        await fs.rmdir(cur);
      } catch {
        return;
      }
      cur = path.dirname(cur);
    }
  }
}

// ---------- `puxibot drive` ----------
export interface DriveHostStatus {
  isHost: boolean;
  host: { runnerId: string; name: string; online: boolean } | null;
  queued: number;
}

export class DriveNotRegisteredError extends Error {}

export function folderHasFiles(dir: string): boolean {
  try {
    return readdirSync(dir).length > 0;
  } catch {
    return false;
  }
}

function hostUrl(cfg: RunnerConfig, pathname: string): string {
  if (!cfg.hubUrl || !cfg.workspaceId) throw new Error("este computador ainda não está ligado ao time; rode `puxibot login <url-do-hub>` antes");
  return `${cfg.hubUrl.replace(/\/+$/, "")}/api/workspaces/${encodeURIComponent(cfg.workspaceId)}/drive/host${pathname}`;
}

async function hostCall(cfg: RunnerConfig, token: string, pathname: string, method = "GET"): Promise<Response> {
  const res = await fetch(hostUrl(cfg, pathname), { method, headers: { Authorization: `Bearer ${token}` } });
  if (res.ok) return res;
  const body = (await res.json().catch(() => null)) as { error?: { code?: string; message?: string } } | null;
  if (body?.error?.code === "runner_not_registered") throw new DriveNotRegisteredError("o hub ainda não conhece este computador; rode `puxibot start` uma vez e tente de novo");
  throw new Error(body?.error?.message ?? `o hub respondeu ${res.status}`);
}

export async function driveHostStatus(cfg: RunnerConfig, token: string): Promise<DriveHostStatus> {
  return (await (await hostCall(cfg, token, "/status")).json()) as DriveHostStatus;
}

/** Este computador passa a guardar o Drive do time (só o dono do workspace). */
export async function claimDriveHost(cfg: RunnerConfig, token: string): Promise<{ previous: string | null }> {
  return (await (await hostCall(cfg, token, "/claim", "POST")).json()) as { previous: string | null };
}

export async function releaseDriveHost(cfg: RunnerConfig, token: string): Promise<void> {
  await hostCall(cfg, token, "/claim", "DELETE");
}

/** Grava a pasta do Drive no config.json (criada se não existir) e devolve o caminho. */
export function setDriveFolder(input: string): string {
  const wanted = path.resolve(expandHome(input.trim()));
  mkdirSync(wanted, { recursive: true });
  const dir = realOrResolved(wanted);
  if (!statSync(dir).isDirectory()) throw new Error(`não é uma pasta: ${dir}`);
  if (path.parse(dir).root === dir) throw new Error("não dá para usar um disco inteiro como Drive; escolha uma pasta");
  const cfg = loadConfig();
  saveConfig({ ...cfg, drive: { ...cfg.drive, path: dir } });
  return dir;
}
