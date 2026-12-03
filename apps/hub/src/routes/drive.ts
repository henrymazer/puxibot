import { Hono, type Context } from "hono";
import { z } from "zod";
import { first } from "../lib/db";
import { forbidden, notFound } from "../lib/errors";
import { readBody } from "../lib/validate";
import type { WsEnv } from "../http/types";
import { ackDelete, claimDrive, driveRunnerId, driveStatus, driveWork, markMissing, markStored, receiveCache, releaseDrive } from "../domain/drive";
import { chunkStream } from "../domain/fileStore";
import type { FileRow, RunnerRow } from "../domain/rows";

/**
 * /api/workspaces/:ws/drive
 *
 * `/drive/status` é da interface. `/drive/host/*` é do runner que guarda o Drive: só aceita token de
 * runner, e (fora `claim`) só o do runner registrado como computador do Drive.
 */
export const driveRoutes = new Hono<WsEnv>();

driveRoutes.get("/drive/status", async (c) => c.json(await driveStatus(c.get("hub"))));

async function callerRunner(c: Context<WsEnv>): Promise<RunnerRow> {
  const auth = c.get("auth");
  if (auth?.kind !== "token" || auth.tokenKind !== "runner") throw forbidden("Esta rota é só para o runner.", "runner_token_required");
  const runner = await first<RunnerRow>(c.env.DB, "SELECT * FROM runners WHERE workspace_id = ? AND token_id = ?", c.get("wsId"), auth.tokenId);
  if (!runner) throw forbidden("Runner não registrado. Rode `puxibot start` uma vez antes.", "runner_not_registered");
  return runner;
}

async function hostRunner(c: Context<WsEnv>): Promise<RunnerRow> {
  const runner = await callerRunner(c);
  if ((await driveRunnerId(c.env.DB, c.get("wsId"))) !== runner.id) {
    throw forbidden("Este computador não é o que guarda o Drive do time.", "not_drive_host");
  }
  return runner;
}

driveRoutes.get("/drive/host/status", async (c) => {
  const runner = await callerRunner(c);
  const status = await driveStatus(c.get("hub"));
  return c.json({ ...status, isHost: status.host?.runnerId === runner.id });
});

driveRoutes.post("/drive/host/claim", async (c) => {
  const runner = await callerRunner(c);
  return c.json(await claimDrive(c.env.DB, c.get("wsId"), runner));
});

driveRoutes.delete("/drive/host/claim", async (c) => {
  const runner = await callerRunner(c);
  await releaseDrive(c.env.DB, c.get("wsId"), runner.id);
  return c.body(null, 204);
});

driveRoutes.get("/drive/host/work", async (c) => {
  await hostRunner(c);
  return c.json(await driveWork(c.env.DB, c.get("wsId")));
});

/** Conteúdo de um arquivo da fila de espera, para o computador guardar. */
driveRoutes.get("/drive/host/files/:id/content", async (c) => {
  await hostRunner(c);
  const file = await first<FileRow>(c.env.DB, "SELECT * FROM files WHERE workspace_id = ? AND id = ?", c.get("wsId"), c.req.param("id"));
  if (!file || file.storage !== "db") throw notFound("Arquivo não encontrado na fila de espera.");
  return new Response(chunkStream(c.env.DB, file.id), {
    headers: { "Content-Type": "application/octet-stream", "Content-Length": String(file.size), "Cache-Control": "no-store" },
  });
});

const storedSchema = z.object({ key: z.string().min(1).max(600) });

/** O computador guardou (ou moveu) o arquivo neste caminho relativo da pasta do Drive. */
driveRoutes.post("/drive/host/files/:id/stored", async (c) => {
  await hostRunner(c);
  const body = await readBody(c, storedSchema);
  await markStored(c.env.DB, c.get("wsId"), c.req.param("id"), body.key);
  return c.body(null, 204);
});

/** Cópia temporária de um arquivo que alguém quer abrir (corpo: o conteúdo). */
driveRoutes.put("/drive/host/files/:id/cache", async (c) => {
  await hostRunner(c);
  await receiveCache(c.get("hub"), c.req.param("id"), c.req.raw);
  return c.body(null, 204);
});

driveRoutes.post("/drive/host/files/:id/missing", async (c) => {
  await hostRunner(c);
  await markMissing(c.get("hub"), c.req.param("id"));
  return c.body(null, 204);
});

driveRoutes.post("/drive/host/deletes/:id/done", async (c) => {
  await hostRunner(c);
  await ackDelete(c.env.DB, c.get("wsId"), c.req.param("id"));
  return c.body(null, 204);
});
