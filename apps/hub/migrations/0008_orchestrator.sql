-- Orquestrador: o assistente pessoal passa a delegar a ajudantes temporários.
-- Um ajudante é um trabalho filho que roda com o próprio agente orquestrador; a função fica aqui.
ALTER TABLE jobs ADD COLUMN helper_role TEXT;

-- O assistente pessoal agora se chama Puxi. Só renomeia quem ainda tem o nome padrão.
UPDATE agents SET name = 'Puxi', role = 'Orquestrador'
 WHERE is_assistant = 1 AND (name = 'Assistente' OR name LIKE 'Assistente de %');
