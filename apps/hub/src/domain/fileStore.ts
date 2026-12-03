/**
 * Conteúdo de arquivos guardado no próprio banco, em pedaços (`file_chunks`).
 *
 * Usado para anexos pequenos de conversa, para a fila de espera do Drive (arquivo enviado enquanto o
 * computador do Drive não o buscou) e como cópia temporária de um arquivo que está nesse computador.
 * Limites do D1 que moldam isto: 2 MB por linha e, no plano gratuito, 50 consultas por requisição
 * (25 MB em pedaços de 1,5 MB são 17 consultas).
 */
import { first, run } from "../lib/db";
import { HttpError } from "../lib/errors";
import type { AppEnv } from "../env";

export const CHUNK_BYTES = 1_500_000;
const DEFAULT_QUOTA_MB = 200;

/** Quanto conteúdo de arquivo cada workspace pode ter no banco (variável `HUB_FILES_MAX_MB`). */
export function hubFilesQuota(env: AppEnv): number {
  const mb = Number(env.HUB_FILES_MAX_MB);
  return (Number.isFinite(mb) && mb > 0 ? mb : DEFAULT_QUOTA_MB) * 1024 * 1024;
}

async function putChunk(db: D1Database, fileId: string, seq: number, data: Uint8Array): Promise<void> {
  await db.prepare("INSERT INTO file_chunks (file_id, seq, data, created_at) VALUES (?, ?, ?, ?)").bind(fileId, seq, data, Date.now()).run();
}

/** Grava o conteúdo em pedaços e devolve o total de bytes. Passou de `maxBytes`: apaga o que gravou e recusa. */
export async function writeChunks(db: D1Database, fileId: string, body: ReadableStream<Uint8Array>, maxBytes: number): Promise<number> {
  const reader = body.getReader();
  let buf = new Uint8Array(CHUNK_BYTES);
  let fill = 0;
  let seq = 0;
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      let off = 0;
      while (off < value.length) {
        const n = Math.min(value.length - off, CHUNK_BYTES - fill);
        buf.set(value.subarray(off, off + n), fill);
        fill += n;
        off += n;
        total += n;
        if (total > maxBytes) throw new HttpError(413, "file_too_large", "O arquivo passa do limite de tamanho.");
        if (fill === CHUNK_BYTES) {
          await putChunk(db, fileId, seq++, buf);
          buf = new Uint8Array(CHUNK_BYTES);
          fill = 0;
        }
      }
    }
    if (fill > 0) await putChunk(db, fileId, seq, buf.subarray(0, fill));
    return total;
  } catch (err) {
    await deleteChunks(db, fileId);
    throw err;
  }
}

export async function deleteChunks(db: D1Database, fileId: string): Promise<void> {
  await run(db, "DELETE FROM file_chunks WHERE file_id = ?", fileId);
}

/** O D1 devolve BLOB como array de números; em testes pode vir como ArrayBuffer. */
function toBytes(data: unknown): Uint8Array {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  return new Uint8Array(data as number[]);
}

/** Lê os pedaços em ordem, um por vez (não carrega o arquivo inteiro na memória). */
export function chunkStream(db: D1Database, fileId: string): ReadableStream<Uint8Array> {
  let seq = 0;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const row = await db.prepare("SELECT data FROM file_chunks WHERE file_id = ? AND seq = ?").bind(fileId, seq).first<{ data: unknown }>();
      if (!row) {
        controller.close();
        return;
      }
      seq += 1;
      controller.enqueue(toBytes(row.data));
    },
  });
}

/** Bytes de conteúdo que o workspace tem no banco: anexos, fila de espera e cópias temporárias. */
export async function hubBytes(db: D1Database, wsId: string): Promise<number> {
  const row = await first<{ n: number | null }>(
    db,
    "SELECT SUM(size) AS n FROM files WHERE workspace_id = ? AND (storage = 'db' OR cached_at IS NOT NULL)",
    wsId,
  );
  return row?.n ?? 0;
}

/** Apaga cópias temporárias, das mais antigas para as mais novas, até caberem `need` bytes novos. */
export async function makeRoom(env: AppEnv, wsId: string, need: number): Promise<boolean> {
  const db = env.DB;
  const quota = hubFilesQuota(env);
  let used = await hubBytes(db, wsId);
  for (let i = 0; used + need > quota && i < 8; i++) {
    const old = await first<{ id: string; size: number }>(
      db,
      "SELECT id, size FROM files WHERE workspace_id = ? AND storage = 'runner' AND cached_at IS NOT NULL ORDER BY cached_at LIMIT 1",
      wsId,
    );
    if (!old) break;
    await dropCache(db, old.id);
    used -= old.size;
  }
  return used + need <= quota;
}

export async function dropCache(db: D1Database, fileId: string): Promise<void> {
  await run(db, "UPDATE files SET cached_at = NULL WHERE id = ? AND storage = 'runner'", fileId);
  await deleteChunks(db, fileId);
}

/** Limpeza periódica: cópias temporárias antigas e pedaços sem arquivo. */
export async function pruneFileStore(db: D1Database, now = Date.now()): Promise<void> {
  const stale = await db
    .prepare("SELECT id FROM files WHERE storage = 'runner' AND cached_at IS NOT NULL AND cached_at < ? LIMIT 20")
    .bind(now - 6 * 60 * 60_000)
    .all<{ id: string }>();
  for (const f of stale.results) await dropCache(db, f.id);
  // Pedaços com mais de uma hora e sem arquivo: sobras de envio interrompido ou de workspace apagado.
  await db
    .prepare("DELETE FROM file_chunks WHERE created_at < ? AND file_id NOT IN (SELECT id FROM files)")
    .bind(now - 60 * 60_000)
    .run();
}
