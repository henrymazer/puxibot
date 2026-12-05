import type { ReactNode } from "react";
import { NavLink, useLocation } from "react-router-dom";
import { LibraryBig, Settings, Users, WifiOff } from "lucide-react";
import { useWorkspace } from "../../store/workspace";
import { paths } from "../../lib/paths";
import { cn } from "../../lib/cn";
import { isAdmin } from "../../lib/actors";
import { AgentAvatar } from "../../components/Avatar";
import { WorkspaceMenu } from "./WorkspaceMenu";
import { NotificationsBell } from "./NotificationsBell";
import { useWsId } from "./hooks";

/** Nome do orquestrador na interface. */
export const ORCHESTRATOR_LABEL = "Puxi";

/** O assistente pessoal de quem está logado: é ele quem faz o papel de orquestrador. */
export function useMyOrchestrator() {
  return useWorkspace((s) => Object.values(s.agents).find((a) => a.isAssistant && a.ownerUserId === s.myUserId));
}

/** A aba Time só existe quando há mais de uma pessoa no workspace. */
export function useHasTeam(): boolean {
  return useWorkspace((s) => Object.keys(s.members).length > 1);
}

/**
 * Navegação principal: o orquestrador, o Time (com mais de uma pessoa), a Biblioteca (wiki e drive)
 * e os Ajustes. Vertical no desktop; no celular vira a barra de baixo.
 */
export function Rail({ bottom = false }: { bottom?: boolean }) {
  const ws = useWsId();
  const { pathname } = useLocation();
  const orchestrator = useMyOrchestrator();
  const hasTeam = useHasTeam();
  const connection = useWorkspace((s) => s.connection);
  const waiting = useWorkspace(
    (s) => Object.values(s.approvals).filter((a) => a.status === "pending" && (a.approverUserId === s.myUserId || isAdmin(s.me?.role))).length,
  );
  const teamUnread = useWorkspace((s) =>
    Object.values(s.channels).reduce((n, c) => n + (c.kind === "channel" || !c.members.some((m) => m.type === "agent") ? c.unread : 0), 0),
  );

  const base = paths.workspace(ws);
  const under = (...areas: string[]) => areas.some((a) => pathname.startsWith(`${base}/${a}`));
  const inTeam = under("time");
  const inLibrary = under("wiki", "drive", "memoria");
  const inSettings = under("config", "rotinas", "uso", "equipe", "parear");
  const inPuxi = !inTeam && !inLibrary && !inSettings;

  const items = (
    <>
      <RailLink to={base} label={ORCHESTRATOR_LABEL} active={inPuxi} badge={waiting} bottom={bottom}>
        {orchestrator ? <AgentAvatar agent={orchestrator} size="sm" showActivity /> : <span className="size-7 rounded-full bg-agent-soft" aria-hidden />}
      </RailLink>
      {hasTeam && (
        <RailLink to={paths.teamChat(ws)} label="Time" active={inTeam} badge={teamUnread} bottom={bottom}>
          <Users className="size-5" aria-hidden />
        </RailLink>
      )}
      <RailLink to={paths.wiki(ws)} label="Biblioteca" active={inLibrary} bottom={bottom}>
        <LibraryBig className="size-5" aria-hidden />
      </RailLink>
    </>
  );
  const settings = (
    <RailLink to={paths.settings(ws)} label="Ajustes" active={inSettings} bottom={bottom}>
      <Settings className="size-5" aria-hidden />
    </RailLink>
  );

  if (bottom) {
    return (
      <nav aria-label="Navegação" className="flex shrink-0 justify-around border-t border-line bg-sidebar pb-[env(safe-area-inset-bottom)] md:hidden">
        {items}
        {settings}
      </nav>
    );
  }
  return (
    <nav aria-label="Navegação" className="flex h-full w-full flex-col items-center gap-1 bg-sidebar py-2 pt-[max(0.5rem,env(safe-area-inset-top))]">
      <WorkspaceMenu compact />
      <span className="my-1 h-px w-8 bg-line" aria-hidden />
      {items}
      <span className="flex-1" />
      {connection !== "online" && (
        <span className="text-warning" role="status" title={connection === "too_many" ? "Desconectado: conexões demais abertas" : "Reconectando ao servidor"}>
          <WifiOff className="size-4" aria-hidden />
          <span className="sr-only">{connection === "too_many" ? "Desconectado" : "Reconectando"}</span>
        </span>
      )}
      <NotificationsBell />
      {settings}
    </nav>
  );
}

function RailLink({ to, label, active, badge, bottom, children }: { to: string; label: string; active: boolean; badge?: number; bottom: boolean; children: ReactNode }) {
  return (
    <NavLink
      to={to}
      aria-current={active ? "page" : undefined}
      className={cn(
        "relative flex flex-col items-center justify-center gap-0.5 rounded-lg text-[11px]",
        bottom ? "h-14 min-w-16 flex-1" : "h-14 w-16",
        active ? "bg-sidebar-active font-medium text-sidebar-active-text" : "text-muted hover:bg-sidebar-hover hover:text-ink",
      )}
    >
      {children}
      {label}
      {!!badge && (
        <span
          className={cn(
            "absolute top-1 flex h-4 min-w-4 items-center justify-center rounded-full bg-new px-1 text-[10px] font-bold text-white dark:text-[#1b1e24]",
            bottom ? "left-1/2 ml-2" : "right-1.5",
          )}
          aria-label={`${badge} esperando`}
        >
          {badge > 9 ? "9+" : badge}
        </span>
      )}
    </NavLink>
  );
}
