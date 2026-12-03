import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync, existsSync, readdirSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import type { DriveWorkDTO } from "@puxibot/shared";
import { diskName, DrivePathError, DriveSync, keyPath } from "../src/drive.js";
import { silentLogger } from "../src/log.js";

/** Hub falso: entrega a fila de trabalho uma vez e registra o que o runner respondeu. */
class FakeHub {
  work: DriveWorkDTO = { store: [], fetch: [], relocate: [], delete: [] };
  contents = new Map<string, Buffer>();
  stored = new Map<string, string>();
  cached = new Map<string, Buffer>();
  missing: string[] = [];
  deleted: string[] = [];
  forbidden = false;
  private server!: Server;
  url = "";

  async start(): Promise<void> {
    this.server = createServer((req, res) => {
      const chunks: Buffer[] = [];
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        const body = Buffer.concat(chunks);
        const p = new URL(req.url ?? "/", "http://x").pathname.replace("/api/workspaces/ws1/drive/host", "");
        if (req.headers.authorization !== "Bearer tb_teste") return void res.writeHead(401).end();
        if (this.forbidden) return void res.writeHead(403).end("{}");
        let m: RegExpExecArray | null;
        if (p === "/work") {
          const w = this.work;
          this.work = { store: [], fetch: [], relocate: [], delete: [] };
          return void res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify(w));
        }
        if ((m = /^\/files\/([^/]+)\/content$/.exec(p))) {
          const c = this.contents.get(m[1]!);
          return void (c ? res.writeHead(200).end(c) : res.writeHead(404).end());
        }
        if ((m = /^\/files\/([^/]+)\/stored$/.exec(p))) {
          this.stored.set(m[1]!, (JSON.parse(body.toString()) as { key: string }).key);
          return void res.writeHead(204).end();
        }
        if ((m = /^\/files\/([^/]+)\/cache$/.exec(p))) {
          this.cached.set(m[1]!, body);
          return void res.writeHead(204).end();
        }
        if ((m = /^\/files\/([^/]+)\/missing$/.exec(p))) {
          this.missing.push(m[1]!);
          return void res.writeHead(204).end();
        }
        if ((m = /^\/deletes\/([^/]+)\/done$/.exec(p))) {
          this.deleted.push(m[1]!);
          return void res.writeHead(204).end();
        }
        res.writeHead(404).end();
      });
    });
    await new Promise<void>((r) => this.server.listen(0, "127.0.0.1", r));
    this.url = `http://127.0.0.1:${(this.server.address() as AddressInfo).port}`;
  }

  stop(): Promise<void> {
    return new Promise((r) => this.server.close(() => r()));
  }
}

let hub: FakeHub;
let root: string;
let tmp: string;
const sync = () => new DriveSync({ hubUrl: hub.url, workspaceId: "ws1", token: "tb_teste", root, logger: silentLogger });

beforeEach(async () => {
  tmp = mkdtempSync(path.join(os.tmpdir(), "puxi-drive-"));
  root = path.join(tmp, "drive");
  hub = new FakeHub();
  await hub.start();
});
afterEach(async () => {
  await hub.stop();
  rmSync(tmp, { recursive: true, force: true });
});

describe("drive no computador", () => {
  it("guarda arquivos com o nome e a pasta da interface, sem sobrescrever, e anexos numa pasta própria", async () => {
    hub.contents.set("f1", Buffer.from("primeiro"));
    hub.contents.set("f2", Buffer.from("segundo"));
    hub.contents.set("f3", Buffer.from("anexo"));
    hub.work.store = [
      { id: "f1", name: "contrato.txt", folder: "Clientes/Acme", size: 8, attachment: false },
      { id: "f2", name: "contrato.txt", folder: "Clientes/Acme", size: 7, attachment: false },
      { id: "f3", name: 'foto:"1"?.png', folder: null, size: 5, attachment: true },
    ];
    await sync().kick();
    expect(hub.stored.get("f1")).toBe("Clientes/Acme/contrato.txt");
    expect(hub.stored.get("f2")).toBe("Clientes/Acme/contrato (2).txt");
    expect(hub.stored.get("f3")).toBe("Anexos das conversas/foto_1_.png");
    expect(readFileSync(path.join(root, "Clientes", "Acme", "contrato.txt"), "utf8")).toBe("primeiro");
    expect(readFileSync(path.join(root, "Clientes", "Acme", "contrato (2).txt"), "utf8")).toBe("segundo");
    expect(readdirSync(path.join(root, "Clientes", "Acme")).filter((n) => n.endsWith(".part"))).toHaveLength(0);
  });

  it("manda a cópia de um arquivo, avisa quando ele sumiu, move e apaga", async () => {
    mkdirSync(path.join(root, "A"), { recursive: true });
    writeFileSync(path.join(root, "A", "nota.txt"), "conteúdo");
    hub.work.fetch = [
      { id: "f1", key: "A/nota.txt" },
      { id: "f2", key: "A/sumiu.txt" },
    ];
    await sync().kick();
    expect(hub.cached.get("f1")?.toString()).toBe("conteúdo");
    expect(hub.missing).toEqual(["f2"]);

    hub.work.relocate = [{ id: "f1", key: "A/nota.txt", name: "nota final.txt", folder: "B/C", attachment: false }];
    await sync().kick();
    expect(hub.stored.get("f1")).toBe("B/C/nota final.txt");
    expect(readFileSync(path.join(root, "B", "C", "nota final.txt"), "utf8")).toBe("conteúdo");
    expect(existsSync(path.join(root, "A"))).toBe(false);

    hub.work.delete = [{ id: "d1", key: "B/C/nota final.txt" }];
    await sync().kick();
    expect(hub.deleted).toEqual(["d1"]);
    expect(existsSync(path.join(root, "B"))).toBe(false);
    expect(existsSync(root)).toBe(true);
  });

  it("nunca sai da pasta do Drive nem segue link simbólico", async () => {
    const outside = path.join(tmp, "segredo.txt");
    writeFileSync(outside, "não é do drive");
    mkdirSync(root, { recursive: true });
    for (const bad of ["../segredo.txt", "/etc/passwd", "a/../../segredo.txt", "C:/Windows/win.ini", "a\\..\\b", ""]) {
      expect(() => keyPath(root, bad)).toThrow(DrivePathError);
    }
    hub.work.fetch = [{ id: "f1", key: "../segredo.txt" }];
    hub.work.delete = [{ id: "d1", key: "../segredo.txt" }];
    await sync().kick();
    expect(hub.cached.size).toBe(0);
    expect(hub.missing).toEqual(["f1"]);
    expect(hub.deleted).toEqual(["d1"]);
    expect(readFileSync(outside, "utf8")).toBe("não é do drive");

    if (process.platform !== "win32") {
      symlinkSync(tmp, path.join(root, "atalho"));
      hub.work.fetch = [{ id: "f2", key: "atalho/segredo.txt" }];
      hub.contents.set("f3", Buffer.from("x"));
      hub.work.store = [{ id: "f3", name: "x.txt", folder: "atalho", size: 1, attachment: false }];
      await sync().kick();
      expect(hub.cached.size).toBe(0);
      expect(hub.missing).toContain("f2");
      expect(hub.stored.has("f3")).toBe(false);
      expect(existsSync(path.join(tmp, "x.txt"))).toBe(false);
    }
  });

  it("computador que não guarda o Drive não faz nada; nomes inválidos no Windows são trocados", async () => {
    hub.forbidden = true;
    hub.work.store = [{ id: "f1", name: "a.txt", folder: null, size: 1, attachment: false }];
    await sync().kick();
    expect(existsSync(root)).toBe(false);
    expect(diskName("CON")).toBe("_CON");
    expect(diskName("nul.txt")).toBe("_nul.txt");
    expect(diskName("relatório final. ")).toBe("relatório final");
    expect(diskName("a/b\\c:d")).toBe("a_b_c_d");
    expect(diskName("...")).toBe("arquivo");
  });
});
