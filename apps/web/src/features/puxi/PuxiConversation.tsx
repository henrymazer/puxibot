import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { ListChecks, Plus } from "lucide-react";
import type { MessageDTO } from "@puxibot/shared";
import { useWorkspace } from "../../store/workspace";
import { api, errorMessage } from "../../api";
import { toast } from "../../components/toast";
import { useWsId } from "../shell/hooks";
import { ProjectSelect } from "./ProjectSelect";
import { ACTIVITY_LABEL, isAdmin } from "../../lib/actors";
import { AgentAvatar } from "../../components/Avatar";
import { Button, EmptyState, ErrorState, LoadingState } from "../../components/ui";
import { PageHeader } from "../shell/PageHeader";
import { ORCHESTRATOR_LABEL, useMyOrchestrator } from "../shell/Rail";
import { MessageItem } from "../chat/MessageItem";
import { MessageList } from "../chat/MessageList";
import { Composer, composerKey } from "../chat/Composer";
import { PendingJobs, usePendingJobs } from "../chat/PendingJobs";
import { DecisionCard } from "../approvals/DecisionCard";
import { WorkPanel } from "./WorkPanel";
import { topicTitle } from "./topics";

const PARAM = "assunto";
const NEW = "novo";

/**
 * Conversa com o orquestrador, um assunto por vez. Cada mensagem solta na conversa é a raiz de um
 * assunto (uma thread): o hub roda o trabalho e publica a resposta dentro dela, com sessão própria,
 * então uma tarefa nova não carrega o contexto das anteriores. Os outros assuntos ficam no painel.
 */
export function PuxiConversation({ channelId }: { channelId: string }) {
  const ws = useWsId();
  const [params, setParams] = useSearchParams();
  const channel = useWorkspace((s) => s.channels[channelId]);
  const list = useWorkspace((s) => s.messages[channelId]);
  const orchestrator = useMyOrchestrator();
  const waiting = useWorkspace(
    (s) => Object.values(s.approvals).filter((a) => a.status === "pending" && (a.approverUserId === s.myUserId || isAdmin(s.me?.role))).length,
  );
  const [error, setError] = useState<string | null>(null);
  const [panelOpen, setPanelOpen] = useState(false);
  const exists = !!channel;

  useEffect(() => {
    if (!exists) return;
    const st = useWorkspace.getState();
    setError(null);
    st.setActiveChannel(channelId);
    st.loadChannel(channelId).catch((e) => setError(errorMessage(e)));
    void st.loadChannelJobs(channelId);
    return () => useWorkspace.getState().setActiveChannel(null);
  }, [channelId, exists]);

  // Sem escolha na URL, abre o assunto mais recente; "novo" deixa a conversa em branco.
  const wanted = params.get(PARAM);
  const latest = list?.items.at(-1)?.id ?? null;
  const rootId = wanted === NEW ? null : (wanted ?? latest);
  const select = (id: string | null) => {
    setPanelOpen(false);
    setParams((p) => {
      const n = new URLSearchParams(p);
      n.set(PARAM, id ?? NEW);
      return n;
    });
  };

  if (!channel) {
    return (
      <div className="flex h-full flex-col">
        <PageHeader title={ORCHESTRATOR_LABEL} />
        <EmptyState title="Conversa não encontrada" className="mt-16">
          Recarregue a página; se continuar assim, peça a um admin.
        </EmptyState>
      </div>
    );
  }

  const root = rootId ? list?.items.find((m) => m.id === rootId) : undefined;
  const topics = { channelId, currentId: rootId, onSelect: select };

  return (
    <div className="flex h-full min-w-0 flex-1">
      <section className="flex min-w-0 flex-1 flex-col bg-bg" aria-label={`Conversa com ${ORCHESTRATOR_LABEL}`}>
        <PageHeader
          title={ORCHESTRATOR_LABEL}
          icon={orchestrator ? <AgentAvatar agent={orchestrator} size="sm" showActivity /> : undefined}
          subtitle={root ? topicTitle(root) : rootId ? "Assunto" : orchestrator ? (orchestrator.status === "paused" ? "Pausado" : ACTIVITY_LABEL[orchestrator.activity]) : null}
          actions={
            <>
              {root && (
                <ProjectSelect
                  ws={ws}
                  label="Projeto deste assunto"
                  value={root.projectId ?? null}
                  className="max-sm:max-w-28"
                  onChange={(p) =>
                    api
                      .setMessageProject(ws, root.id, p?.id ?? null)
                      .then((m) => useWorkspace.getState().dispatch({ type: "message.updated", message: m && m.id ? m : { ...root, projectId: p?.id ?? null } }))
                      .catch(toast.error)
                  }
                />
              )}
              <Button size="sm" icon={<Plus className="size-4" />} onClick={() => select(null)} disabled={!rootId}>
                <span className="max-sm:hidden">Novo assunto</span>
                <span className="sm:hidden">Novo</span>
              </Button>
              <button
                type="button"
                onClick={() => setPanelOpen(true)}
                aria-label={waiting ? `Trabalho e assuntos, ${waiting} esperando você` : "Trabalho e assuntos"}
                className="relative inline-flex h-10 items-center gap-1.5 rounded-md px-2.5 text-sm text-muted hover:bg-surface-2 hover:text-ink lg:hidden"
              >
                <ListChecks className="size-4.5" aria-hidden />
                {waiting > 0 && <span className="rounded-full bg-new px-1.5 text-[11px] font-bold text-white dark:text-[#1b1e24]">{waiting}</span>}
              </button>
            </>
          }
        />
        {error ? (
          <ErrorState message={error} onRetry={() => void useWorkspace.getState().loadChannel(channelId, true).then(() => setError(null)).catch((e) => setError(errorMessage(e)))} />
        ) : !list?.loaded ? (
          <LoadingState label="Carregando a conversa…" className="flex-1" />
        ) : rootId ? (
          <Topic key={rootId} channelId={channelId} rootId={rootId} root={root} />
        ) : (
          <NewTopic first={list.items.length === 0} />
        )}
        <Composer
          key={rootId ?? NEW}
          channel={channel}
          threadRootId={rootId ?? undefined}
          autoFocus
          placeholder={rootId ? "Continuar este assunto" : `Peça algo ao ${ORCHESTRATOR_LABEL}`}
          onSent={rootId ? undefined : (m) => select(m.id)}
        />
      </section>
      {panelOpen && (
        <aside className="fixed inset-0 z-30 flex min-w-0 flex-col bg-surface lg:hidden" aria-label="Trabalho e assuntos">
          <WorkPanel onClose={() => setPanelOpen(false)} topics={topics} />
        </aside>
      )}
      <aside className="hidden w-[340px] shrink-0 flex-col border-l border-line bg-surface lg:flex" aria-label="Trabalho e assuntos">
        <WorkPanel topics={topics} />
      </aside>
    </div>
  );
}

/** Um assunto aberto: a mensagem que o começou e tudo que veio depois. */
function Topic({ channelId, rootId, root }: { channelId: string; rootId: string; root: MessageDTO | undefined }) {
  const thread = useWorkspace((s) => s.threads[rootId]);
  const older = useWorkspace((s) => s.threadRoots[rootId]);
  const [error, setError] = useState<string | null>(null);
  const pending = usePendingJobs(channelId, rootId);
  // Decisões que os trabalhos deste assunto esperam: aparecem no fim da conversa, onde a pessoa está lendo.
  const approvals = useWorkspace((s) => s.approvals);
  const jobs = useWorkspace((s) => s.jobs);
  const decisions = Object.values(approvals)
    .filter((a) => a.kind === "decision" && a.status === "pending" && !!a.jobId && jobs[a.jobId]?.threadRootId === rootId)
    .sort((a, b) => a.createdAt - b.createdAt);
  const footerKey = `${pending.map((p) => `${p.jobId}:${p.job?.status}:${p.stream?.text.length ?? 0}`).join("|")}#${decisions.map((d) => d.id).join(",")}`;
  const key = composerKey(channelId, rootId);
  const first = root ?? older;

  const load = () => {
    setError(null);
    useWorkspace.getState().loadThread(channelId, rootId).catch((e) => setError(errorMessage(e)));
  };
  useEffect(load, [channelId, rootId]);

  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!thread?.loaded) return <LoadingState className="flex-1" />;
  return (
    <MessageList
      scrollKey={`topic:${rootId}`}
      messages={thread.items}
      hasMore={false}
      composerKey={key}
      header={
        <div className="pt-4">
          {first ? <MessageItem message={first} continuation={false} composerKey={key} /> : <p className="px-4 py-3 text-sm text-muted">A mensagem que abriu este assunto não está mais disponível.</p>}
        </div>
      }
      footer={
        <>
          <PendingJobs items={pending} />
          {decisions.length > 0 && (
            <ul className="mx-auto max-w-2xl space-y-2 px-3 pb-3 md:px-5">
              {decisions.map((d) => (
                <li key={d.id}>
                  <DecisionCard approval={d} />
                </li>
              ))}
            </ul>
          )}
        </>
      }
      footerKey={footerKey}
    />
  );
}

function NewTopic({ first }: { first: boolean }) {
  const orchestrator = useMyOrchestrator();
  return (
    <div className="tb-scroll flex min-h-0 flex-1 flex-col justify-end overflow-y-auto px-3 pb-6 md:px-5">
      {orchestrator && <AgentAvatar agent={orchestrator} size="xl" />}
      <h2 className="mt-3 text-xl font-semibold">{first ? `Este é o ${ORCHESTRATOR_LABEL}` : "Novo assunto"}</h2>
      <p className="mt-1 max-w-prose text-sm text-muted">
        {first ? "Peça o que precisar: ele responde, pergunta o que só você pode decidir ou chama ajudantes para as partes do trabalho. " : ""}
        Cada assunto começa do zero: ele leva as memórias e a biblioteca, mas não a conversa dos outros assuntos. Para continuar algo, abra o assunto no painel ao lado.
      </p>
    </div>
  );
}
