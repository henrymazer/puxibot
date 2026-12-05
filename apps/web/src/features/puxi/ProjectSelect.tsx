import { useEffect, useState } from "react";
import type { ProjectDTO } from "@puxibot/shared";
import { errorMessage } from "../../api";
import { Button, Field, InlineError, Input, Modal } from "../../components/ui";
import { cn } from "../../lib/cn";
import { useProjectList, useProjects } from "./projects";

const NEW = "__novo__";

/**
 * Seletor de projeto: "Geral" (sem projeto), os projetos que existem e "Novo projeto…", que cria a página
 * do projeto na wiki e já o escolhe.
 */
export function ProjectSelect({
  ws,
  value,
  onChange,
  noneLabel = "Sem projeto",
  disabled,
  label,
  className,
}: {
  ws: string;
  value: string | null;
  onChange: (project: ProjectDTO | null) => void | Promise<void>;
  noneLabel?: string;
  disabled?: boolean;
  label: string;
  className?: string;
}) {
  const projects = useProjectList(ws);
  const [creating, setCreating] = useState(false);
  useEffect(() => {
    void useProjects.getState().load(ws).catch(() => undefined);
  }, [ws]);

  return (
    <>
      <select
        aria-label={label}
        value={value ?? ""}
        disabled={disabled}
        onChange={(e) => {
          if (e.target.value === NEW) setCreating(true);
          else void onChange(projects.find((p) => p.id === e.target.value) ?? null);
        }}
        className={cn("h-9 max-w-44 rounded-md border border-line bg-surface px-2 text-sm", !value && "text-muted", className)}
      >
        <option value="">{noneLabel}</option>
        {projects.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
        <option value={NEW}>Novo projeto…</option>
      </select>
      {creating && (
        <NewProjectDialog
          ws={ws}
          onClose={() => setCreating(false)}
          onCreated={(p) => {
            setCreating(false);
            void onChange(p);
          }}
        />
      )}
    </>
  );
}

function NewProjectDialog({ ws, onClose, onCreated }: { ws: string; onClose: () => void; onCreated: (p: ProjectDTO) => void }) {
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const create = async () => {
    if (!name.trim()) return;
    setBusy(true);
    setError(null);
    try {
      onCreated(await useProjects.getState().add(ws, name.trim()));
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      open
      onClose={onClose}
      size="sm"
      title="Novo projeto"
      description="Um cliente, uma frente de trabalho. Cria uma página na wiki com esse nome para o combinado; o que o Puxi guardar nos assuntos do projeto vale só nele."
      footer={
        <>
          <Button onClick={onClose}>Cancelar</Button>
          <Button variant="primary" disabled={!name.trim()} loading={busy} onClick={() => void create()}>
            Criar projeto
          </Button>
        </>
      }
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          void create();
        }}
      >
        <Field label="Nome do projeto">
          {(id) => <Input id={id} value={name} onChange={(e) => setName(e.target.value)} maxLength={120} autoFocus data-autofocus placeholder="Ex.: Padaria Sol" />}
        </Field>
        <InlineError message={error} />
      </form>
    </Modal>
  );
}
