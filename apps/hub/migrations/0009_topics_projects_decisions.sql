-- Projeto = uma página da wiki marcada como projeto. Um assunto (a mensagem que abre a thread na
-- conversa com o orquestrador) pode levar o rótulo de um projeto, e uma memória pode valer só nele.
ALTER TABLE wiki_pages ADD COLUMN is_project INTEGER NOT NULL DEFAULT 0;
ALTER TABLE messages ADD COLUMN project_id TEXT;
ALTER TABLE memories ADD COLUMN project_id TEXT;
CREATE INDEX idx_memories_project ON memories(workspace_id, project_id);

-- Decisão com opções (kind 'decision'): o agente propõe 2 a 4 caminhos, um recomendado; a pessoa
-- escolhe um (chosen_option) ou escreve outra coisa (decision_note).
ALTER TABLE approvals ADD COLUMN options_json TEXT;
ALTER TABLE approvals ADD COLUMN chosen_option INTEGER;
