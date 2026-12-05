-- O agente criador saiu: quem conduz a configuração é o orquestrador de cada pessoa. Os criadores que
-- existiam são apagados como qualquer agente apagado pela tela (trabalhos e permissões caem em cascata;
-- as mensagens antigas ficam). A coluna agents.system_kind fica sem uso.
DELETE FROM channel_members WHERE member_type = 'agent' AND member_id IN (SELECT id FROM agents WHERE system_kind = 'builder');
DELETE FROM agents WHERE system_kind = 'builder';
