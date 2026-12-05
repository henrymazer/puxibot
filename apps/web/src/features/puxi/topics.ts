import type { MessageDTO } from "@puxibot/shared";

const MAX = 70;

/** Nome de um assunto na lista: a primeira linha com texto da mensagem que o abriu, sem marcação. */
export function topicTitle(root: Pick<MessageDTO, "body">): string {
  const line = root.body
    .split("\n")
    .map((l) => l.replace(/[*_#>`]/g, "").trim())
    .find(Boolean);
  if (!line) return "Assunto sem texto";
  return line.length > MAX ? `${line.slice(0, MAX - 1).trimEnd()}…` : line;
}
