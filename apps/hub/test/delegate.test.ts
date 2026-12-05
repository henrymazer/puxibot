import { describe, expect, it } from "vitest";
import type { HubToRunner, JobDTO } from "@puxibot/shared";
import { bootstrap, createAgentFor, createWorkspace, eventually, runningJob, signup, tokenReq } from "./helpers";

type Assign = Extract<HubToRunner, { type: "job.assign" }>;

async function setup() {
  const owner = await signup("Renato Lima");
  const ws = await createWorkspace(owner);
  const boot = await bootstrap(owner, ws.id);
  const puxi = boot.agents.find((a) => a.isAssistant)!;
  return { owner, ws, puxi };
}

describe("ajudantes temporários do orquestrador", () => {
  it("o assistente pessoal nasce como Puxi, orquestrador", async () => {
    const { puxi } = await setup();
    expect(puxi).toMatchObject({ name: "Puxi", role: "Orquestrador" });
  });

  it("cada mensagem solta ao orquestrador abre um assunto: resposta na thread dela e sessão própria", async () => {
    const { owner, ws, puxi } = await setup();
    const base = `/api/workspaces/${ws.id}`;
    const first = await runningJob(owner, ws.id, puxi.id, "Prepare a proposta da Padaria Aurora");
    const root = first.assignment.threadRootId!;
    expect(root).toBeTruthy();
    expect(first.assignment.sessionKey).toBe(`${puxi.id}:${first.dmId}:${root}`);
    first.sock.send({ type: "job.done", jobId: first.jobId, text: "Proposta pronta.", inputTokens: 10, outputTokens: 5, model: "haiku" });
    await eventually(async () => {
      const r = await owner.get<{ items: { body: string }[] }>(`${base}/channels/${first.dmId}/messages?threadRootId=${root}`);
      return r.body.items.find((m) => m.body === "Proposta pronta.");
    });
    // A conversa em si só lista os assuntos; a resposta não aparece solta.
    const top = (await owner.get<{ items: { id: string; body: string; replyCount: number }[] }>(`${base}/channels/${first.dmId}/messages`)).body.items;
    expect(top.map((m) => [m.id, m.body])).toEqual([[root, "Prepare a proposta da Padaria Aurora"]]);
    expect(top[0]!.replyCount).toBe(1);

    // Outro pedido solto é outro assunto, com outra sessão; responder dentro continua o mesmo.
    const second = await runningJob(owner, ws.id, puxi.id, "Resuma os e-mails de hoje", first);
    expect(second.assignment.threadRootId).not.toBe(root);
    expect(second.assignment.sessionKey).not.toBe(first.assignment.sessionKey);
    const before = first.sock.received.length;
    await owner.post(`${base}/channels/${first.dmId}/messages`, { body: "Troque o prazo para sexta.", threadRootId: root });
    const again = await first.sock.waitFor<Assign>((m) => m.type === "job.assign" && first.sock.received.indexOf(m) >= before);
    expect(again.assignment.sessionKey).toBe(first.assignment.sessionKey);
    expect(again.assignment.context.map((m) => m.body)).toEqual(expect.arrayContaining(["Prepare a proposta da Padaria Aurora", "Proposta pronta."]));
  });

  it("delegar cria um trabalho filho com o pedido montado pelo hub e devolve o relatório", async () => {
    const { owner, ws, puxi } = await setup();
    const parent = await runningJob(owner, ws.id, puxi.id, "Prepare a proposta da Padaria Aurora");
    const before = parent.sock.received.length;

    const pending = tokenReq<{ report: string; status: string; role: string; jobId: string }>(parent.token, "POST", "/api/tool/delegate", {
      role: "Pesquisa",
      goal: "Levante os pedidos anteriores da Padaria Aurora.",
      limits: ["Só leia, não envie nada."],
      timeoutMs: 8000,
      queueTimeoutMs: 6000,
    });

    // O ajudante roda com o mesmo agente, mesmo com o pai ocupando a vaga dele.
    const assign = await parent.sock.waitFor<Assign>((m) => m.type === "job.assign" && parent.sock.received.indexOf(m) >= before);
    const a = assign.assignment;
    expect(a.parentJobId).toBe(parent.jobId);
    expect(a.helper).toEqual({ role: "Pesquisa", orchestratorName: "Puxi" });
    expect(a.agent.id).toBe(puxi.id);
    expect(a.agent.isAssistant).toBe(false);
    expect(a.teammates).toEqual([]);
    expect(a.sessionKey).toBe(`${puxi.id}:helper:${a.jobId}`);
    // As palavras da pessoa vêm do trabalho raiz, não do que o orquestrador escreveu.
    expect(a.prompt).toContain("## Objetivo\nLevante os pedidos anteriores da Padaria Aurora.");
    expect(a.prompt).toContain("## Palavras de quem pediu");
    expect(a.prompt).toContain("Prepare a proposta da Padaria Aurora");
    expect(a.prompt).toContain("- Só leia, não envie nada.");

    parent.sock.send({ type: "job.accepted", jobId: a.jobId, cli: "claude", model: "haiku" });

    // Um ajudante não chama outro, nem usa as ferramentas de assistente.
    const nested = await tokenReq<{ error: { code: string } }>(a.jobToken, "POST", "/api/tool/delegate", { role: "Outro", goal: "x" });
    expect(nested.status).toBe(403);
    expect(nested.body.error.code).toBe("delegate_denied");
    const create = await tokenReq<{ error: { code: string } }>(a.jobToken, "POST", "/api/tool/agents", { handle: "novo", name: "Novo" });
    expect(create.status).toBe(403);
    expect(create.body.error.code).toBe("assistant_only");

    parent.sock.send({ type: "job.done", jobId: a.jobId, text: "Seis pedidos em 2026.", inputTokens: 10, outputTokens: 5, model: "haiku" });
    const res = await pending;
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ report: "Seis pedidos em 2026.", status: "done", role: "Pesquisa", jobId: a.jobId });

    const jobs = (await owner.get<{ items: JobDTO[] }>(`/api/workspaces/${ws.id}/jobs`)).body.items;
    expect(jobs.find((j) => j.id === a.jobId)).toMatchObject({ helperRole: "Pesquisa", parentJobId: parent.jobId, channelId: null });
  });

  it("só o orquestrador delega", async () => {
    const { owner, ws } = await setup();
    const marcos = await createAgentFor(owner, ws.id);
    const job = await runningJob(owner, ws.id, marcos.id);
    const res = await tokenReq<{ error: { code: string } }>(job.token, "POST", "/api/tool/delegate", { role: "Pesquisa", goal: "x" });
    expect(res.status).toBe(403);
    expect(res.body.error.code).toBe("delegate_denied");
  });
});
