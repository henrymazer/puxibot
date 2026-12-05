import { useEffect, useMemo, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { CalendarClock, Check, ClipboardList, Clock3, Loader2, PlugZap, RotateCcw, Sparkles, TriangleAlert, X } from "lucide-react";
import type { JobDTO, RoutineDTO } from "@puxibot/shared";
import { topicTitle } from "./topics";
import { useProjectList, useProjects } from "./projects";
import { api } from "../../api";
import { useWorkspace } from "../../store/workspace";
import { isJobActive } from "../../realtime/reducer";
import { isAdmin, jobPromptText } from "../../lib/actors";
import { formatDateTime, formatRelative, startOfDay } from "../../lib/format";
import { paths } from "../../lib/paths";
import { cn } from "../../lib/cn";
import { IconButton } from "../../components/ui";
import { toast } from "../../components/toast";
import { useWsId } from "../shell/hooks";
import { ApprovalCard, SecretRequestCard } from "../approvals/ApprovalsPage";
import { DecisionCard } from "../approvals/DecisionCard";
import { mergeJobs, summarizeHome } from "../home/summary";
import { useOnboardingProgress } from "../onboarding/useOnboarding";

const STATUS_NOW: Record<JobDTO["status"], string> = {
  awaiting_approval: "Esperando aprovação para começar",
  queued: "Na fila",
  assigned: "Começando",
  running: "Trabalhando",
  done: "Pronto",
  failed: "Parou com um erro",
  cancelled: "Cancelado",
};

/**
 * Painel de trabalho ao lado da conversa com o orquestrador: o que espera a pessoa, o que cada
 * agente está fazendo agora, o que está agendado e o que ficou pronto hoje.
 */
export function WorkPanel({ onClose, topics }: { onClose?: () => void; topics?: TopicsProps }) {
  const ws = useWsId();
  const liveJobs = useWorkspace((s) => s.jobs);
  const approvals = useWorkspace((s) => s.approvals);
  const runners = useWorkspace((s) => s.runners);
  const agents = useWorkspace((s) => s.agents);
  const myUserId = useWorkspace((s) => s.myUserId);
  const me = useWorkspace((s) => s.me);
  const draft = useWorkspace((s) => (s.setupPlan?.status === "draft" ? s.setupPlan : null));
  const [fetched, setFetched] = useState<JobDTO[]>([]);
  const [routines, setRoutines] = useState<RoutineDTO[]>([]);
  const { progress, stored } = useOnboardingProgress(ws);

  useEffect(() => {
    let alive = true;
    api.listJobs(ws).then((l) => alive && setFetched(l)).catch(() => undefined);
    api.listRoutines(ws).then((l) => alive && setRoutines(l)).catch(() => undefined);
    // Um plano proposto antes de abrir a tela também espera revisão.
    api.getSetupPlan(ws).then((plan) => alive && useWorkspace.setState({ setupPlan: plan })).catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [ws]);

  const jobs = useMemo(() => mergeJobs(fetched, Object.values(liveJobs)), [fetched, liveJobs]);
  const summary = useMemo(
    () =>
      summarizeHome({
        jobs,
        approvals: Object.values(approvals),
        runners: Object.values(runners),
        agents: Object.values(agents),
        myUserId,
        admin: isAdmin(me?.role),
        now: Date.now(),
      }),
    [jobs, approvals, runners, agents, myUserId, me?.role],
  );

  const active = useMemo(() => jobs.filter(isJobActive).sort((a, b) => a.createdAt - b.createdAt), [jobs]);
  const activeIds = new Set(active.map((j) => j.id));
  // Um trabalho pedido por outro agente aparece embaixo de quem pediu.
  const roots = active.filter((j) => !j.parentJobId || !activeIds.has(j.parentJobId));
  const childrenOf = (id: string) => active.filter((j) => j.parentJobId === id);

  const today = startOfDay(Date.now());
  const done = jobs
    .filter((j) => j.status === "done" && (j.finishedAt ?? 0) >= today)
    .sort((a, b) => (b.finishedAt ?? 0) - (a.finishedAt ?? 0))
    .slice(0, 6);
  const scheduled = routines.filter((r) => r.enabled).sort((a, b) => (a.nextRunAt ?? Infinity) - (b.nextRunAt ?? Infinity));
  const needs = summary.approvals.length + summary.failed.length + (summary.runnerWarning ? 1 : 0) + (draft ? 1 : 0);

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {onClose && (
        <div className="flex min-h-14 shrink-0 items-center border-b border-line px-3 pt-[env(safe-area-inset-top)]">
          <h2 className="flex-1 font-semibold">Trabalho</h2>
          <IconButton label="Fechar" onClick={onClose}>
            <X className="size-5" />
          </IconButton>
        </div>
      )}
      <div className="tb-scroll flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto p-4 pb-[max(1rem,env(safe-area-inset-bottom))]">
        {stored && !progress.finished && (
          <Link to={paths.onboarding(ws)} className="flex items-center gap-2 rounded-lg bg-primary-soft px-3 py-2 text-sm font-medium text-primary-text">
            <Sparkles className="size-4" aria-hidden /> Continuar a configuração
          </Link>
        )}
        <Link to={paths.setup(ws)} className="text-sm text-muted underline">
          Contar ao Puxi como você trabalha
        </Link>

        <Section title="Precisa de você" count={needs}>
          {needs === 0 && <Empty>Nada esperando você.</Empty>}
          <ul className="space-y-2">
            {draft && (
              <li className="rounded-lg border border-line bg-surface p-3 text-sm">
                <div className="flex items-center gap-1.5 font-medium">
                  <ClipboardList className="size-4 text-agent" aria-hidden /> Plano para revisar
                </div>
                <p className="mt-1 line-clamp-2 text-muted">{draft.plan.summary}</p>
                <Link to={paths.setup(ws)} className="mt-2 inline-block text-sm font-medium text-primary-text underline">
                  Revisar e criar
                </Link>
              </li>
            )}
            {summary.approvals.map((a) => (
              <li key={a.id}>
                {a.kind === "secret" ? <SecretRequestCard approval={a} /> : a.kind === "decision" ? <DecisionCard approval={a} /> : <ApprovalCard approval={a} onDecided={() => undefined} compact />}
              </li>
            ))}
            {summary.failed.map((j) => (
              <li key={j.id} className="rounded-lg border border-line bg-surface p-3 text-sm">
                <div className="flex items-center gap-1.5 font-medium text-danger">
                  <TriangleAlert className="size-4" aria-hidden /> {agents[j.agentId]?.name ?? "Agente"} parou com um erro
                </div>
                <p className="mt-1 line-clamp-2 text-muted">{j.error ?? jobPromptText(j).text}</p>
                <button
                  type="button"
                  onClick={() => void api.retryJob(ws, j.id).then(() => toast.success("Pedido reenviado.")).catch(toast.error)}
                  className="mt-2 inline-flex items-center gap-1 text-sm font-medium text-primary-text underline"
                >
                  <RotateCcw className="size-3.5" aria-hidden /> Tentar de novo
                </button>
              </li>
            ))}
            {summary.runnerWarning && (
              <li className="rounded-lg border border-line bg-surface p-3 text-sm">
                <div className="flex items-center gap-1.5 font-medium">
                  <PlugZap className="size-4 text-warning" aria-hidden /> Seu computador não está ligado
                </div>
                <p className="mt-1 text-muted">
                  {summary.runnerWarning.waiting > 0
                    ? `${summary.runnerWarning.waiting} ${summary.runnerWarning.waiting === 1 ? "pedido espera" : "pedidos esperam"} por ele.`
                    : "Os agentes só trabalham com ele ligado."}{" "}
                  <Link to={paths.settings(ws, "computadores")} className="underline">
                    {summary.runnerWarning.hasRunner ? "Ver computadores" : "Ligar um computador"}
                  </Link>
                </p>
              </li>
            )}
          </ul>
        </Section>

        {topics && <Topics {...topics} />}

        <Section title="Trabalhando" count={active.length}>
          {active.length === 0 && <Empty>Ninguém trabalhando agora.</Empty>}
          <ul>
            {roots.map((j) => (
              <li key={j.id}>
                <JobRow job={j} />
                {childrenOf(j.id).map((c) => (
                  <div key={c.id} className="ml-5 border-l border-line pl-2">
                    <JobRow job={c} />
                  </div>
                ))}
              </li>
            ))}
          </ul>
        </Section>

        <Section title="Agendado" count={scheduled.length} action={<Link to={paths.routines(ws)}>Rotinas</Link>}>
          {scheduled.length === 0 && <Empty>Nenhuma rotina. Peça uma ao Puxi: "toda segunda às 9h, …".</Empty>}
          <ul>
            {scheduled.map((r) => (
              <li key={r.id} className="flex items-start gap-2 border-t border-line py-2 text-sm first:border-t-0">
                <CalendarClock className="mt-0.5 size-4 shrink-0 text-muted" aria-hidden />
                <div className="min-w-0">
                  <div className="truncate font-medium">{r.name}</div>
                  <div className="text-xs text-muted">{r.nextRunAt ? `Próxima: ${formatDateTime(r.nextRunAt)}` : "Sem próxima execução"}</div>
                </div>
              </li>
            ))}
          </ul>
        </Section>

        <Section title="Pronto hoje" count={done.length}>
          {done.length === 0 && <Empty>Nada concluído hoje ainda.</Empty>}
          <ul>
            {done.map((j) => (
              <li key={j.id} className="flex items-start gap-2 border-t border-line py-2 text-sm first:border-t-0">
                <Check className="mt-0.5 size-4 shrink-0 text-success" aria-hidden />
                <div className="min-w-0">
                  <div className="font-medium">
                    {j.helperRole ?? agents[j.agentId]?.name ?? "Agente"} <span className="font-normal text-subtle">· {formatRelative(j.finishedAt ?? j.createdAt)}</span>
                  </div>
                  {j.channelId ? (
                    <Link to={paths.channel(ws, j.channelId)} className="line-clamp-2 text-muted hover:underline">
                      {jobPromptText(j).text}
                    </Link>
                  ) : (
                    <div className="line-clamp-2 text-muted">{jobPromptText(j).text}</div>
                  )}
                </div>
              </li>
            ))}
          </ul>
        </Section>
      </div>
    </div>
  );
}

export interface TopicsProps {
  channelId: string;
  /** Assunto aberto na conversa; null = assunto novo, ainda sem mensagem. */
  currentId: string | null;
  onSelect: (id: string | null) => void;
}

const TOPICS_PAGE = 8;

/** Assuntos da conversa com o orquestrador, do mais recente para o mais antigo. */
function Topics({ channelId, currentId, onSelect }: TopicsProps) {
  const list = useWorkspace((s) => s.messages[channelId]);
  const jobs = useWorkspace((s) => s.jobs);
  const ws = useWsId();
  const projects = useProjectList(ws);
  const [limit, setLimit] = useState(TOPICS_PAGE);
  const [filter, setFilter] = useState("");
  const name = (id: string | null | undefined) => projects.find((p) => p.id === id)?.name;
  useEffect(() => {
    void useProjects.getState().load(ws).catch(() => undefined);
  }, [ws]);
  const all = [...(list?.items ?? [])].reverse().filter((m) => !filter || m.projectId === filter);
  const busy = new Set(Object.values(jobs).filter((j) => j.channelId === channelId && isJobActive(j)).map((j) => j.threadRootId));
  const more = all.length > limit || !!list?.hasMore;
  const showMore = () => {
    if (all.length <= limit + TOPICS_PAGE && list?.hasMore) void useWorkspace.getState().loadOlder(channelId).catch(toast.error);
    setLimit((n) => n + TOPICS_PAGE);
  };
  return (
    <Section
      title="Assuntos"
      count={0}
      action={
        <button type="button" onClick={() => onSelect(null)} disabled={currentId === null}>
          Novo
        </button>
      }
    >
      {projects.length > 0 && (
        <select aria-label="Filtrar assuntos por projeto" value={filter} onChange={(e) => setFilter(e.target.value)} className="mb-1 h-8 w-full rounded-md border border-line bg-surface px-2 text-xs text-muted">
          <option value="">Todos os projetos</option>
          {projects.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      )}
      {all.length === 0 && <Empty>{filter ? "Nenhum assunto neste projeto." : "Nenhum assunto ainda. O primeiro pedido abre um."}</Empty>}
      <ul>
        {all.slice(0, limit).map((m) => (
          <li key={m.id}>
            <button
              type="button"
              onClick={() => onSelect(m.id)}
              aria-current={m.id === currentId ? "true" : undefined}
              className={cn("flex w-full items-start gap-2 rounded-md px-2 py-1.5 text-left text-sm hover:bg-surface-2", m.id === currentId && "bg-surface-2 font-medium")}
            >
              <span className="min-w-0 flex-1">
                <span className="block truncate">{topicTitle(m)}</span>
                <span className="block text-xs font-normal text-subtle">
                  {name(m.projectId) && <span className="font-medium text-agent">{name(m.projectId)} · </span>}
                  {formatRelative(m.createdAt)}
                  {m.replyCount > 0 && ` · ${m.replyCount} ${m.replyCount === 1 ? "resposta" : "respostas"}`}
                </span>
              </span>
              {busy.has(m.id) && <Loader2 className="mt-0.5 size-4 shrink-0 animate-spin text-agent" aria-label="Trabalhando" />}
            </button>
          </li>
        ))}
      </ul>
      {more && (
        <button type="button" onClick={showMore} className="mt-1 px-2 text-xs text-muted underline">
          Mais antigos
        </button>
      )}
    </Section>
  );
}

/** Uma linha por trabalho: quem, e o que está fazendo agora (último passo reportado). */
function JobRow({ job }: { job: JobDTO }) {
  const ws = useWsId();
  const agent = useWorkspace((s) => s.agents[job.agentId]);
  const last = useWorkspace((s) => s.jobEvents[job.id]?.at(-1));
  const waiting = job.status === "awaiting_approval" || (job.status === "queued" && job.waitingForRunner);
  const now = job.status === "queued" && job.waitingForRunner ? "Esperando um computador ligado" : job.status === "running" && last ? last.summary : STATUS_NOW[job.status];
  return (
    <div className="group flex items-start gap-2 border-t border-line py-2 text-sm">
      {waiting ? <Clock3 className="mt-0.5 size-4 shrink-0 text-new" aria-hidden /> : <Loader2 className="mt-0.5 size-4 shrink-0 animate-spin text-agent" aria-hidden />}
      <div className="min-w-0 flex-1">
        <div className="truncate font-medium">
          {job.helperRole ?? agent?.name ?? "Agente"}
          {job.helperRole ? (
            <span className="font-normal text-subtle"> · ajudante</span>
          ) : (
            agent?.role && <span className="font-normal text-subtle"> · {agent.role}</span>
          )}
        </div>
        <div className={cn("line-clamp-2", waiting ? "text-new" : "text-muted")}>{now}</div>
      </div>
      <button
        type="button"
        onClick={() => void api.cancelJob(ws, job.id).catch(toast.error)}
        className="shrink-0 text-xs text-muted underline opacity-0 group-hover:opacity-100 focus:opacity-100"
      >
        Cancelar
      </button>
    </div>
  );
}

function Section({ title, count, action, children }: { title: string; count: number; action?: ReactNode; children: ReactNode }) {
  return (
    <section>
      <div className="mb-1.5 flex items-baseline gap-2">
        <h3 className="flex-1 text-[11px] font-semibold tracking-wide text-muted uppercase">
          {title}
          {count > 0 && ` · ${count}`}
        </h3>
        {action && <span className="text-xs text-muted underline">{action}</span>}
      </div>
      {children}
    </section>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="text-sm text-subtle">{children}</p>;
}
