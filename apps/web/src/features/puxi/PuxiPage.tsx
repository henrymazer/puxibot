import { useEffect, useState } from "react";
import { Navigate } from "react-router-dom";
import { useWorkspace } from "../../store/workspace";
import { errorMessage } from "../../api";
import { paths } from "../../lib/paths";
import { EmptyState, ErrorState, LoadingState } from "../../components/ui";
import { PageHeader } from "../shell/PageHeader";
import { useHasTeam, useMyOrchestrator, ORCHESTRATOR_LABEL } from "../shell/Rail";
import { useWsId } from "../shell/hooks";
import { PuxiConversation } from "./PuxiConversation";

/** Tela principal: a conversa com o orquestrador (um assunto por vez) e, ao lado, o painel de trabalho. */
export function PuxiPage() {
  const orchestrator = useMyOrchestrator();
  const [channelId, setChannelId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const agentId = orchestrator?.id;

  useEffect(() => {
    if (!agentId) return;
    let alive = true;
    setError(null);
    useWorkspace
      .getState()
      .openDm({ type: "agent", id: agentId })
      .then((ch) => alive && setChannelId(ch.id))
      .catch((e) => alive && setError(errorMessage(e)));
    return () => {
      alive = false;
    };
  }, [agentId]);

  if (!orchestrator) {
    return (
      <div className="flex h-full flex-col">
        <PageHeader title={ORCHESTRATOR_LABEL} />
        <EmptyState title="Seu orquestrador ainda não existe" className="mt-16">
          Ele é criado junto com a sua conta neste workspace. Recarregue a página; se continuar assim, peça a um admin.
        </EmptyState>
      </div>
    );
  }
  if (error) return <ErrorState message={error} className="mt-24" />;
  if (!channelId) return <LoadingState label={`Abrindo a conversa com ${ORCHESTRATOR_LABEL}…`} className="h-full" />;
  return <PuxiConversation channelId={channelId} />;
}

/**
 * Aba Time: a conversa entre as pessoas, no lugar dos canais. Abre a última conversa de time
 * visitada (ou a geral); as outras ficam no seletor do cabeçalho.
 */
export function TeamChatPage() {
  const ws = useWsId();
  const hasTeam = useHasTeam();
  const channels = useWorkspace((s) => s.channels);
  const list = Object.values(channels)
    .filter((c) => c.kind === "channel")
    .sort((a, b) => (a.name === "general" ? -1 : b.name === "general" ? 1 : (a.name ?? "").localeCompare(b.name ?? "", "pt-BR")));
  if (!hasTeam) return <Navigate to={paths.workspace(ws)} replace />;
  if (list.length === 0) {
    return (
      <div className="flex h-full flex-col">
        <PageHeader title="Time" />
        <EmptyState title="Nenhuma conversa de time" className="mt-16">
          Você não participa de nenhuma conversa do time ainda.
        </EmptyState>
      </div>
    );
  }
  let last: string | null = null;
  try {
    last = localStorage.getItem(`tb-last-team:${ws}`);
  } catch {
    /* ignore */
  }
  const target = list.find((c) => c.id === last) ?? list[0]!;
  return <Navigate to={paths.teamChannel(ws, target.id)} replace />;
}
