// CADASTRO DE USUÁRIOS E RESERVAS //

const express = require("express");
const cors = require("cors");
const db = require("./db");
const app = express();

// Sites que podem chamar esta API pelo navegador.
// Em produção, defina ORIGENS_PERMITIDAS (separadas por vírgula).
const origensPermitidas = (process.env.ORIGENS_PERMITIDAS || "http://localhost:5500,http://127.0.0.1:5500")
  .split(",")
  .map(o => o.trim())
  .filter(Boolean);

app.use(cors({
  origin(origin, callback) {
    // Sem "origin" = curl, Postman ou chamadas de servidor (não é um site no navegador)
    if (!origin || origensPermitidas.includes(origin)) return callback(null, true);
    callback(null, false);
  },
  methods: ["GET", "POST", "DELETE"]
}));
app.use(express.json());

// ---------- AUTENTICAÇÃO (nome + CPF) ----------

const crypto = require("crypto");
const QRCode = require("qrcode");
const { gerarPixCopiaECola } = require("./pix");

const DIAS_SESSAO = 30;
const PRECO_DIARIA = Number(process.env.PRECO_DIARIA || 0);
const PRAZO_PAGAMENTO_MIN = Number(process.env.PRAZO_PAGAMENTO_MIN || 30);
const ADMIN_CHAVE = process.env.ADMIN_CHAVE || "";

const soNumeros = t => String(t || "").replace(/\D/g, "");

// "João  da Silva" -> "joao da silva"
function normalizarNome(t) {
  return String(t || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .toLowerCase().replace(/\s+/g, " ").trim();
}

// Confere os dígitos verificadores do CPF
function cpfValido(cpf) {
  if (!/^\d{11}$/.test(cpf) || /^(\d)\1{10}$/.test(cpf)) return false;
  for (const tam of [9, 10]) {
    let soma = 0;
    for (let i = 0; i < tam; i++) soma += Number(cpf[i]) * (tam + 1 - i);
    if ((soma * 10) % 11 % 10 !== Number(cpf[tam])) return false;
  }
  return true;
}

function criarSessao(usuarioId) {
  const token = crypto.randomBytes(32).toString("hex");
  const expira = new Date(Date.now() + DIAS_SESSAO * 86400000).toISOString();
  db.prepare("INSERT INTO sessoes (token, usuario_id, expira_em) VALUES (?, ?, ?)").run(token, usuarioId, expira);
  return token;
}

const publico = u => ({ id: u.id, nome: u.nome, telefone: u.telefone });

// Exige login: lê "Authorization: Bearer <token>"
function exigirLogin(req, res, next) {
  const token = (req.headers.authorization || "").replace(/^Bearer\s+/i, "");
  const usuario = token && db.prepare(`
    SELECT u.* FROM sessoes s JOIN usuarios u ON u.id = s.usuario_id
    WHERE s.token = ? AND s.expira_em > ?`).get(token, new Date().toISOString());

  if (!usuario) return res.status(401).json({ erro: "Faça login para continuar." });
  req.usuario = usuario;
  req.token = token;
  next();
}

// Limita tentativas de login por IP (10 a cada 15 min) para ninguém ficar chutando CPFs
const tentativas = new Map();
function limitarTentativas(req, res, next) {
  const agora = Date.now();
  const lista = (tentativas.get(req.ip) || []).filter(t => agora - t < 15 * 60000);
  if (lista.length >= 10) return res.status(429).json({ erro: "Muitas tentativas. Aguarde alguns minutos." });
  lista.push(agora);
  tentativas.set(req.ip, lista);
  next();
}

app.post("/auth/cadastro", limitarTentativas, (req, res) => {
  const nome = String(req.body?.nome || "").trim().replace(/\s+/g, " ");
  const telefone = String(req.body?.telefone || "").trim();
  const cpf = soNumeros(req.body?.cpf);

  if (nome.length < 3 || !soNumeros(telefone) || !cpf) {
    return res.status(400).json({ erro: "Informe nome, telefone e CPF." });
  }
  if (soNumeros(telefone).length < 10) return res.status(400).json({ erro: "Telefone inválido." });
  if (!cpfValido(cpf)) return res.status(400).json({ erro: "CPF inválido." });
  if (db.prepare("SELECT 1 FROM usuarios WHERE cpf = ?").get(cpf)) {
    return res.status(409).json({ erro: "Este CPF já tem cadastro. Use a opção Entrar." });
  }

  const { lastInsertRowid } = db
    .prepare("INSERT INTO usuarios (nome, nome_norm, telefone, cpf) VALUES (?, ?, ?, ?)")
    .run(nome, normalizarNome(nome), telefone, cpf);

  const usuario = db.prepare("SELECT * FROM usuarios WHERE id = ?").get(lastInsertRowid);
  res.status(201).json({ token: criarSessao(usuario.id), usuario: publico(usuario) });
});

app.post("/auth/login", limitarTentativas, (req, res) => {
  const nome = normalizarNome(req.body?.nome);
  const cpf = soNumeros(req.body?.cpf);

  const usuario = db.prepare("SELECT * FROM usuarios WHERE cpf = ? AND nome_norm = ?").get(cpf, nome);
  if (!usuario) return res.status(401).json({ erro: "Nome ou CPF não conferem." });

  res.json({ token: criarSessao(usuario.id), usuario: publico(usuario) });
});

app.get("/auth/eu", exigirLogin, (req, res) => res.json({ usuario: publico(req.usuario) }));

app.post("/auth/logout", exigirLogin, (req, res) => {
  db.prepare("DELETE FROM sessoes WHERE token = ?").run(req.token);
  res.json({ mensagem: "Sessão encerrada." });
});

// ---------- RESERVAS ----------

const ESPACOS = ["Chácara Riveira", "Vila Gilda"];

// Reservas pendentes cujo prazo de pagamento acabou liberam a data
function expirarPendentes() {
  db.prepare("UPDATE reservas SET status = 'expirada' WHERE status = 'pendente' AND expira_em < ?")
    .run(new Date().toISOString());
  db.prepare("DELETE FROM sessoes WHERE expira_em < ?").run(new Date().toISOString());
}

// Data de hoje no formato AAAA-MM-DD (horário local)
function hojeISO() {
  const d = new Date();
  const mes = String(d.getMonth() + 1).padStart(2, "0");
  const dia = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${mes}-${dia}`;
}

// Confere se a string é uma data real no formato AAAA-MM-DD
function dataValida(texto) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(texto)) return false;
  const [ano, mes, dia] = texto.split("-").map(Number);
  const d = new Date(ano, mes - 1, dia);
  return d.getFullYear() === ano && d.getMonth() === mes - 1 && d.getDate() === dia;
}

// Quantidade de dias entre duas datas AAAA-MM-DD, contando entrada e saída (10 a 12 = 3)
const MAX_DIAS = 30;
function contarDias(inicio, fim) {
  return Math.round((Date.parse(fim + "T00:00:00Z") - Date.parse(inicio + "T00:00:00Z")) / 86400000) + 1;
}

const COLS_RESERVA = "id, espaco, data_inicio AS dataInicio, data_fim AS dataFim, dias, valor, status, expira_em AS expiraEm";

// Lista PÚBLICA (usada pelo calendário): só espaço e período, sem dados de pessoas
app.get("/reservas", (req, res) => {
  expirarPendentes();
  const { espaco } = req.query;
  const where = espaco ? "AND espaco = ?" : "";
  res.json(db.prepare(
    `SELECT id, espaco, data_inicio AS dataInicio, data_fim AS dataFim, status
     FROM reservas WHERE status != 'expirada' ${where} ORDER BY data_inicio`
  ).all(...(espaco ? [espaco] : [])));
});

// Reservas da pessoa logada
app.get("/minhas-reservas", exigirLogin, (req, res) => {
  expirarPendentes();
  res.json(db.prepare(`SELECT ${COLS_RESERVA} FROM reservas WHERE usuario_id = ? ORDER BY data_inicio DESC`)
    .all(req.usuario.id));
});

// Cria a reserva só se o período não encostar em outra ativa (transação = sem corrida entre duas pessoas)
const inserirReserva = db.transaction((usuarioId, espaco, inicio, fim, dias, valor, expiraEm) => {
  const conflito = db.prepare(
    `SELECT 1 FROM reservas WHERE espaco = ? AND status IN ('pendente', 'paga')
     AND data_inicio <= ? AND data_fim >= ?`).get(espaco, fim, inicio);
  if (conflito) return null;
  return db.prepare(
    "INSERT INTO reservas (usuario_id, espaco, data_inicio, data_fim, dias, valor, expira_em) VALUES (?, ?, ?, ?, ?, ?, ?)"
  ).run(usuarioId, espaco, inicio, fim, dias, valor, expiraEm).lastInsertRowid;
});

// Criar reserva (precisa estar logado; nome e telefone vêm da conta). dataFim é opcional (= 1 dia)
app.post("/reservas", exigirLogin, async (req, res) => {
  const { espaco, dataInicio } = req.body || {};
  const dataFim = req.body?.dataFim || dataInicio;

  if (!espaco || !dataInicio) return res.status(400).json({ erro: "espaco e dataInicio são obrigatórios." });
  if (!ESPACOS.includes(espaco)) {
    return res.status(400).json({ erro: `Espaço inválido. Use: ${ESPACOS.join(" ou ")}.` });
  }
  if (!dataValida(dataInicio) || !dataValida(dataFim)) {
    return res.status(400).json({ erro: "Data inválida. Use o formato AAAA-MM-DD." });
  }
  if (dataInicio < hojeISO()) return res.status(400).json({ erro: "Não é possível reservar uma data que já passou." });
  if (dataFim < dataInicio) return res.status(400).json({ erro: "A saída não pode ser antes da entrada." });

  const dias = contarDias(dataInicio, dataFim);
  if (dias > MAX_DIAS) return res.status(400).json({ erro: `O máximo é ${MAX_DIAS} dias por reserva.` });
  if (!(PRECO_DIARIA > 0)) return res.status(500).json({ erro: "Preço da diária não configurado (PRECO_DIARIA)." });

  expirarPendentes();
  const valor = Math.round(PRECO_DIARIA * dias * 100) / 100;
  const expiraEm = new Date(Date.now() + PRAZO_PAGAMENTO_MIN * 60000).toISOString();

  const id = inserirReserva(req.usuario.id, espaco, dataInicio, dataFim, dias, valor, expiraEm);
  if (!id) return res.status(409).json({ erro: "Esse espaço já está reservado em um ou mais dias desse período." });

  try {
    const pixCopiaECola = gerarPixCopiaECola({
      chave: process.env.PIX_CHAVE,
      valor,
      nome: process.env.PIX_NOME,
      cidade: process.env.PIX_CIDADE,
      txid: "NINO" + id
    });
    const qrCode = await QRCode.toDataURL(pixCopiaECola, { margin: 1, width: 440 });
    res.status(201).json({ id, espaco, dataInicio, dataFim, dias, valor, status: "pendente", expiraEm, pixCopiaECola, qrCode });
  } catch (erro) {
    db.prepare("DELETE FROM reservas WHERE id = ?").run(id); // não deixa reserva sem Pix
    res.status(500).json({ erro: "Não foi possível gerar o Pix. Confira as variáveis PIX_* no .env." });
  }
});

// Cancelar: só o dono da reserva
app.delete("/reservas/:id", exigirLogin, (req, res) => {
  const { changes } = db.prepare("DELETE FROM reservas WHERE id = ? AND usuario_id = ?")
    .run(Number(req.params.id), req.usuario.id);

  if (changes === 0) return res.status(404).json({ erro: "Reserva não encontrada." });
  res.json({ mensagem: "Reserva cancelada." });
});

// ADMIN: confirmar pagamento (header "x-admin-chave" = ADMIN_CHAVE do .env)
function exigirAdmin(req, res, next) {
  const enviada = Buffer.from(String(req.headers["x-admin-chave"] || ""));
  const correta = Buffer.from(ADMIN_CHAVE);
  if (!ADMIN_CHAVE || enviada.length !== correta.length || !crypto.timingSafeEqual(enviada, correta)) {
    return res.status(403).json({ erro: "Acesso negado." });
  }
  next();
}

app.post("/admin/reservas/:id/confirmar", exigirAdmin, (req, res) => {
  const { changes } = db.prepare("UPDATE reservas SET status = 'paga' WHERE id = ? AND status != 'expirada'")
    .run(Number(req.params.id));
  if (changes === 0) return res.status(404).json({ erro: "Reserva não encontrada ou já expirada." });
  res.json({ mensagem: "Pagamento confirmado." });
});

app.get("/admin/reservas", exigirAdmin, (req, res) => {
  expirarPendentes();
  res.json(db.prepare(
    `SELECT r.id, r.espaco, r.data_inicio AS dataInicio, r.data_fim AS dataFim, r.dias, r.valor, r.status, u.nome, u.telefone, u.cpf
     FROM reservas r JOIN usuarios u ON u.id = r.usuario_id ORDER BY r.data_inicio`).all());
});

// api do clima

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

// Rota para consultar a previsão
app.get("/api/previsao", async (req, res) => {
    const { data } = req.query;

    if (!data || !dataValida(data)) {
        return res.status(400).json({
            erro: "Data inválida. Use AAAA-MM-DD."
        });
    }

    // Coordenadas provisórias: São Paulo
    const latitude = -23.5505;
    const longitude = -46.6333;

    try {
        const previsao = await consultarPrevisao(
            data,
            latitude,
            longitude
        );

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
