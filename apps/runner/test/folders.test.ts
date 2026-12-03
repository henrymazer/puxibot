/** Modo `folders` (o do Windows): pastas liberadas, regras do Claude Code e texto das instruções. */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { makeAssignment } from "./helpers/fakeHub.js";
import { setupTestEnv } from "./helpers/env.js";

const env = setupTestEnv("folders");
const { defaultIsolation, folderAccess, isolate, osIsolated } = await import("../src/isolation.js");
const { claudeAdapter, folderPermissions, permissionPath } = await import("../src/adapters/claude.js");
const { paths } = await import("../src/config.js");
const { childEnv, executableNames } = await import("../src/proc.js");
const { buildSystemPrompt } = await import("../src/prompt.js");
const { silentLogger } = await import("../src/log.js");

const workdir = paths.agentDir("ws_1", "ag_1");
const other = paths.agentDir("ws_1", "ag_2");
const base = path.join(path.dirname(env.home), "pastas");
const docs = path.join(base, "docs");
const fotos = path.join(base, "fotos");
const chaves = path.join(path.dirname(env.home), "chaves");
for (const d of [workdir, other, docs, fotos, chaves]) mkdirSync(d, { recursive: true });
writeFileSync(path.join(env.home, "token"), "tb_segredo\n", { mode: 0o600 });

describe("modo padrão", () => {
  it("é folders no Windows e sandbox nos outros", () => {
    expect(defaultIsolation("win32")).toBe("folders");
    expect(defaultIsolation("linux")).toBe("sandbox");
    expect(osIsolated("folders")).toBe(false);
    expect(osIsolated("none")).toBe(false);
    expect(osIsolated("sandbox")).toBe(true);
  });

  it("não envolve o comando: quem limita as pastas é a CLI", async () => {
    const r = await isolate({ mode: "folders", jobId: "j", command: "claude", args: ["-p"], env: { A: "1" }, workdir, writable: [], readable: [], credentials: [] }, {}, silentLogger);
    expect(r).toEqual({ command: "claude", args: ["-p"], env: { A: "1" }, cwd: workdir });
  });
});

describe("pastas liberadas", () => {
  it("separa escrita e leitura e ignora pastas que não existem", () => {
    const f = folderAccess({ sandbox: { extraWritable: [docs], extraReadOnly: [fotos, path.join(base, "nao-existe")] } }, workdir);
    expect(f).toEqual({ writable: [docs], readOnly: [fotos], denied: [] });
  });

  it("uma pasta já liberada com escrita não vira somente leitura", () => {
    const f = folderAccess({ sandbox: { extraWritable: [base], extraReadOnly: [fotos] } }, workdir);
    expect(f.writable).toEqual([base]);
    expect(f.readOnly).toEqual([]);
  });

  it("liberar uma pasta que contém a do runner não libera o token, o que a pessoa escondeu nem a pasta de outro agente", () => {
    const tudo = path.dirname(env.home);
    const f = folderAccess({ sandbox: { extraReadOnly: [tudo], hidePaths: [chaves] } }, workdir);
    expect(f.readOnly).toEqual([tudo]);
    expect(f.denied).toContain(chaves);
    expect(f.denied).toContain(path.join(env.home, "token"));
    expect(f.denied).toContain(other);
    expect(f.denied).not.toContain(workdir);
    expect(f.denied.some((d) => workdir.startsWith(d + path.sep))).toBe(false);
  });
});

describe("regras do Claude Code", () => {
  it("escreve caminhos do Windows e do Linux no formato das regras", () => {
    expect(permissionPath("C:\\Users\\Henry Mazer\\Documents")).toBe("//c/Users/Henry Mazer/Documents");
    expect(permissionPath("D:\\")).toBe("//d");
    expect(permissionPath("/home/ana/docs/")).toBe("//home/ana/docs");
  });

  it("libera as pastas e nega escrita nas de leitura e tudo nas negadas", () => {
    const p = folderPermissions({ writable: ["/a/docs"], readOnly: ["/a/fotos"], denied: ["/a/fotos/.ssh"] });
    expect(p.additionalDirectories).toEqual(["/a/docs", "/a/fotos"]);
    expect(p.deny).toEqual(["Edit(//a/fotos/**)", "Read(//a/fotos/.ssh)", "Read(//a/fotos/.ssh/**)", "Edit(//a/fotos/.ssh)", "Edit(//a/fotos/.ssh/**)"]);
  });

  it("no modo folders a CLI fica sem terminal, em acceptEdits e com as pastas nas configurações", async () => {
    const a = makeAssignment("http://127.0.0.1:1");
    const runDir = paths.runDir(a.jobId);
    mkdirSync(runDir, { recursive: true });
    const prepared = await claudeAdapter.prepare({
      assignment: a,
      workdir,
      runDir,
      systemPrompt: "s",
      userPrompt: "u",
      model: null,
      resumeSessionId: null,
      isolation: "folders",
      folders: { writable: [docs], readOnly: [fotos], denied: [] },
      mcp: { command: "node", args: ["cli.js", "mcp"] },
      mcpProxy: { command: "node", args: ["cli.js", "mcp-proxy"] },
      mcpEnv: {},
      baseEnv: {},
      binPath: "claude",
    });
    const arg = (name: string) => prepared.args[prepared.args.indexOf(name) + 1]!;
    expect(arg("--tools").split(",")).toEqual(["Read", "Write", "Edit", "Glob", "Grep", "WebSearch", "WebFetch"]);
    expect(arg("--permission-mode")).toBe("acceptEdits");
    expect(arg("--disallowedTools").split(",")).toContain("Bash");
    expect(arg("--allowedTools").split(",")).toEqual(expect.arrayContaining(["mcp__puxibot", "WebSearch", "WebFetch"]));
    const settings = JSON.parse(arg("--settings")) as { permissions: { additionalDirectories: string[]; deny: string[] }; disableAllHooks: boolean };
    expect(settings.disableAllHooks).toBe(true);
    expect(settings.permissions.additionalDirectories).toEqual([docs, fotos]);
    expect(settings.permissions.deny).toEqual([`Edit(${permissionPath(fotos)}/**)`]);
  });
});

describe("instruções do agente", () => {
  it("dizem quais pastas ele pode usar e que não há terminal", () => {
    const a = makeAssignment("http://127.0.0.1:1");
    const text = buildSystemPrompt(a, workdir, [], undefined, { writable: [docs], readOnly: [fotos], denied: [] });
    expect(text).toContain(`leitura e escrita: \`${docs}\``);
    expect(text).toContain(`só ler nestas: \`${fotos}\``);
    expect(text).toContain("Nenhuma outra pasta ou arquivo do computador");
    expect(text).toContain("Você não tem terminal");
    expect(text).not.toContain("ou em /tmp");
  });

  it("sem pastas liberadas, só a pasta de trabalho", () => {
    const text = buildSystemPrompt(makeAssignment("http://127.0.0.1:1"), workdir, [], undefined, { writable: [], readOnly: [], denied: [] });
    expect(text).toContain("Só pode ler e gravar arquivos na sua pasta de trabalho. Nenhuma outra pasta");
  });
});

describe("Windows", () => {
  it("procura .exe e .com, nunca .cmd", () => {
    expect(executableNames("claude", "win32")).toEqual(["claude.exe", "claude.com"]);
    expect(executableNames("C:\\x\\claude.exe", "win32")).toEqual(["C:\\x\\claude.exe"]);
    expect(executableNames("claude", "linux")).toEqual(["claude"]);
  });

  it("o ambiente restrito mantém as variáveis de sistema e tira o resto", () => {
    const e = childEnv({}, { PATH: "/bin", USERPROFILE: "C:\\Users\\Ana", LOCALAPPDATA: "x", GITHUB_TOKEN: "segredo" });
    expect(e).toEqual({ PATH: "/bin", USERPROFILE: "C:\\Users\\Ana", LOCALAPPDATA: "x" });
  });
});
