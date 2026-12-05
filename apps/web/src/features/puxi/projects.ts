import { create } from "zustand";
import type { ProjectDTO } from "@puxibot/shared";
import { api } from "../../api";

interface ProjectsStore {
  ws: string | null;
  items: ProjectDTO[];
  load: (ws: string) => Promise<void>;
  add: (ws: string, name: string) => Promise<ProjectDTO>;
}

/** Projetos do workspace (páginas da wiki marcadas como projeto), para rotular assuntos e memórias. */
export const useProjects = create<ProjectsStore>((set, get) => ({
  ws: null,
  items: [],
  async load(ws) {
    const items = await api.listProjects(ws);
    set({ ws, items });
  },
  async add(ws, name) {
    const project = await api.createProject(ws, name);
    const rest = (get().ws === ws ? get().items : []).filter((p) => p.id !== project.id);
    set({ ws, items: [...rest, project].sort((a, b) => a.name.localeCompare(b.name, "pt-BR")) });
    return project;
  },
}));

/** Lista de projetos do workspace atual; carrega na primeira vez. */
export function useProjectList(ws: string): ProjectDTO[] {
  const items = useProjects((s) => (s.ws === ws ? s.items : EMPTY));
  return items;
}
const EMPTY: ProjectDTO[] = [];
