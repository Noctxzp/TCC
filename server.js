// CADASTRO DE USUÁRIOS E RESERVAS //

require("dotenv").config();
const express = require("express");
const cors = require("cors");
const QRCode = require("qrcode");
const nodemailer = require("nodemailer");
const db = require("./db");
const { gerarPixCopiaECola } = require("./pix");

const app = express();

// Helpers de Promise para sqlite3
function dbGet(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => (err ? reject(err) : resolve(row)));
  });
}

function dbAll(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => (err ? reject(err) : resolve(rows)));
  });
}

function dbRun(sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function (err) {
      if (err) return reject(err);
      resolve({ lastID: this.lastID, changes: this.changes });
    });
  });
}

// Sites que podem chamar esta API pelo navegador.
const origensPermitidas = (process.env.ORIGENS_PERMITIDAS || "http://localhost:5500,http://127.0.0.1:5500")
  .split(",")
  .map(o => o.trim())
  .filter(Boolean);

app.use(cors({
  origin(origin, callback) {
    if (!origin || origensPermitidas.includes(origin)) return callback(null, true);
    callback(null, false);
  },
  methods: ["GET", "POST", "PATCH", "DELETE"]
}));
app.use(express.json());

// ---------- CONFIGURAÇÃO E-MAIL ----------

const smtpTransport = (process.env.SMTP_HOST && process.env.SMTP_USER && process.env.SMTP_PASS)
  ? nodemailer.createTransport({
      host: process.env.SMTP_HOST,
      port: Number(process.env.SMTP_PORT) || 587,
      secure: Number(process.env.SMTP_PORT) === 465,
      auth: {
        user: process.env.SMTP_USER,
        pass: process.env.SMTP_PASS
      }
    })
  : null;

async function enviarEmailConfirmacao(reserva) {
  const destino = process.env.EMAIL_NOTIFICACAO_DESTINO;
  if (!smtpTransport || !destino) {
    console.warn("E-mail não enviado: confira SMTP_HOST, SMTP_USER, SMTP_PASS e EMAIL_NOTIFICACAO_DESTINO no .env");
    return;
  }

  const valorFormatado = Number(reserva.valor).toLocaleString("pt-BR", {
    style: "currency",
    currency: "BRL"
  });

  await smtpTransport.sendMail({
    from: process.env.SMTP_USER,
    to: destino,
    subject: `Nino Clube — Pagamento confirmado (#${reserva.id})`,
    text: [
      `Pagamento confirmado para a reserva #${reserva.id}.`,
      `Espaço: ${reserva.espaco}`,
      `Data: ${reserva.data}`,
      `Valor: ${valorFormatado}`,
      `Cliente: ${reserva.nome}`,
      `Telefone: ${reserva.telefone}`,
      `CPF: ${reserva.cpf || "Não informado"}`
    ].join("\n")
  });

  console.log(`E-mail de confirmação enviado para ${destino} (reserva #${reserva.id}).`);
}

// ---------- CONFIGURAÇÃO PIX & VALORES ----------

const VALORES_ESPACOS = {
  "Chácara Riveira": 1.5,
  "Vila Gilda": 1.5
};

const PIX_CONFIG = {
  chave: process.env.PIX_CHAVE || "11947178931",
  nomeRecebedor: process.env.PIX_NOME || "Richard Teixeira",
  cidade: process.env.PIX_CIDADE || "SAO PAULO"
};

const TEMPO_EXPIRACAO_MINUTOS = Number(process.env.PRAZO_PAGAMENTO_MIN) || 30;

function formatarUsuario(row) {
  if (!row) return null;
  return {
    id: row.id,
    nome: row.nome,
    email: row.email,
    telefone: row.telefone,
    criadoEm: row.criado_em
  };
}

function formatarReserva(row) {
  if (!row) return null;
  return {
    id: row.id,
    usuarioId: row.usuario_id,
    nome: row.nome,
    telefone: row.telefone,
    cpf: row.cpf,
    espaco: row.espaco,
    data: row.data,
    status: row.status,
    valor: row.valor,
    expiraEm: row.expira_em,
    pixCopiaECola: row.pix_copia_e_cola,
    qrCode: row.qr_code,
    criadoEm: row.criado_em
  };
}

// ---------- USUÁRIOS ----------

app.get("/usuarios", async (req, res) => {
  try {
    const rows = await dbAll("SELECT * FROM usuarios ORDER BY id ASC");
    res.json(rows.map(formatarUsuario));
  } catch (erro) {
    res.status(500).json({ erro: "Erro ao buscar usuários." });
  }
});

app.get("/usuarios/:id", async (req, res) => {
  try {
    const id = Number(req.params.id);
    const row = await dbGet("SELECT * FROM usuarios WHERE id = ?", [id]);

    if (!row) return res.status(404).json({ erro: "Usuário não encontrado." });
    res.json(formatarUsuario(row));
  } catch (erro) {
    res.status(500).json({ erro: "Erro ao buscar usuário." });
  }
});

app.post("/usuarios", async (req, res) => {
  try {
    const { nome, email, telefone } = req.body || {};

    if (!nome || !email || !telefone) {
      return res.status(400).json({ erro: "nome, email e telefone são obrigatórios." });
    }

    const emailLimpo = String(email).trim().toLowerCase();
    const existente = await dbGet("SELECT id FROM usuarios WHERE LOWER(email) = ?", [emailLimpo]);
    if (existente) {
      return res.status(409).json({ erro: "E-mail já cadastrado." });
    }

    const criadoEm = new Date().toISOString();
    const info = await dbRun(
      "INSERT INTO usuarios (nome, email, telefone, criado_em) VALUES (?, ?, ?, ?)",
      [String(nome).trim(), String(email).trim(), String(telefone).trim(), criadoEm]
    );

    const novo = await dbGet("SELECT * FROM usuarios WHERE id = ?", [info.lastID]);
    res.status(201).json(formatarUsuario(novo));
  } catch (erro) {
    res.status(500).json({ erro: "Erro ao cadastrar usuário." });
  }
});

app.delete("/usuarios/:id", async (req, res) => {
  try {
    const id = Number(req.params.id);
    const info = await dbRun("DELETE FROM usuarios WHERE id = ?", [id]);

    if (info.changes === 0) return res.status(404).json({ erro: "Usuário não encontrado." });

    res.json({ mensagem: "Usuário removido." });
  } catch (erro) {
    res.status(500).json({ erro: "Erro ao remover usuário." });
  }
});

// ---------- RESERVAS ----------

const ESPACOS = ["Chácara Riveira", "Vila Gilda"];

function hojeISO() {
  const d = new Date();
  const mes = String(d.getMonth() + 1).padStart(2, "0");
  const dia = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${mes}-${dia}`;
}

function dataValida(texto) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(texto)) return false;
  const [ano, mes, dia] = texto.split("-").map(Number);
  const d = new Date(ano, mes - 1, dia);
  return d.getFullYear() === ano && d.getMonth() === mes - 1 && d.getDate() === dia;
}

async function limparReservasExpiradas() {
  const agoraISO = new Date().toISOString();
  await dbRun(
    "DELETE FROM reservas WHERE status = 'pendente' AND expira_em <= ?",
    [agoraISO]
  );
}

app.get("/reservas", async (req, res) => {
  try {
    await limparReservasExpiradas();
    const { espaco, data } = req.query;

    let sql = "SELECT * FROM reservas WHERE 1=1";
    const params = [];

    if (espaco) {
      sql += " AND espaco = ?";
      params.push(espaco);
    }
    if (data) {
      sql += " AND data = ?";
      params.push(data);
    }

    sql += " ORDER BY id DESC";
    const rows = await dbAll(sql, params);
    res.json(rows.map(formatarReserva));
  } catch (erro) {
    res.status(500).json({ erro: "Erro ao listar reservas." });
  }
});

app.get("/reservas/:id", async (req, res) => {
  try {
    await limparReservasExpiradas();
    const id = Number(req.params.id);
    const row = await dbGet("SELECT * FROM reservas WHERE id = ?", [id]);

    if (!row) return res.status(404).json({ erro: "Reserva não encontrada." });
    res.json(formatarReserva(row));
  } catch (erro) {
    res.status(500).json({ erro: "Erro ao buscar reserva." });
  }
});

app.post("/reservas", async (req, res) => {
  try {
    await limparReservasExpiradas();
    const { nome, telefone, cpf, espaco, data } = req.body || {};

    if (!nome || !telefone || !espaco || !data) {
      return res.status(400).json({ erro: "nome, telefone, espaco e data são obrigatórios." });
    }
    if (!ESPACOS.includes(espaco)) {
      return res.status(400).json({ erro: `Espaço inválido. Use: ${ESPACOS.join(" ou ")}.` });
    }
    if (!dataValida(data)) {
      return res.status(400).json({ erro: "Data inválida. Use o formato AAAA-MM-DD." });
    }
    if (data < hojeISO()) {
      return res.status(400).json({ erro: "Não é possível reservar uma data que já passou." });
    }

    const conflito = await dbGet(
      "SELECT id FROM reservas WHERE espaco = ? AND data = ?",
      [espaco, data]
    );

    if (conflito) {
      return res.status(409).json({ erro: "Esse espaço já está reservado nessa data." });
    }

    const valor = VALORES_ESPACOS[espaco];
    const expiraEm = new Date(Date.now() + TEMPO_EXPIRACAO_MINUTOS * 60 * 1000).toISOString();
    const criadoEm = new Date().toISOString();
    const cpfLimpo = cpf ? String(cpf).trim() : "";

    const usuarioRow = await dbGet(
      "SELECT id FROM usuarios WHERE telefone = ?",
      [String(telefone).trim()]
    );
    const usuarioId = usuarioRow ? usuarioRow.id : null;

    const info = await dbRun(
      `INSERT INTO reservas (
        usuario_id, nome, telefone, cpf, espaco, data,
        status, valor, expira_em, pix_copia_e_cola, qr_code, criado_em
      ) VALUES (?, ?, ?, ?, ?, ?, 'pendente', ?, ?, '', '', ?)`,
      [
        usuarioId,
        String(nome).trim(),
        String(telefone).trim(),
        cpfLimpo,
        espaco,
        data,
        valor,
        expiraEm,
        criadoEm
      ]
    );

    const id = info.lastID;
    const pixCopiaECola = gerarPixCopiaECola({
      chave: PIX_CONFIG.chave,
      valor,
      nome: PIX_CONFIG.nomeRecebedor,
      cidade: PIX_CONFIG.cidade,
      txid: `RESERVA${id}`
    });
    const qrCode = await QRCode.toDataURL(pixCopiaECola, { width: 220, margin: 1 });

    await dbRun(
      "UPDATE reservas SET pix_copia_e_cola = ?, qr_code = ? WHERE id = ?",
      [pixCopiaECola, qrCode, id]
    );

    const salva = await dbGet("SELECT * FROM reservas WHERE id = ?", [id]);
    res.status(201).json(formatarReserva(salva));
  } catch (erro) {
    res.status(500).json({ erro: "Erro ao gerar os dados de pagamento Pix." });
  }
});

app.patch("/reservas/:id/confirmar", async (req, res) => {
  try {
    await limparReservasExpiradas();
    const id = Number(req.params.id);
    const reserva = await dbGet("SELECT * FROM reservas WHERE id = ?", [id]);

    if (!reserva) {
      return res.status(404).json({ erro: "Reserva não encontrada." });
    }

    const jaConfirmada = reserva.status === "confirmado";

    if (!jaConfirmada) {
      await dbRun(
        "UPDATE reservas SET status = 'confirmado', expira_em = NULL WHERE id = ?",
        [id]
      );
    }

    const atualizada = await dbGet("SELECT * FROM reservas WHERE id = ?", [id]);

    if (!jaConfirmada) {
      try {
        await enviarEmailConfirmacao(formatarReserva(atualizada));
      } catch (errEmail) {
        console.error("Falha ao enviar e-mail de confirmação:", errEmail.message);
      }
    }

    res.json(formatarReserva(atualizada));
  } catch (erro) {
    res.status(500).json({ erro: "Erro ao confirmar pagamento da reserva." });
  }
});

app.delete("/reservas/:id", async (req, res) => {
  try {
    const id = Number(req.params.id);
    const info = await dbRun("DELETE FROM reservas WHERE id = ?", [id]);

    if (info.changes === 0) return res.status(404).json({ erro: "Reserva não encontrada." });

    res.json({ mensagem: "Reserva cancelada." });
  } catch (erro) {
    res.status(500).json({ erro: "Erro ao cancelar reserva." });
  }
});

// ---------- API DO CLIMA ----------

async function consultarPrevisao(data, latitude, longitude) {
  const parametros = new URLSearchParams({
    latitude: latitude,
    longitude: longitude,
    daily: [
      "temperature_2m_max",
      "temperature_2m_min",
      "precipitation_probability_max",
      "precipitation_sum",
      "weather_code"
    ].join(","),
    timezone: "America/Sao_Paulo",
    start_date: data,
    end_date: data
  });

  const resposta = await fetch(
    `https://api.open-meteo.com/v1/forecast?${parametros}`
  );

  if (!resposta.ok) {
    throw new Error("Não foi possível consultar a previsão.");
  }

  const resultado = await resposta.json();

  if (!resultado.daily || !resultado.daily.time ||
      resultado.daily.time.length === 0) {
    throw new Error("Previsão indisponível para esta data.");
  }

  return {
    data: resultado.daily.time[0],
    temperaturaMaxima: resultado.daily.temperature_2m_max[0],
    temperaturaMinima: resultado.daily.temperature_2m_min[0],
    chanceDeChuva: resultado.daily.precipitation_probability_max[0],
    chuvaEmMm: resultado.daily.precipitation_sum[0],
    codigoClima: resultado.daily.weather_code[0]
  };
}

app.get("/api/previsao", async (req, res) => {
  const { data } = req.query;

  if (!data || !dataValida(data)) {
    return res.status(400).json({
      erro: "Data inválida. Use AAAA-MM-DD."
    });
  }

  const latitude = -23.5505;
  const longitude = -46.6333;

  try {
    const previsao = await consultarPrevisao(data, latitude, longitude);
    res.json(previsao);
  } catch (erro) {
    res.status(500).json({
      erro: erro.message
    });
  }
});

app.listen(3000, () => {
  console.log("Servidor rodando em http://localhost:3000");
});
