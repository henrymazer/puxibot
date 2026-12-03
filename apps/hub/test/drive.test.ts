import { describe, expect, it } from "vitest";
import { env } from "cloudflare:workers";
import type { DriveStatusDTO, DriveWorkDTO, FileDTO } from "@puxibot/shared";
import { call, connectRunner, createRunnerToken, createWorkspace, eventually, signup, uniq } from "./helpers";
import { migrateLegacyFiles } from "../src/domain/drive";
import { hubBytes, makeRoom, pruneFileStore } from "../src/domain/fileStore";

async function setup() {
  const owner = await signup("Renato Lima");
  const ws = await createWorkspace(owner);
  const base = `/api/workspaces/${ws.id}`;
  return { owner, ws, base };
}

async function upload(cookie: string, base: string, fields: Record<string, string>, content: string | Uint8Array, name = "relatorio.txt", type = "text/plain") {
  const form = new FormData();
  form.set("file", new File([content], name, { type }));
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  const res = await call(`${base}/files`, { method: "POST", headers: { Cookie: cookie }, body: form });
  return { status: res.status, file: (await res.json()) as FileDTO };
}

/** O que o runner do computador do Drive faz por HTTP. */
function host(base: string, token: string) {
  const auth = { Authorization: `Bearer ${token}` };
  return {
    work: async () => (await (await call(`${base}/drive/host/work`, { headers: auth })).json()) as DriveWorkDTO,
    raw: (path: string, init: RequestInit = {}) => call(`${base}/drive/host${path}`, { ...init, headers: { ...auth, ...(init.headers as Record<string, string> | undefined) } }),
    content: async (id: string) => (await call(`${base}/drive/host/files/${id}/content`, { headers: auth })).text(),
    stored: (id: string, key: string) =>
      call(`${base}/drive/host/files/${id}/stored`, { method: "POST", headers: { ...auth, "Content-Type": "application/json" }, body: JSON.stringify({ key }) }),
    cache: (id: string, body: string | Uint8Array) => call(`${base}/drive/host/files/${id}/cache`, { method: "PUT", headers: auth, body }),
    missing: (id: string) => call(`${base}/drive/host/files/${id}/missing`, { method: "POST", headers: auth }),
    deleted: (id: string) => call(`${base}/drive/host/deletes/${id}/done`, { method: "POST", headers: auth }),
  };
}

const fileRow = (id: string) =>
  env.DB.prepare("SELECT storage, storage_key, sync, cached_at, fetch_at, size FROM files WHERE id = ?")
    .bind(id)
    .first<{ storage: string; storage_key: string; sync: string | null; cached_at: number | null; fetch_at: number | null; size: number }>();

const chunks = async (id: string) => (await env.DB.prepare("SELECT COUNT(*) AS n FROM file_chunks WHERE file_id = ?").bind(id).first<{ n: number }>())!.n;

describe("drive no computador do dono", () => {
  it("arquivo espera na fila, o computador do dono assume o Drive, guarda, entrega a cópia, renomeia e apaga", async () => {
    const { owner, ws, base } = await setup();
    const sent = await upload(owner.cookie!, base, { folder: "Contratos" }, "conteúdo do contrato", "contrato.txt");
    expect(sent.status).toBe(201);
    expect(sent.file.location).toBe("queued");
    let status = (await owner.get<DriveStatusDTO>(`${base}/drive/status`)).body;
    expect(status).toMatchObject({ host: null, queued: 1 });
    expect(status.hubBytes).toBe(sent.file.size);

    // Na fila, o conteúdo ainda está no hub: dá para abrir sem computador nenhum.
    const early = await call(`${base}/files/${sent.file.id}/content`, { headers: { Cookie: owner.cookie! } });
    expect(await early.text()).toBe("conteúdo do contrato");

    const token = await createRunnerToken(owner, ws.id);
    const { sock, runnerId } = await connectRunner(token, ws.id, { drive: true });
    status = (await owner.get<DriveStatusDTO>(`${base}/drive/status`)).body;
    expect(status.host).toMatchObject({ runnerId, online: true });

    const h = host(base, token);
    let work = await h.work();
    expect(work.store).toEqual([{ id: sent.file.id, name: "contrato.txt", folder: "Contratos", size: sent.file.size, attachment: false }]);
    expect(await h.content(sent.file.id)).toBe("conteúdo do contrato");
    expect((await h.stored(sent.file.id, "Contratos/contrato.txt")).status).toBe(204);
    expect(await fileRow(sent.file.id)).toMatchObject({ storage: "runner", storage_key: "Contratos/contrato.txt", sync: null });
    expect(await chunks(sent.file.id)).toBe(0);
    expect((await h.work()).store).toHaveLength(0);
    expect((await owner.get<FileDTO>(`${base}/files/${sent.file.id}`)).body.location).toBe("computer");
    expect((await owner.get<DriveStatusDTO>(`${base}/drive/status`)).body).toMatchObject({ queued: 0, hubBytes: 0 });

    // Abrir o arquivo: o hub pede a cópia ao computador e espera.
    const opening = call(`${base}/files/${sent.file.id}/content`, { headers: { Cookie: owner.cookie! } });
    await sock.waitFor((m) => m.type === "drive.sync");
    work = await eventually(async () => {
      const w = await h.work();
      return w.fetch.length ? w : null;
    });
    expect(work.fetch).toEqual([{ id: sent.file.id, key: "Contratos/contrato.txt" }]);
    expect((await h.cache(sent.file.id, "conteúdo do contrato")).status).toBe(204);
    const opened = await opening;
    expect(opened.status).toBe(200);
    expect(opened.headers.get("Content-Length")).toBe(String(sent.file.size));
    expect(await opened.text()).toBe("conteúdo do contrato");
    expect((await h.work()).fetch).toHaveLength(0);

    // Renomear: o arquivo no disco acompanha.
    const renamed = await owner.patch<FileDTO>(`${base}/files/${sent.file.id}`, { name: "contrato-final.txt" });
    expect(renamed.body.name).toBe("contrato-final.txt");
    work = await h.work();
    expect(work.relocate).toEqual([{ id: sent.file.id, key: "Contratos/contrato.txt", name: "contrato-final.txt", folder: "Contratos", attachment: false }]);
    await h.stored(sent.file.id, "Contratos/contrato-final.txt");
    expect(await fileRow(sent.file.id)).toMatchObject({ storage_key: "Contratos/contrato-final.txt", sync: null });

    // Com o computador desligado, a cópia temporária ainda serve; sem ela, o hub avisa.
    sock.close();
    await eventually(async () => (await owner.get<DriveStatusDTO>(`${base}/drive/status`)).body.host?.online === false);
    const cached = await call(`${base}/files/${sent.file.id}/content`, { headers: { Cookie: owner.cookie! } });
    expect(await cached.text()).toBe("conteúdo do contrato");
    await pruneFileStore(env.DB, Date.now() + 24 * 60 * 60_000);
    expect(await chunks(sent.file.id)).toBe(0);
    const off = await call(`${base}/files/${sent.file.id}/content`, { headers: { Cookie: owner.cookie! } });
    expect(off.status).toBe(503);
    expect(((await off.json()) as { error: { code: string } }).error.code).toBe("drive_offline");

    // Apagar: some da lista na hora; o disco é limpo quando o computador voltar.
    expect((await owner.del(`${base}/files/${sent.file.id}`)).status).toBe(204);
    work = await h.work();
    expect(work.delete.map((d) => d.key)).toEqual(["Contratos/contrato-final.txt"]);
    await h.deleted(work.delete[0]!.id);
    expect((await h.work()).delete).toHaveLength(0);
  });

  it("arquivo que sumiu da pasta responde 404; caminho inválido é recusado", async () => {
    const { owner, ws, base } = await setup();
    const token = await createRunnerToken(owner, ws.id);
    const { sock } = await connectRunner(token, ws.id, { drive: true });
    const h = host(base, token);
    const sent = await upload(owner.cookie!, base, {}, "abc");
    for (const bad of ["../fora.txt", "/etc/passwd", "a//b", "a/./b"]) expect((await h.stored(sent.file.id, bad)).status).toBe(400);
    await h.stored(sent.file.id, "relatorio.txt");
    const opening = call(`${base}/files/${sent.file.id}/content`, { headers: { Cookie: owner.cookie! } });
    await sock.waitFor((m) => m.type === "drive.sync");
    await eventually(async () => (await h.work()).fetch.length === 1);
    await h.missing(sent.file.id);
    expect((await opening).status).toBe(404);
    sock.close();
  });

  it("só o runner do dono guarda o Drive; token pessoal e sessão não entram nas rotas do computador", async () => {
    const { owner, ws, base } = await setup();
    const zeca = await signup("Zeca");
    const inv = await owner.post<{ code: string }>(`${base}/invites`, {});
    await zeca.post(`/api/invites/${inv.body.code}/accept`);
    const zecaToken = await createRunnerToken(zeca, ws.id);
    const z = await connectRunner(zecaToken, ws.id, { drive: true });
    expect((await owner.get<DriveStatusDTO>(`${base}/drive/status`)).body.host).toBeNull();
    const zh = host(base, zecaToken);
    expect((await zh.raw("/claim", { method: "POST" })).status).toBe(403);
    expect((await zh.raw("/work")).status).toBe(403);

    expect((await call(`${base}/drive/host/work`, { headers: { Cookie: owner.cookie! } })).status).toBe(403);
    const personal = await owner.post<{ token: string }>(`${base}/tokens`, { name: "script", kind: "personal" });
    expect((await call(`${base}/drive/host/work`, { headers: { Authorization: `Bearer ${personal.body.token}` } })).status).toBe(403);
    // O token de runner continua sem valer no resto da API.
    expect((await call(`${base}/files`, { headers: { Authorization: `Bearer ${zecaToken}` } })).status).toBe(403);

    // O dono assume com `puxibot drive ativar` em outro computador e depois solta.
    const ownerToken = await createRunnerToken(owner, ws.id);
    const o = await connectRunner(ownerToken, ws.id);
    expect((await owner.get<DriveStatusDTO>(`${base}/drive/status`)).body.host).toBeNull();
    const oh = host(base, ownerToken);
    expect((await oh.raw("/claim", { method: "POST" })).status).toBe(200);
    expect((await owner.get<DriveStatusDTO>(`${base}/drive/status`)).body.host?.runnerId).toBe(o.runnerId);
    expect(((await (await oh.raw("/status")).json()) as { isHost: boolean }).isHost).toBe(true);
    expect((await oh.raw("/claim", { method: "DELETE" })).status).toBe(204);
    expect((await owner.get<DriveStatusDTO>(`${base}/drive/status`)).body.host).toBeNull();
    z.sock.close();
    o.sock.close();
  });

  it("anexo pequeno fica no hub; anexo grande e anexo salvo no Drive vão para o computador", async () => {
    const { owner, base } = await setup();
    const small = await upload(owner.cookie!, base, { inDrive: "0" }, "oi");
    expect(small.file.location).toBe("hub");
    expect(await fileRow(small.file.id)).toMatchObject({ storage: "db", sync: null });

    const big = await upload(owner.cookie!, base, { inDrive: "0" }, new Uint8Array(6 * 1024 * 1024).fill(7), "video.bin", "application/octet-stream");
    expect(big.status).toBe(201);
    expect(big.file.location).toBe("queued");
    expect(await chunks(big.file.id)).toBe(5);
    const dl = await call(`${base}/files/${big.file.id}/content`, { headers: { Cookie: owner.cookie! } });
    const bytes = new Uint8Array(await dl.arrayBuffer());
    expect(bytes.length).toBe(6 * 1024 * 1024);
    expect(bytes.every((b) => b === 7)).toBe(true);

    const promoted = await owner.patch<FileDTO>(`${base}/files/${small.file.id}`, { inDrive: true });
    expect(promoted.body.location).toBe("queued");
  });

  it("limite de conteúdo no hub: cópias temporárias saem para dar lugar; fila cheia recusa", async () => {
    const { owner, ws, base } = await setup();
    const token = await createRunnerToken(owner, ws.id);
    const { sock } = await connectRunner(token, ws.id, { drive: true });
    const h = host(base, token);
    const a = await upload(owner.cookie!, base, {}, new Uint8Array(600_000), "a.bin");
    await h.stored(a.file.id, "a.bin");
    const opening = call(`${base}/files/${a.file.id}/content`, { headers: { Cookie: owner.cookie! } });
    await eventually(async () => (await h.work()).fetch.length === 1);
    await h.cache(a.file.id, new Uint8Array(600_000));
    await (await opening).arrayBuffer();
    expect(await hubBytes(env.DB, ws.id)).toBe(600_000);

    const tight = { ...env, HUB_FILES_MAX_MB: "1" };
    expect(await makeRoom(tight, ws.id, 600_000)).toBe(true);
    expect(await chunks(a.file.id)).toBe(0);
    expect((await fileRow(a.file.id))!.cached_at).toBeNull();

    await upload(owner.cookie!, base, {}, new Uint8Array(600_000), "b.bin");
    expect(await makeRoom(tight, ws.id, 600_000)).toBe(false);
    sock.close();
  });

  it("instalação antiga: arquivo no R2 continua abrindo e migra para o desenho novo sem apagar o bucket", async () => {
    const { owner, ws, base } = await setup();
    const id = uniq("arq");
    const key = `ws/${ws.id}/${id}/antigo.txt`;
    await env.FILES.put(key, "veio do R2");
    await env.DB.prepare(
      "INSERT INTO files (id, workspace_id, storage_key, name, mime, size, author_type, author_id, in_drive, created_at) VALUES (?, ?, ?, 'antigo.txt', 'text/plain', 10, 'user', ?, 1, ?)",
    )
      .bind(id, ws.id, key, owner.userId, Date.now())
      .run();
    expect((await owner.get<FileDTO>(`${base}/files/${id}`)).body.location).toBe("legacy");
    const before = await call(`${base}/files/${id}/content`, { headers: { Cookie: owner.cookie! } });
    expect(await before.text()).toBe("veio do R2");

    expect(await migrateLegacyFiles(env)).toBeGreaterThanOrEqual(1);
    expect(await fileRow(id)).toMatchObject({ storage: "db", sync: "store" });
    const after = await call(`${base}/files/${id}/content`, { headers: { Cookie: owner.cookie! } });
    expect(await after.text()).toBe("veio do R2");
    expect(await (await env.FILES.get(key))?.text()).toBe("veio do R2");
    // Sem o bucket, a migração não faz nada.
    expect(await migrateLegacyFiles({ ...env, FILES: undefined })).toBe(0);
  });
});
