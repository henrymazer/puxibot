import { describe, expect, it } from "vitest";
import type { ApprovalDTO, HubToRunner, MemoryDTO, MessageDTO, ProjectDTO, SetupPlanDTO } from "@puxibot/shared";
import { bootstrap, createWorkspace, runningJob, signup, tokenReq } from "./helpers";

type Assign = Extract<HubToRunner, { type: "job.assign" }>;

async function setup() {
  const owner = await signup("Renato Lima");
  const ws = await createWorkspace(owner);
  const puxi = (await bootstrap(owner, ws.id)).agents.find((a) => a.isAssistant)!;
  return { owner, ws, puxi, base: `/api/workspaces/${ws.id}` };
}

describe("projetos: rótulo no assunto e memória de projeto", () => {
  it("o assunto com rótulo leva o projeto e as memórias dele; os outros só levam as gerais", async () => {
    const { owner, ws, puxi, base } = await setup();
    const project = (await owner.post<ProjectDTO>(`${base}/projects`, { name: "Padaria Sol" })).body;
    expect(project.name).toBe("Padaria Sol");
    // Criar de novo reaproveita a página.
    expect((await owner.post<ProjectDTO>(`${base}/projects`, { name: "padaria sol" })).body.id).toBe(project.id);
    expect((await owner.get<{ items: ProjectDTO[] }>(`${base}/projects`)).body.items.map((p) => p.id)).toEqual([project.id]);

    const general = (await owner.post<MemoryDTO>(`${base}/memories`, { content: "Relatórios sempre em PDF." })).body;
    expect(general.projectId).toBeNull();

    const first = await runningJob(owner, ws.id, puxi.id, "O dono da Padaria Sol quer o relatório em planilha.");
    const root = first.assignment.threadRootId!;
    expect(first.assignment.project).toBeNull();
    // O rótulo só vai na mensagem que abre o assunto, e o projeto precisa existir.
    expect((await owner.req("PATCH", `${base}/messages/${root}`, { projectId: "nao-existe" })).status).toBe(404);
    const labeled = await owner.req<MessageDTO>("PATCH", `${base}/messages/${root}`, { projectId: project.id });
    expect(labeled.body.projectId).toBe(project.id);

    // Dentro do assunto do projeto, o que o agente guarda fica no projeto; `general` guarda para tudo.
    const inProject = await tokenReq<MemoryDTO>(first.token, "POST", "/api/tool/memories", {
      scope: "team",
      content: "Padaria Sol: relatório em planilha.",
      quote: "quer o relatório em planilha",
    });
    expect(inProject.body.projectId).toBe(project.id);
    const forAll = await tokenReq<MemoryDTO>(first.token, "POST", "/api/tool/memories", { scope: "team", content: "Clientes preferem resposta curta.", general: true });
    expect(forAll.body.projectId).toBeNull();
    first.sock.send({ type: "job.done", jobId: first.jobId, text: "Anotado.", inputTokens: 1, outputTokens: 1, model: "haiku" });

    const before = first.sock.received.length;
    await owner.post(`${base}/channels/${first.dmId}/messages`, { body: "Monte o relatório deste mês.", threadRootId: root });
    const again = (await first.sock.waitFor<Assign>((m) => m.type === "job.assign" && first.sock.received.indexOf(m) >= before)).assignment;
    expect(again.project).toEqual({ id: project.id, name: "Padaria Sol" });
    expect(again.memories.filter((m) => m.project).map((m) => m.content)).toEqual(["Padaria Sol: relatório em planilha."]);
    expect(again.memories.map((m) => m.content)).toEqual(expect.arrayContaining(["Relatórios sempre em PDF.", "Clientes preferem resposta curta."]));
    first.sock.send({ type: "job.accepted", jobId: again.jobId, cli: "claude", model: "haiku" });
    first.sock.send({ type: "job.done", jobId: again.jobId, text: "Pronto.", inputTokens: 1, outputTokens: 1, model: "haiku" });

    const other = await runningJob(owner, ws.id, puxi.id, "Resuma os e-mails de hoje", first);
    expect(other.assignment.project).toBeNull();
    expect(other.assignment.memories.map((m) => m.content)).not.toContain("Padaria Sol: relatório em planilha.");
    expect(other.assignment.memories.map((m) => m.content)).toContain("Relatórios sempre em PDF.");

    // A pessoa move uma memória entre geral e projeto.
    const moved = await owner.req<MemoryDTO>("PATCH", `${base}/memories/${general.id}`, { projectId: project.id });
    expect(moved.body).toMatchObject({ projectId: project.id, content: "Relatórios sempre em PDF." });
    expect((await owner.req<MemoryDTO>("PATCH", `${base}/memories/${general.id}`, { projectId: null })).body.projectId).toBeNull();
  });

  it("o plano de um projeto cria a página, guarda as memórias no projeto e rotula o assunto", async () => {
    const { owner, ws, puxi, base } = await setup();
    const job = await runningJob(owner, ws.id, puxi.id, "Vou começar um projeto com a Padaria Sol.");
    const proposed = await tokenReq<{ planId: string }>(job.token, "POST", "/api/tool/setup/plan", {
      summary: "Relatório mensal de vendas para a Padaria Sol.",
      project: "Padaria Sol",
      memories: ["A Padaria Sol paga no dia 10."],
    });
    expect(proposed.status).toBe(200);
    const applied = (await owner.post<SetupPlanDTO>(`${base}/setup/plans/${proposed.body.planId}/apply`)).body;
    expect(applied.result!.created).toMatchObject({ project: "Padaria Sol", memories: 1 });
    const [project] = (await owner.get<{ items: ProjectDTO[] }>(`${base}/projects`)).body.items;
    expect(project!.name).toBe("Padaria Sol");
    const memories = (await owner.get<{ items: MemoryDTO[] }>(`${base}/memories`)).body.items;
    expect(memories.find((m) => m.content === "A Padaria Sol paga no dia 10.")!.projectId).toBe(project!.id);
    const top = (await owner.get<{ items: MessageDTO[] }>(`${base}/channels/${job.dmId}/messages`)).body.items;
    expect(top[0]!.projectId).toBe(project!.id);
  });
});

describe("decisão com opções", () => {
  const ask = { question: "Como sigo com a proposta?", context: "1. Pesquisa\n2. Redação", options: [{ title: "Seguir com o plano" }, { title: "Só rascunhar", detail: "Não envio nada." }], recommended: 0 };

  it("o agente propõe, a pessoa escolhe uma opção e o agente lê a escolha", async () => {
    const { owner, ws, puxi, base } = await setup();
    const job = await runningJob(owner, ws.id, puxi.id, "Prepare e envie a proposta da Padaria Sol");
    expect((await tokenReq(job.token, "POST", "/api/tool/decisions", { ...ask, recommended: 5 })).status).toBe(400);
    expect((await tokenReq(job.token, "POST", "/api/tool/decisions", { ...ask, options: [ask.options[0]] })).status).toBe(400);
    const created = await tokenReq<ApprovalDTO>(job.token, "POST", "/api/tool/decisions", ask);
    expect(created.status).toBe(201);
    expect(created.body).toMatchObject({ kind: "decision", status: "pending", approverUserId: owner.userId, decision: { recommended: 0, chosen: null } });
    expect(created.body.decision!.options.map((o) => o.title)).toEqual(["Seguir com o plano", "Só rascunhar"]);

    expect((await owner.post(`${base}/approvals/${created.body.id}/decide`, { decision: "approved" })).status).toBe(400);
    expect((await owner.post(`${base}/approvals/${created.body.id}/decide`, { decision: "approved", option: 7 })).status).toBe(400);
    const decided = await owner.post<ApprovalDTO>(`${base}/approvals/${created.body.id}/decide`, { decision: "approved", option: 1 });
    expect(decided.body).toMatchObject({ status: "approved", decision: { chosen: 1 } });
    const seen = await tokenReq<ApprovalDTO>(job.token, "GET", `/api/tool/approvals/${created.body.id}`);
    expect(seen.body).toMatchObject({ status: "approved", decision: { chosen: 1 } });
    expect((await owner.post(`${base}/approvals/${created.body.id}/decide`, { decision: "approved", option: 0 })).status).toBe(409);
  });

  it("a pessoa pode responder outra coisa; ajudante não pede decisão", async () => {
    const { owner, ws, puxi, base } = await setup();
    const job = await runningJob(owner, ws.id, puxi.id, "Prepare a proposta");
    const created = await tokenReq<ApprovalDTO>(job.token, "POST", "/api/tool/decisions", ask);
    const decided = await owner.post<ApprovalDTO>(`${base}/approvals/${created.body.id}/decide`, { decision: "approved", note: "Espere até segunda." });
    expect(decided.body).toMatchObject({ status: "approved", decisionNote: "Espere até segunda.", decision: { chosen: null } });

    const before = job.sock.received.length;
    const pending = tokenReq(job.token, "POST", "/api/tool/delegate", { role: "Pesquisa", goal: "Levante os pedidos.", timeoutMs: 6000, queueTimeoutMs: 5000 });
    const helper = (await job.sock.waitFor<Assign>((m) => m.type === "job.assign" && job.sock.received.indexOf(m) >= before)).assignment;
    job.sock.send({ type: "job.accepted", jobId: helper.jobId, cli: "claude", model: "haiku" });
    const denied = await tokenReq<{ error: { code: string } }>(helper.jobToken, "POST", "/api/tool/decisions", ask);
    expect(denied.status).toBe(403);
    expect(denied.body.error.code).toBe("decision_denied");
    job.sock.send({ type: "job.done", jobId: helper.jobId, text: "Feito.", inputTokens: 1, outputTokens: 1, model: "haiku" });
    await pending;
  });
});
