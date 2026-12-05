import { useEffect, useState } from "react";
import { Brain } from "lucide-react";
import { useWorkspace } from "../../store/workspace";
import { PageHeader } from "../shell/PageHeader";
import { useWsId } from "../shell/hooks";
import { ORCHESTRATOR_LABEL, useMyOrchestrator } from "../shell/Rail";
import { MemoryList } from "../agents/MemoryTab";
import { useProjectList, useProjects } from "../puxi/projects";

const ALL = "__todas__";
const GENERAL = "__geral__";

/**
 * Memória em duas camadas: a geral entra em todo pedido; a de um projeto entra só nos assuntos com o
 * rótulo dele. Aqui a pessoa vê, corrige e move cada memória entre as duas.
 */
export function MemoryPage() {
  const ws = useWsId();
  const me = useWorkspace((s) => s.me);
  const orchestrator = useMyOrchestrator();
  const projects = useProjectList(ws);
  const [filter, setFilter] = useState(ALL);
  useEffect(() => {
    void useProjects.getState().load(ws).catch(() => undefined);
  }, [ws]);
  const projectFilter = filter === ALL ? undefined : filter === GENERAL ? null : filter;

  return (
    <div className="flex h-full min-w-0 flex-1 flex-col">
      <PageHeader
        title="Memória"
        icon={<Brain className="size-5" />}
        subtitle="O que vale sempre e o que vale só num projeto"
        actions={
          <select aria-label="Mostrar memórias de" value={filter} onChange={(e) => setFilter(e.target.value)} className="h-9 max-w-48 rounded-md border border-line bg-surface px-2 text-sm">
            <option value={ALL}>Todas</option>
            <option value={GENERAL}>Só as gerais</option>
            {projects.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        }
      />
      <div className="tb-scroll min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-3xl flex-col gap-6 px-3 py-5 md:px-5">
          <p className="text-sm text-muted">
            A memória geral entra em todo pedido: guarde nela as escolhas que valem sempre. A de um projeto entra só nos assuntos daquele projeto e, se disser o contrário da geral, é ela que
            vale. Texto longo fica melhor numa página da wiki.
          </p>
          <MemoryList
            agentId={null}
            title="Memória do time"
            description="O que você contou sobre o trabalho. Todos os agentes leem."
            canEdit={!!me}
            lockedReason=""
            projectFilter={projectFilter}
          />
          {orchestrator && (
            <MemoryList
              agentId={orchestrator.id}
              title={`Memória do ${ORCHESTRATOR_LABEL}`}
              description="O que só ele lembra: como você gosta de receber as respostas, por exemplo."
              canEdit
              lockedReason=""
              projectFilter={projectFilter}
            />
          )}
        </div>
      </div>
    </div>
  );
}
