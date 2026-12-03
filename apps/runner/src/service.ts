/**
 * `puxibot service`: mantém o runner ligado.
 *
 * No Linux/WSL2 e no macOS só imprime os arquivos (systemd de usuário, launchd), sem instalar nada.
 * No Windows, `--instalar` grava um script em `~/.puxibot` e o registra para abrir quando a pessoa
 * entra no Windows (chave Run do usuário, sem administrador). O runner fica numa janela minimizada,
 * à vista: programa escondido sem assinatura é o que os antivírus apagam.
 */
import os from "node:os";
import path from "node:path";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { loadToken, paths } from "./config.js";
import { distBundle } from "./self.js";

export interface ServiceFiles {
  systemd: string;
  systemdPath: string;
  launchd: string;
  launchdPath: string;
  command: string[];
}

function cliPath(): string {
  const dist = distBundle();
  if (dist) return dist;
  const argv1 = process.argv[1];
  if (!argv1) throw new Error("não sei onde está o puxibot; rode a partir do runner instalado");
  try {
    return realpathSync(argv1);
  } catch {
    return path.resolve(argv1);
  }
}

function systemdQuote(s: string): string {
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(s) ? s : `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function xml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

export function serviceFiles(env: NodeJS.ProcessEnv = process.env): ServiceFiles {
  const command = [process.execPath, cliPath(), "start"];
  // O serviço não herda o PATH do terminal: sem ele a CLI de IA (nvm, ~/.local/bin) não é encontrada.
  // Entradas do Windows (/mnt/c/... no WSL) não servem para o runner e só alongam a linha.
  const pathVar = (env.PATH ?? "/usr/local/bin:/usr/bin:/bin")
    .split(path.delimiter)
    .filter((d) => d && !d.startsWith("/mnt/"))
    .join(path.delimiter);
  const vars: Record<string, string> = { PATH: pathVar };
  if (env.PUXIBOT_HOME) vars.PUXIBOT_HOME = path.resolve(env.PUXIBOT_HOME);

  const systemd = [
    "[Unit]",
    "Description=Runner do Puxibot (agentes do seu time nesta máquina)",
    "After=network-online.target",
    "Wants=network-online.target",
    "",
    "[Service]",
    `ExecStart=${command.map(systemdQuote).join(" ")}`,
    ...Object.entries(vars).map(([k, v]) => `Environment=${systemdQuote(`${k}=${v}`)}`),
    "Restart=on-failure",
    "RestartSec=10",
    "# Código 2: token recusado pelo hub (rode `puxibot login` de novo); não adianta reiniciar.",
    "RestartPreventExitStatus=2",
    "TimeoutStopSec=20",
    "",
    "[Install]",
    "WantedBy=default.target",
    "",
  ].join("\n");

  const logFile = path.join(os.homedir(), "Library", "Logs", "puxibot-runner.log");
  const launchd = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    "<dict>",
    "  <key>Label</key><string>dev.puxibot.runner</string>",
    "  <key>ProgramArguments</key>",
    "  <array>",
    ...command.map((c) => `    <string>${xml(c)}</string>`),
    "  </array>",
    "  <key>EnvironmentVariables</key>",
    "  <dict>",
    ...Object.entries(vars).map(([k, v]) => `    <key>${xml(k)}</key><string>${xml(v)}</string>`),
    "  </dict>",
    "  <key>RunAtLoad</key><true/>",
    "  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>",
    `  <key>StandardOutPath</key><string>${xml(logFile)}</string>`,
    `  <key>StandardErrorPath</key><string>${xml(logFile)}</string>`,
    "</dict>",
    "</plist>",
    "",
  ].join("\n");

  return {
    systemd,
    systemdPath: "~/.config/systemd/user/puxibot-runner.service",
    launchd,
    launchdPath: "~/Library/LaunchAgents/dev.puxibot.runner.plist",
    command,
  };
}

// ---------- Windows ----------
const RUN_KEY = "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Run";
const RUN_VALUE = "Puxibot";

/** Em arquivo .cmd, `%` abre variável: dobrar deixa o caminho literal. */
function cmdLiteral(s: string): string {
  if (/["\r\n]/.test(s)) throw new Error(`caminho inválido para o serviço: ${s}`);
  return s.replace(/%/g, "%%");
}

export interface WindowsService {
  /** Script que liga o runner e o religa se ele cair. */
  script: string;
  scriptPath: string;
  /** Valor gravado na chave Run: abre o script numa janela minimizada. */
  runCommand: string;
}

export function windowsService(
  command: string[] = [process.execPath, cliPath(), "start"],
  home: string = paths.home(),
  env: NodeJS.ProcessEnv = process.env,
): WindowsService {
  const scriptPath = path.win32.join(home, "puxibot-runner.cmd");
  const lines = [
    "@echo off",
    "rem Gerado por `puxibot service --instalar`. Para desligar: puxibot service --remover",
    "chcp 65001 >nul",
    "title Puxibot - agentes ligados (minimize, nao feche)",
    ...(env.PUXIBOT_HOME ? [`set "PUXIBOT_HOME=${cmdLiteral(path.win32.resolve(env.PUXIBOT_HOME))}"`] : []),
    ":ligar",
    command.map((c) => `"${cmdLiteral(c)}"`).join(" "),
    "if %ERRORLEVEL% EQU 0 goto fim",
    "if %ERRORLEVEL% EQU 2 goto recusado",
    "echo.",
    "echo O Puxibot parou (codigo %ERRORLEVEL%). Ligando de novo em 10 segundos...",
    "timeout /t 10 /nobreak >nul",
    "goto ligar",
    ":recusado",
    "echo.",
    "echo O Puxibot do time recusou este computador. Rode: puxibot login",
    "pause",
    ":fim",
    "",
  ];
  return {
    script: lines.join("\r\n"),
    scriptPath,
    runCommand: `cmd.exe /c start "Puxibot" /min "${scriptPath}"`,
  };
}

function runnerAlive(): boolean {
  try {
    const pid = Number(readFileSync(paths.pid(), "utf8").trim());
    if (!pid) return false;
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function requireWindows(): void {
  if (process.platform !== "win32") {
    throw new Error("--instalar e --remover são só para o Windows; no Linux e no macOS, `puxibot service` mostra o arquivo e os comandos");
  }
}

/** Grava o script, registra o início com o Windows e liga o runner agora (se já não estiver ligado). */
export function installWindowsService(): { scriptPath: string; started: boolean } {
  requireWindows();
  // Sem pareamento o `start` sai na hora, e a janela ficaria tentando para sempre.
  if (!loadToken()) throw new Error("este computador ainda não está ligado ao time; rode `puxibot login <url-do-hub>` antes");
  const s = windowsService();
  mkdirSync(path.dirname(s.scriptPath), { recursive: true });
  writeFileSync(s.scriptPath, s.script, "utf8");
  execFileSync("reg.exe", ["add", RUN_KEY, "/v", RUN_VALUE, "/t", "REG_SZ", "/d", s.runCommand, "/f"], { stdio: "ignore", windowsHide: true });
  if (runnerAlive()) return { scriptPath: s.scriptPath, started: false };
  spawn("cmd.exe", ["/c", "start", '"Puxibot"', "/min", `"${s.scriptPath}"`], {
    detached: true,
    stdio: "ignore",
    windowsVerbatimArguments: true,
  }).unref();
  return { scriptPath: s.scriptPath, started: true };
}

/** Desfaz o `--instalar`. Não para um runner que já esteja ligado. */
export function removeWindowsService(): { removed: boolean } {
  requireWindows();
  const s = windowsService();
  let removed = existsSync(s.scriptPath);
  try {
    execFileSync("reg.exe", ["delete", RUN_KEY, "/v", RUN_VALUE, "/f"], { stdio: "ignore", windowsHide: true });
    removed = true;
  } catch {
    /* o valor não existia */
  }
  rmSync(s.scriptPath, { force: true });
  return { removed };
}
