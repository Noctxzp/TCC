const QRCode = require("qrcode");
const { gerarPixCopiaECola } = require("./pix");

const valor = Number(process.argv[2] || "1.00");

const codigo = gerarPixCopiaECola({
  chave: process.env.PIX_CHAVE,
  valor,
  nome: process.env.PIX_NOME,
  cidade: process.env.PIX_CIDADE
});

console.log("\nCopia e cola:\n" + codigo + "\n");
QRCode.toString(codigo, { type: "terminal", small: true }).then(qr => console.log(qr));
