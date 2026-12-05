/**
 * Projetos. Um projeto é uma página da wiki marcada como projeto (`is_project`): a página guarda o texto
 * longo (objetivo, combinados, prazos) e o id dela rotula assuntos e memórias.
 *
 * - Assunto: a mensagem que abre a thread na conversa com o orquestrador leva `project_id`.
 * - Memória: com `project_id`, só entra nos trabalhos de assuntos daquele projeto; sem ele, é geral e
 *   entra em todos.
 */
import type { MessageDTO, ProjectDTO } from "@puxibot/shared";
import { all, first, run } from "../lib/db";
import { badRequest, notFound } from "../lib/errors";
import type { Actor } from "./actor";
import type { HubCtx } from "./context";
import { getMessageRow, publishMessageUpdated } from "./messages";
import type { JobRow, WikiPageRow } from "./rows";
import { createPage, findPageByTitle } from "./wiki";

const toProject = (r: Pick<WikiPageRow, "id" | "title" | "updated_at">): ProjectDTO => ({ id: r.id, name: r.title, updatedAt: r.updated_at });

export async function listProjects(db: D1Database, wsId: string): Promise<ProjectDTO[]> {
  const rows = await all<WikiPageRow>(db, "SELECT * FROM wiki_pages WHERE workspace_id = ? AND is_project = 1 AND deleted_at IS NULL ORDER BY title COLLATE NOCASE", wsId);
  return rows.map(toProject);
}

export async function getProject(db: D1Database, wsId: string, id: string): Promise<ProjectDTO | null> {
  const row = await first<WikiPageRow>(db, "SELECT * FROM wiki_pages WHERE workspace_id = ? AND id = ? AND is_project = 1 AND deleted_at IS NULL", wsId, id);
  return row ? toProject(row) : null;
}

/**
 * Cria o projeto, ou reaproveita a página que já tem esse título (ela passa a ser de projeto; o texto
 * dela não muda).
 */
export async function ensureProject(ctx: HubCtx, actor: Actor, name: string, body?: string): Promise<{ project: ProjectDTO; created: boolean }> {
  const db = ctx.env.DB;
  const title = name.trim();
  if (!title) throw badRequest("Dê um nome ao projeto.");
  const existing = await findPageByTitle(db, ctx.wsId, title);
  if (existing && !existing.is_folder) {
    if (existing.is_project !== 1) await run(db, "UPDATE wiki_pages SET is_project = 1 WHERE workspace_id = ? AND id = ?", ctx.wsId, existing.id);
    return { project: toProject(existing), created: false };
  }
  const page = await createPage(ctx, actor, {
    title,
    body: body?.trim() || `# ${title}\n\n## Objetivo\n\n## Combinados\n\n## Prazos\n`,
    note: "Página do projeto.",
  });
  await run(db, "UPDATE wiki_pages SET is_project = 1 WHERE workspace_id = ? AND id = ?", ctx.wsId, page.id);
  return { project: { id: page.id, name: page.title, updatedAt: page.updatedAt }, created: true };
}

/** Põe (ou tira) o rótulo de projeto de um assunto. Só a mensagem que abre o assunto leva o rótulo. */
export async function setTopicProject(ctx: HubCtx, messageId: string, projectId: string | null): Promise<MessageDTO> {
  const db = ctx.env.DB;
  const row = await getMessageRow(db, ctx.wsId, messageId);
  if (!row || row.deleted_at != null) throw notFound("Assunto não encontrado.");
  if (row.thread_root_id) throw badRequest("O projeto fica na mensagem que abre o assunto.");
  if (projectId && !(await getProject(db, ctx.wsId, projectId))) throw notFound("Projeto não encontrado.");
  await run(db, "UPDATE messages SET project_id = ? WHERE workspace_id = ? AND id = ?", projectId, ctx.wsId, row.id);
  return publishMessageUpdated(ctx, { ...row, project_id: projectId });
}

/**
 * Projeto do assunto em que o trabalho roda. Um ajudante não tem conversa própria: vale o assunto do
 * trabalho que o chamou.
 */
export async function jobProject(db: D1Database, wsId: string, job: Pick<JobRow, "thread_root_id" | "parent_job_id">): Promise<ProjectDTO | null> {
  let cur: Pick<JobRow, "thread_root_id" | "parent_job_id"> | null = job;
  for (let depth = 0; cur && depth < 5; depth++) {
    if (cur.thread_root_id) {
      const root = await getMessageRow(db, wsId, cur.thread_root_id);
      return root?.project_id ? getProject(db, wsId, root.project_id) : null;
    }
    if (!cur.parent_job_id) return null;
    cur = await first<JobRow>(db, "SELECT * FROM jobs WHERE workspace_id = ? AND id = ?", wsId, cur.parent_job_id);
  }
  return null;
}
