-- Drive sem R2: o conteúdo dos arquivos fica no computador do dono do time (pelo runner) ou,
-- para anexos pequenos e arquivos na fila de espera, em pedaços no próprio banco.

ALTER TABLE files RENAME COLUMN r2_key TO storage_key;
-- 'r2' (instalações antigas), 'db' (pedaços em file_chunks) ou 'runner' (pasta do Drive no computador).
ALTER TABLE files ADD COLUMN storage TEXT NOT NULL DEFAULT 'r2';
-- Trabalho pendente para o computador do Drive: 'store' (buscar o conteúdo e guardar) ou
-- 'relocate' (renomear/mover o arquivo no disco para acompanhar o nome e a pasta).
ALTER TABLE files ADD COLUMN sync TEXT;
-- Arquivo guardado no computador com uma cópia temporária completa em file_chunks.
ALTER TABLE files ADD COLUMN cached_at INTEGER;
-- Alguém pediu o conteúdo: o computador do Drive deve mandar a cópia temporária.
ALTER TABLE files ADD COLUMN fetch_at INTEGER;
CREATE INDEX idx_files_storage ON files(workspace_id, storage);

-- Sem chave estrangeira: os pedaços são gravados antes da linha do arquivo. Órfãos saem na limpeza periódica.
CREATE TABLE file_chunks (
  file_id TEXT NOT NULL,
  seq INTEGER NOT NULL,
  data BLOB NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (file_id, seq)
);
CREATE INDEX idx_file_chunks_age ON file_chunks(created_at);

-- Arquivos apagados na interface que ainda precisam sair do disco do computador do Drive.
CREATE TABLE drive_deletes (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES workspaces(id) ON DELETE CASCADE,
  storage_key TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX idx_drive_deletes_ws ON drive_deletes(workspace_id, created_at);

-- Runner que guarda o Drive (um computador do dono do time).
ALTER TABLE workspaces ADD COLUMN drive_runner_id TEXT;
