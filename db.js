const path = require("path");
const sqlite3 = require("sqlite3").verbose();

const dbPath = path.join(__dirname, "nino_clube.db");
const db = new sqlite3.Database(dbPath);

db.serialize(() => {
  db.run("PRAGMA journal_mode = WAL");
  db.run("PRAGMA foreign_keys = ON");

  db.run(`
    CREATE TABLE IF NOT EXISTS usuarios (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      nome TEXT NOT NULL,
      email TEXT NOT NULL UNIQUE,
      telefone TEXT NOT NULL,
      criado_em TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS reservas (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      usuario_id INTEGER,
      nome TEXT NOT NULL,
      telefone TEXT NOT NULL,
      cpf TEXT NOT NULL DEFAULT '',
      espaco TEXT NOT NULL,
      data TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pendente',
      valor REAL NOT NULL,
      expira_em TEXT NOT NULL,
      pix_copia_e_cola TEXT NOT NULL,
      qr_code TEXT NOT NULL,
      criado_em TEXT NOT NULL DEFAULT (datetime('now')),
      FOREIGN KEY (usuario_id) REFERENCES usuarios(id)
    )
  `);

  db.run("CREATE INDEX IF NOT EXISTS idx_reservas_espaco_data ON reservas (espaco, data)");

  db.get("SELECT COUNT(*) AS total FROM usuarios", (err, row) => {
    if (err) {
      console.error("Erro ao contar usuários:", err);
      return;
    }

    if (row && row.total === 0) {
      const inserir = db.prepare(`
        INSERT INTO usuarios (nome, email, telefone, criado_em)
        VALUES (?, ?, ?, ?)
      `);

      const seedUsuarios = [
        ["Richard Teixeira", "richard@gmail.com", "11987563468", new Date().toISOString()],
        ["Noemy portapilla", "noemy@gmail.com", "11934567896", new Date().toISOString()],
        ["Anthony Ferreira Rosembauer", "anthonyferreira@gmail.com", "11994207516", new Date().toISOString()],
        ["Leandro Pereira", "leandro@gmail.com", "11987654321", new Date().toISOString()],
        ["Guilherme Galdino", "guilherme@gmail.com", "11934209876", new Date().toISOString()]
      ];

      db.run("BEGIN TRANSACTION");
      for (const u of seedUsuarios) {
        inserir.run(u);
      }
      db.run("COMMIT");
      inserir.finalize();
    }
  });
});

module.exports = db;
