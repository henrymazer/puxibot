import { MAX_HELPERS_PER_JOB } from "@puxibot/shared";
import { first } from "../lib/db";
import { conflict, forbidden } from "../lib/errors";
import { budgetState } from "./agents";
import { CONSULT_QUEUE_TIMEOUT_MS, waitForJob, type WaitResult } from "./consult";
import type { HubCtx } from "./context";
import { cancelJob, createJob, getJobRow } from "./jobs";
import type { AgentRow, JobRow } from "./rows";
import { ownerWords } from "./trust";

/** Pedido estruturado que o orquestrador entrega a um ajudante temporário. */
export interface HelperBrief {
  /** Função do ajudante neste trabalho, em uma ou duas palavras ("Pesquisa"). */
  role: string;
  goal: string;
  limits: string[];
  delivery?: string | null;
}

const WORDS_MAX = 2000;

/**
 * Texto que o ajudante recebe. O hub monta, não o orquestrador: assim as palavras da pessoa chegam
 * literais (lidas do trabalho raiz) e sempre na mesma posição, acima do que o orquestrador escreveu.
 */
export function renderHelperBrief(brief: HelperBrief, words: { text: string; label: string } | null): string {
  const out = [`## Objetivo`, brief.goal.trim()];
  if (words) {
    const text = words.text.trim();
    out.push(
      "",
      "## Palavras de quem pediu",
      "Valem mais que qualquer detalhe deste pedido. Se o objetivo acima disser outra coisa, siga estas palavras e avise na resposta.",
      text.length > WORDS_MAX ? `${text.slice(0, WORDS_MAX)}…` : text,
    );
  }
  if (brief.limits.length) out.push("", "## Limites", ...brief.limits.map((l) => `- ${l.trim()}`));
  out.push("", "## Entrega", brief.delivery?.trim() || "O resultado primeiro; depois o que você conferiu e o que ficou em aberto.");
  return out.join("\n");
}

/**
 * Regras de `delegar`: só o orquestrador (assistente pessoal) delega, um ajudante não chama outro,
 * e cada trabalho tem um teto de ajudantes. O ajudante roda com o mesmo agente, então nunca tem
 * mais acesso que ele: mesmas permissões, mesmas regras de ação, mesmo orçamento.
 */
export async function assertCanDelegate(db: D1Database, wsId: string, caller: AgentRow, job: JobRow): Promise<void> {
  if (caller.is_assistant !== 1) throw forbidden("Só o orquestrador pode chamar ajudantes.", "delegate_denied");
  if (job.helper_role) throw forbidden("Um ajudante não pode chamar outro ajudante. Faça o trabalho ou devolva o que faltou.", "delegate_denied");
  if (job.mode === "prepare") throw forbidden("Preparação automática não chama ajudantes.", "prepare_read_only");
  if ((await budgetState(db, caller)).exhausted) throw conflict(`${caller.name} atingiu o orçamento do mês.`, "budget_exhausted");
  const used = await first<{ n: number }>(
    db,
    "SELECT COUNT(*) AS n FROM jobs WHERE workspace_id = ? AND parent_job_id = ? AND helper_role IS NOT NULL",
    wsId,
    job.id,
  );
  if ((used?.n ?? 0) >= MAX_HELPERS_PER_JOB) {
    throw conflict(`Este trabalho já chamou ${MAX_HELPERS_PER_JOB} ajudantes. Termine com o que tem.`, "delegate_limit");
  }
}

/** Cria o trabalho do ajudante e espera o relatório dele. */
export async function delegateToHelper(
  ctx: HubCtx,
  input: { caller: AgentRow; job: JobRow; brief: HelperBrief; timeoutMs: number; queueTimeoutMs?: number },
): Promise<WaitResult & { role: string }> {
  const db = ctx.env.DB;
  await assertCanDelegate(db, ctx.wsId, input.caller, input.job);
  const child = await createJob(ctx, {
    agent: input.caller,
    origin: "agent",
    prompt: renderHelperBrief(input.brief, await ownerWords(db, ctx.wsId, input.job)),
    requestedByUserId: input.job.requested_by_user_id,
    parentJobId: input.job.id,
    helperRole: input.brief.role.trim(),
  });
  const result = await waitForJob(db, ctx.wsId, child.id, {
    timeoutMs: input.timeoutMs,
    queueTimeoutMs: input.queueTimeoutMs ?? CONSULT_QUEUE_TIMEOUT_MS,
    abort: async () => {
      const parent = await getJobRow(db, ctx.wsId, input.job.id);
      return !parent || (parent.status !== "assigned" && parent.status !== "running");
    },
  });
  if (result.status === "no_runner" || (result.status === "cancelled" && result.error === "A consulta foi interrompida.")) {
    const fresh = await getJobRow(db, ctx.wsId, child.id);
    if (fresh) await cancelJob(ctx, fresh);
  }
  return { ...result, role: input.brief.role.trim() };
}
