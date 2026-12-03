/**
 * Drive no computador do dono do time.
 *
 * O conteúdo dos arquivos do Drive não fica na Cloudflare: um runner do dono do workspace (o
 * "computador do Drive") guarda tudo numa pasta. O hub só conhece os metadados e conversa com esse
 * runner por uma fila de trabalho (`driveWork`): guardar um arquivo novo, mandar a cópia de um
 * arquivo que alguém quer abrir, renomear e apagar. Os bytes trafegam por HTTP, com o token do runner.
 */
import type { DriveStatusDTO, DriveWorkDTO } from "@puxibot/shared";
import type { AppEnv } from "../env";
import { all, first, newId, run } from "../lib/db";
import { conflict, forbidden, HttpError, notFound } from "../lib/errors";
import type { HubCtx } from "./context";
import { deleteChunks, hubBytes, hubFilesQuota, makeRoom, writeChunks } from "./fileStore";
import type { FileRow, RunnerRow } from "./rows";

/** Anexo de conversa até este tamanho fica no banco do hub; maior vai para o computador do Drive. */
export const ATTACHMENT_HUB_MAX_BYTES = 5 * 1024 * 1024;
/** Quanto tempo quem abre um arquivo espera o computador do Drive mandar a cópia. */
export const DRIVE_FETCH_TIMEOUT_MS = 25_000;
const FETCH_REQUEST_TTL_MS = 60_000;
const WORK_BATCH = 20;

export async function driveRunnerId(db: D1Database, wsId: string): Promise<string | null> {
  const row = await first<{ drive_runner_id: string | null }>(db, "SELECT drive_runner_id FROM workspaces WHERE id = ?", wsId);
  return row?.drive_runner_id ?? null;
}

async function isOwner(db: D1Database, wsId: string, userId: string): Promise<boolean> {
  const m = await first<{ role: string }>(db, "SELECT role FROM members WHERE workspace_id = ? AND user_id = ?", wsId, userId);
  return m?.role === "owner";
}

/** No `hello`: o primeiro runner do dono do time que se oferece vira o computador do Drive. */
export async function claimDriveIfFree(db: D1Database, wsId: string, runnerId: string, userId: string): Promise<void> {
  if ((await driveRunnerId(db, wsId)) != null) return;
  if (!(await isOwner(db, wsId, userId))) return;
  await run(db, "UPDATE workspaces SET drive_runner_id = ? WHERE id = ? AND drive_runner_id IS NULL", runnerId, wsId);
}

/** `puxibot drive ativar`: este runner passa a ser o computador do Drive (só o dono do time). */
export async function claimDrive(db: D1Database, wsId: string, runner: RunnerRow): Promise<{ previous: string | null }> {
  if (!(await isOwner(db, wsId, runner.user_id))) {
    throw forbidden("Só um computador do dono do time pode guardar o Drive.", "drive_owner_only");
  }
  const previous = await driveRunnerId(db, wsId);
  await run(db, "UPDATE workspaces SET drive_runner_id = ? WHERE id = ?", runner.id, wsId);
  return { previous: previous && previous !== runner.id ? previous : null };
}

export async function releaseDrive(db: D1Database, wsId: string, runnerId: string): Promise<void> {
  await run(db, "UPDATE workspaces SET drive_runner_id = NULL WHERE id = ? AND drive_runner_id = ?", wsId, runnerId);
}

export async function driveHost(ctx: HubCtx): Promise<{ runnerId: string; name: string; online: boolean } | null> {
  const id = await driveRunnerId(ctx.env.DB, ctx.wsId);
  if (!id) return null;
  const runner = await first<RunnerRow>(ctx.env.DB, "SELECT * FROM runners WHERE workspace_id = ? AND id = ?", ctx.wsId, id);
  if (!runner) {
    // O runner foi removido: o Drive fica sem computador até outro assumir.
    await releaseDrive(ctx.env.DB, ctx.wsId, id);
    return null;
  }
  const presence = await ctx.rt.presence();
  return { runnerId: id, name: runner.name, online: presence.runners.some((r) => r.runnerId === id) };
}

export async function driveStatus(ctx: HubCtx): Promise<DriveStatusDTO> {
  const db = ctx.env.DB;
  const queued = await first<{ n: number }>(db, "SELECT COUNT(*) AS n FROM files WHERE workspace_id = ? AND storage = 'db' AND sync = 'store'", ctx.wsId);
  return {
    host: await driveHost(ctx),
    queued: queued?.n ?? 0,
    hubBytes: await hubBytes(db, ctx.wsId),
    hubQuotaBytes: hubFilesQuota(ctx.env),
    attachmentHubMaxBytes: ATTACHMENT_HUB_MAX_BYTES,
  };
}

/** Avisa o computador do Drive, se estiver ligado. */
export async function pokeDrive(ctx: HubCtx): Promise<void> {
  const id = await driveRunnerId(ctx.env.DB, ctx.wsId);
  if (id) await ctx.rt.drivePoke(id);
}

// ---------- Fila de trabalho do computador do Drive ----------
export async function driveWork(db: D1Database, wsId: string, now = Date.now()): Promise<DriveWorkDTO> {
  const store = await all<FileRow>(db, "SELECT * FROM files WHERE workspace_id = ? AND storage = 'db' AND sync = 'store' ORDER BY created_at LIMIT ?", wsId, WORK_BATCH);
  const fetch = await all<FileRow>(
    db,
    "SELECT * FROM files WHERE workspace_id = ? AND storage = 'runner' AND cached_at IS NULL AND fetch_at IS NOT NULL AND fetch_at > ? ORDER BY fetch_at LIMIT ?",
    wsId,
    now - FETCH_REQUEST_TTL_MS,
    WORK_BATCH,
  );
  const relocate = await all<FileRow>(db, "SELECT * FROM files WHERE workspace_id = ? AND storage = 'runner' AND sync = 'relocate' LIMIT ?", wsId, WORK_BATCH);
  const del = await all<{ id: string; storage_key: string }>(db, "SELECT id, storage_key FROM drive_deletes WHERE workspace_id = ? ORDER BY created_at LIMIT ?", wsId, WORK_BATCH);
  return {
    store: store.map((f) => ({ id: f.id, name: f.name, folder: f.folder, size: f.size, attachment: f.in_drive === 0 })),
    fetch: fetch.map((f) => ({ id: f.id, key: f.storage_key })),
    relocate: relocate.map((f) => ({ id: f.id, key: f.storage_key, name: f.name, folder: f.folder, attachment: f.in_drive === 0 })),
    delete: del.map((d) => ({ id: d.id, key: d.storage_key })),
  };
}

/** Caminho relativo que o runner informa: sem voltar pastas, sem barra inicial, tamanho razoável. */
export function cleanStorageKey(raw: unknown): string {
  const key = typeof raw === "string" ? raw.replace(/\\/g, "/").trim() : "";
  const parts = key.split("/");
  if (!key || key.length > 600 || key.startsWith("/") || parts.some((p) => p === "" || p === "." || p === "..")) {
    throw new HttpError(400, "bad_request", "Caminho do arquivo inválido.");
  }
  return key;
}

async function hostFile(db: D1Database, wsId: string, id: string): Promise<FileRow> {
  const file = await first<FileRow>(db, "SELECT * FROM files WHERE workspace_id = ? AND id = ?", wsId, id);
  if (!file) throw notFound("Arquivo não encontrado.");
  return file;
}

/** O computador guardou o arquivo (ou o moveu): o conteúdo sai do banco do hub. */
export async function markStored(db: D1Database, wsId: string, id: string, rawKey: unknown): Promise<void> {
  const key = cleanStorageKey(rawKey);
  const file = await hostFile(db, wsId, id);
  if (file.storage === "runner") {
    // Renomeado/movido. Se o nome mudou de novo no meio do caminho, o pedido continua valendo.
    await run(db, "UPDATE files SET storage_key = ?, sync = NULL WHERE workspace_id = ? AND id = ? AND sync = 'relocate'", key, wsId, id);
    return;
  }
  if (file.storage !== "db" || file.sync !== "store") throw conflict("Este arquivo não está esperando o computador do Drive.");
  await run(db, "UPDATE files SET storage = 'runner', storage_key = ?, sync = NULL, cached_at = NULL, fetch_at = NULL WHERE workspace_id = ? AND id = ?", key, wsId, id);
  await deleteChunks(db, id);
}

/** O computador mandou a cópia de um arquivo que alguém quer abrir. */
export async function receiveCache(ctx: HubCtx, id: string, req: Request): Promise<void> {
  const db = ctx.env.DB;
  const file = await hostFile(db, ctx.wsId, id);
  if (file.storage !== "runner") throw conflict("Este arquivo não está no computador do Drive.");
  if (!req.body) throw new HttpError(400, "bad_request", "Envie o conteúdo do arquivo no corpo.");
  await deleteChunks(db, id);
  await run(db, "UPDATE files SET cached_at = NULL WHERE id = ?", id);
  if (!(await makeRoom(ctx.env, ctx.wsId, file.size))) {
    await ctx.rt.driveSettle(id, "missing");
    throw new HttpError(507, "hub_storage_full", "O hub está sem espaço para a cópia temporária.");
  }
  const total = await writeChunks(db, id, req.body as ReadableStream<Uint8Array>, 64 * 1024 * 1024);
  // O arquivo pode ter sido editado direto na pasta: o tamanho que vale é o que chegou.
  await run(db, "UPDATE files SET cached_at = ?, fetch_at = NULL, size = ? WHERE workspace_id = ? AND id = ?", Date.now(), total, ctx.wsId, id);
  await ctx.rt.driveSettle(id, "ready");
}

/** O arquivo não está mais na pasta do computador. */
export async function markMissing(ctx: HubCtx, id: string): Promise<void> {
  await run(ctx.env.DB, "UPDATE files SET fetch_at = NULL WHERE workspace_id = ? AND id = ?", ctx.wsId, id);
  await ctx.rt.driveSettle(id, "missing");
}

export async function ackDelete(db: D1Database, wsId: string, id: string): Promise<void> {
  await run(db, "DELETE FROM drive_deletes WHERE workspace_id = ? AND id = ?", wsId, id);
}

export async function queueDiskDelete(db: D1Database, wsId: string, key: string): Promise<void> {
  await run(db, "INSERT INTO drive_deletes (id, workspace_id, storage_key, created_at) VALUES (?, ?, ?, ?)", newId(), wsId, key, Date.now());
}

// ---------- Instalações antigas (R2) ----------
/**
 * Traz para o desenho novo os arquivos que ainda estão no R2, um pouco por vez (chamado pelo cron).
 * Só roda se o binding `FILES` ainda existir. Não apaga nada do R2: o bucket fica como cópia até
 * quem administra a conta removê-lo.
 */
export async function migrateLegacyFiles(env: AppEnv, budgetBytes = 20 * 1024 * 1024): Promise<number> {
  const bucket = env.FILES;
  if (!bucket) return 0;
  const db = env.DB;
  const rows = await all<FileRow>(db, "SELECT * FROM files WHERE storage = 'r2' ORDER BY size LIMIT 10");
  let moved = 0;
  let spent = 0;
  for (const f of rows) {
    if (spent + f.size > budgetBytes && moved > 0) break;
    if (!(await makeRoom(env, f.workspace_id, f.size))) continue;
    const obj = await bucket.get(f.storage_key);
    if (!obj) {
      // O objeto sumiu do bucket: vira um arquivo sem conteúdo, em vez de tentar para sempre.
      await run(db, "UPDATE files SET storage = 'runner', storage_key = '', sync = NULL WHERE id = ?", f.id);
      continue;
    }
    await deleteChunks(db, f.id);
    await writeChunks(db, f.id, obj.body as ReadableStream<Uint8Array>, 64 * 1024 * 1024);
    const toComputer = f.in_drive === 1 || f.size > ATTACHMENT_HUB_MAX_BYTES;
    await run(db, "UPDATE files SET storage = 'db', sync = ? WHERE id = ? AND storage = 'r2'", toComputer ? "store" : null, f.id);
    spent += f.size;
    moved += 1;
  }
  return moved;
}
