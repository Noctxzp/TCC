// Banco de dados SQLite (arquivo único: dados.db)
const Database = require("better-sqlite3");
const path = require("path");

const db = new Database(process.env.DB_ARQUIVO || path.join(__dirname, "dados.db"));
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

// Migração: guarda as tabelas da versão antiga (sem CPF) em vez de apagar
const colunas = tabela => db.prepare(`PRAGMA table_info(${tabela})`).all().map(c => c.name);
if (colunas("usuarios").includes("email")) db.exec("ALTER TABLE usuarios RENAME TO usuarios_antigo");
// Reservas de um dia só (coluna "data") ou sem usuário: guarda a tabela antiga e cria a nova
if (colunas("reservas").length && !colunas("reservas").includes("data_fim")) {
  db.exec("DROP INDEX IF EXISTS ux_reserva_ativa");
  db.exec(`ALTER TABLE reservas RENAME TO reservas_antiga_${Date.now()}`);
}

db.exec(`
  CREATE TABLE IF NOT EXISTS usuarios (
    id        INTEGER PRIMARY KEY AUTOINCREMENT,
    nome      TEXT NOT NULL,
    nome_norm TEXT NOT NULL,              -- nome sem acento/maiúscula, usado no login
    telefone  TEXT NOT NULL,
    cpf       TEXT NOT NULL UNIQUE,       -- somente números
    criado_em TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  );

  CREATE TABLE IF NOT EXISTS sessoes (
    token      TEXT PRIMARY KEY,
    usuario_id INTEGER NOT NULL REFERENCES usuarios(id) ON DELETE CASCADE,
    expira_em  TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS reservas (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    usuario_id INTEGER NOT NULL REFERENCES usuarios(id),
    espaco     TEXT NOT NULL CHECK (espaco IN ('Chácara Riveira', 'Vila Gilda')),
    data_inicio TEXT NOT NULL CHECK (data_inicio GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
    data_fim    TEXT NOT NULL CHECK (data_fim GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]' AND data_fim >= data_inicio),
    dias       INTEGER NOT NULL CHECK (dias >= 1),   -- entrada e saída contam como diárias
    valor      REAL NOT NULL,
    status     TEXT NOT NULL DEFAULT 'pendente' CHECK (status IN ('pendente', 'paga', 'expirada')),
    expira_em  TEXT NOT NULL,             -- prazo para pagar
    criado_em  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  );

  -- Conflito de períodos é checado no servidor (dentro de uma transação)
  CREATE INDEX IF NOT EXISTS idx_reservas_periodo ON reservas (espaco, data_inicio, data_fim);
`);

module.exports = db;
