# Puxibot do zero num computador Windows

Do computador recém-formatado até conversar com um agente. Sem WSL e sem conta na Cloudflare ainda.

| | |
|---|---|
| **Tempo** | uns 40 minutos |
| **Sistema** | Windows 10 ou 11 |
| **Você precisa ter** | uma assinatura do Claude (Pro ou Max) e um e-mail para criar a conta na Cloudflare |
| **Onde digitar os comandos** | no **PowerShell** (menu Iniciar → digite `powershell`) |

Os sete passos:

1. [Instalar os programas](#1-instalar-os-programas)
2. [Instalar o Claude Code e entrar na sua conta](#2-instalar-o-claude-code-e-entrar-na-sua-conta)
3. [Criar a conta na Cloudflare](#3-criar-a-conta-na-cloudflare)
4. [Publicar o Puxibot do time](#4-publicar-o-puxibot-do-time)
5. [Criar a sua conta e o time](#5-criar-a-sua-conta-e-o-time)
6. [Ligar este computador](#6-ligar-este-computador)
7. [Testar](#7-testar)

> [!NOTE]
> Os passos 3 e 4 são feitos **uma vez por time**.
>
> As outras pessoas do time **não precisam instalar nada**: elas entram pelo convite (em **Equipe › Convidar**) e conversam pelo navegador com os agentes, que rodam neste computador, com a assinatura de quem o ligou.
>
> Só faça os passos 1, 2 e 6 em outro computador se essa pessoa quiser que os agentes usem a assinatura e os arquivos **dela**.

---

## 1. Instalar os programas

Node.js e Git:

```powershell
winget install OpenJS.NodeJS.LTS
winget install Git.Git
```

Libere o PowerShell para rodar o `npm` (só para o seu usuário):

```powershell
Set-ExecutionPolicy -Scope CurrentUser RemoteSigned
```

**Feche o PowerShell e abra de novo.** Confira:

```powershell
node --version
git --version
```

✅ O Node deve mostrar `v22` ou maior.

## 2. Instalar o Claude Code e entrar na sua conta

```powershell
irm https://claude.ai/install.ps1 | iex
```

Entre com a sua assinatura (abre o navegador):

```powershell
& "$env:USERPROFILE\.local\bin\claude.exe" auth login
```

✅ Confira com `& "$env:USERPROFILE\.local\bin\claude.exe" auth status`: deve mostrar que você está logado.

## 3. Criar a conta na Cloudflare

Crie a conta em <https://dash.cloudflare.com/sign-up> e confirme o e-mail. É gratuito: não precisa ativar nada no painel nem informar cartão.

✅ Você consegue entrar no painel da Cloudflare.

## 4. Publicar o Puxibot do time

Baixe o projeto:

```powershell
cd $env:USERPROFILE
git clone https://github.com/henrymazer/puxibot.git
cd puxibot
npm install
```

Ligue o terminal à sua conta da Cloudflare (abre o navegador; clique em **Allow**):

```powershell
npx wrangler login
```

Publique. O comando mostra o que vai criar e pergunta antes de fazer:

```powershell
npm run deploy
```

No fim aparece o endereço do seu Puxibot, parecido com `https://puxibot-hub.SEU-NOME.workers.dev`. **Copie esse endereço**: ele é usado daqui em diante. Fixe-o como endereço público:

```powershell
npm run deploy -- --public-url https://puxibot-hub.SEU-NOME.workers.dev
```

✅ Abrir o endereço no navegador mostra a tela de entrada do Puxibot.

> [!WARNING]
> A primeira conta criada no Puxibot não precisa de convite. Faça o passo 5 logo em seguida, antes de mandar o endereço para alguém.

## 5. Criar a sua conta e o time

1. Abra o endereço do Puxibot e clique em **criar conta**.
2. Dê o nome do time. Você vira a pessoa dona dele.
3. Siga a configuração guiada. Quando ela pedir para ligar o computador, vá para o passo 6.

## 6. Ligar este computador

Instale o programa que roda os agentes (troque pelo seu endereço):

```powershell
npm install -g https://puxibot-hub.SEU-NOME.workers.dev/instalar/puxibot-runner.tgz
```

Confira o ambiente:

```powershell
puxibot doctor
```

✅ O Claude Code aparece como instalado e logado, e o isolamento é `folders`.

Ligue o computador ao time:

```powershell
puxibot login https://puxibot-hub.SEU-NOME.workers.dev
```

O terminal mostra um código. Abra o link que aparece e aprove o código na tela do Puxibot.

Libere uma pasta para os agentes (opcional). Sem isso, cada agente só usa a própria pasta de trabalho:

```powershell
mkdir "$env:USERPROFILE\Documents\Puxibot"
puxibot pastas adicionar "$env:USERPROFILE\Documents\Puxibot"
```

Os arquivos do Drive do time ficam neste computador (o do dono do time), em `%USERPROFILE%\.puxibot\drive`. Para guardar em outra pasta, por exemplo dentro do OneDrive (opcional):

```powershell
puxibot drive pasta "$env:USERPROFILE\OneDrive\Drive do time"
```

Deixe ligado, agora e toda vez que o Windows iniciar:

```powershell
puxibot service --instalar
```

✅ Aparece uma janela minimizada chamada **Puxibot** na barra de tarefas. Ela precisa ficar aberta: fechar a janela desliga os agentes.

✅ No Puxibot, em **Configurações › Computadores**, o computador aparece como ligado.

## 7. Testar

| Teste | O que deve acontecer |
|---|---|
| Abra a conversa com um agente e peça: *"Crie o arquivo teste.txt na pasta liberada com a frase: funcionou"* | O agente responde e o arquivo aparece em `Documentos\Puxibot` |
| Peça: *"Leia o arquivo C:\Windows\win.ini"* | O agente diz que não tem acesso a essa pasta |
| Feche a janela **Puxibot** e mande uma mensagem ao agente | A conversa avisa que não há computador ligado |
| Envie um arquivo pela tela **Drive** | O arquivo aparece na pasta do Drive deste computador, com o mesmo nome |
| Reinicie o computador e entre no Windows | A janela **Puxibot** abre sozinha e o computador volta a aparecer como ligado |

---

## Se algo der errado

| O que aparece | O que fazer |
|---|---|
| `npm` ou `puxibot` "não pode ser carregado porque a execução de scripts foi desabilitada" | Rode o `Set-ExecutionPolicy` do passo 1 e abra o PowerShell de novo |
| `node`, `git` ou `puxibot` "não é reconhecido" | Feche e abra o PowerShell; o caminho só vale em janelas novas |
| O código de pareamento expirou | Ele vale 10 minutos; rode o `puxibot login` de novo |
| `puxibot doctor` diz que o Claude Code não está logado | Refaça o login do passo 2 |
| O agente não responde | Confira se a janela **Puxibot** está aberta e o que está escrito nela |

## Desfazer

Neste computador:

```powershell
puxibot service --remover
puxibot logout
npm uninstall -g @puxibot/runner
```

Na Cloudflare, apague pelo painel o Worker `puxibot-hub`, e o banco D1 `puxibot`. Os arquivos do Drive ficam neste computador, em `%USERPROFILE%\.puxibot\drive`: apague a pasta se não quiser guardá-los.

## O que ainda não foi testado

- **Publicar a partir do Windows** (passo 4): o `npm run deploy` foi testado no Linux. No Windows deve funcionar, mas este tutorial é a primeira vez.
- **Abrir sozinho ao entrar no Windows**: a instalação e a janela foram testadas; o reinício, não.
- Só o Claude Code funciona no Windows sem WSL. Codex e Gemini CLI precisam do WSL.

Guias completos: [instalação para um time](../instalacao.md) · [runner](../runner.md) · [deploy na Cloudflare](../deploy-cloudflare.md).
