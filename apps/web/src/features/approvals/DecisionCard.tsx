import { useId, useState } from "react";
import { Check, CircleHelp } from "lucide-react";
import type { ApprovalDTO } from "@puxibot/shared";
import { api, errorMessage } from "../../api";
import { useWorkspace } from "../../store/workspace";
import { useWsId } from "../shell/hooks";
import { Button, InlineError, Input } from "../../components/ui";
import { formatRelative } from "../../lib/format";
import { isAdmin } from "../../lib/actors";
import { cn } from "../../lib/cn";

/**
 * Decisão com opções: o agente propõe os caminhos (o recomendado vem marcado) e a pessoa escolhe um,
 * escreve outra coisa ou dispensa. Usado no painel, dentro do assunto e na tela de aprovações.
 */
export function DecisionCard({ approval: a, onDecided }: { approval: ApprovalDTO; onDecided?: (a: ApprovalDTO) => void }) {
  const ws = useWsId();
  const agent = useWorkspace((s) => s.agents[a.agentId]);
  const me = useWorkspace((s) => s.me);
  const [other, setOther] = useState("");
  const [busy, setBusy] = useState<number | "other" | "dismiss" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const otherId = useId();
  const d = a.decision;
  const options = d?.options ?? [];
  const pending = a.status === "pending";
  const canDecide = pending && !!me && (a.approverUserId === me.userId || isAdmin(me.role));

  const decide = async (how: number | "other" | "dismiss") => {
    setBusy(how);
    setError(null);
    try {
      const note = how === "other" ? other.trim() : undefined;
      const res = await api.decideApproval(ws, a.id, how === "dismiss" ? "rejected" : "approved", note, undefined, typeof how === "number" ? how : undefined);
      const updated: ApprovalDTO =
        res && res.id
          ? res
          : {
              ...a,
              status: how === "dismiss" ? "rejected" : "approved",
              decidedBy: me?.userId ?? null,
              decidedAt: Date.now(),
              decisionNote: note ?? null,
              decision: d ? { ...d, chosen: typeof how === "number" ? how : null } : d,
            };
      useWorkspace.getState().dispatch({ type: "approval.upserted", approval: updated });
      onDecided?.(updated);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(null);
    }
  };

  return (
    <article className="rounded-lg border border-line bg-surface p-3 text-sm">
      <p className="text-xs text-muted">
        <CircleHelp className="mr-1 inline size-4 align-text-bottom text-agent" aria-hidden />
        <span className="font-medium text-ink">{agent?.name ?? "Agente"}</span> precisa de uma decisão <span className="text-subtle">· {formatRelative(a.createdAt)}</span>
      </p>
      <h3 className="mt-1.5 text-base font-medium break-words">{a.title}</h3>
      {a.details && <p className="mt-1 text-sm break-words whitespace-pre-wrap text-muted">{a.details}</p>}

      <ul className="mt-3 space-y-1.5">
        {options.map((o, i) => {
          const chosen = d?.chosen === i;
          const recommended = d?.recommended === i;
          return (
            <li key={i}>
              <button
                type="button"
                disabled={!canDecide || busy !== null}
                onClick={() => void decide(i)}
                aria-pressed={pending ? undefined : chosen}
                className={cn(
                  "flex w-full items-start gap-2 rounded-md border px-3 py-2 text-left",
                  pending && recommended ? "border-primary bg-primary-soft" : "border-line bg-surface",
                  canDecide && "hover:border-line-strong hover:bg-surface-2",
                  !pending && chosen && "border-success",
                  !pending && !chosen && "opacity-60",
                )}
              >
                <span className="min-w-0 flex-1">
                  <span className="font-medium">{o.title}</span>
                  {pending && recommended && <span className="ml-2 text-xs font-medium text-primary-text">Recomendado</span>}
                  {o.detail && <span className="mt-0.5 block text-muted">{o.detail}</span>}
                </span>
                {chosen && <Check className="mt-0.5 size-4 shrink-0 text-success" aria-label="Escolhida" />}
              </button>
            </li>
          );
        })}
      </ul>

      {canDecide && (
        <form
          className="mt-2 flex items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (other.trim()) void decide("other");
          }}
        >
          <label htmlFor={otherId} className="sr-only">
            Outra resposta
          </label>
          <Input id={otherId} value={other} onChange={(e) => setOther(e.target.value)} placeholder="Outra coisa: escreva aqui" maxLength={1000} className="min-w-0 flex-1" />
          <Button type="submit" size="sm" disabled={!other.trim() || busy !== null} loading={busy === "other"}>
            Enviar
          </Button>
        </form>
      )}
      {canDecide && (
        <button type="button" onClick={() => void decide("dismiss")} disabled={busy !== null} className="mt-2 text-xs text-muted underline">
          Dispensar sem responder
        </button>
      )}
      {pending && !canDecide && <p className="mt-2 text-xs text-muted">Quem decide é quem fez o pedido.</p>}
      {!pending && d?.chosen == null && (
        <p className="mt-2 text-sm text-muted">{a.status === "rejected" ? "Dispensada sem resposta." : `Resposta: ${a.decisionNote ?? ""}`}</p>
      )}
      <InlineError message={error} />
    </article>
  );
}
