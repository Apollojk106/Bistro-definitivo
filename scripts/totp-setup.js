const { generateSecret, generateURI } = require('otplib');
const qrcode = require('qrcode');

const issuer = 'Bistrô 3 Irmãos';
const label = process.env.ADMIN_USER || 'admin';

(async () => {
  const secret = generateSecret();
  const uri = generateURI({ issuer, label, secret });

  console.log('');
  console.log('1) Copie esta linha para o arquivo .env:');
  console.log('');
  console.log(`ADMIN_TOTP_SECRET=${secret}`);
  console.log('');
  console.log('2) Abra o Microsoft Authenticator → Adicionar conta → Foto (escaneie o QR abaixo):');
  console.log('');
  try {
    const qr = await qrcode.toString(uri, { type: 'terminal', small: true, errorCorrectionLevel: 'M' });
    console.log(qr);
  } catch {
    console.log('Não foi possível desenhar o QR no terminal.');
  }
  console.log('');
  console.log('Se o QR não aparecer ou não funcionar, escolha "Inserir chave manualmente" e use:');
  console.log(secret);
  console.log('');
  console.log('3) Salve o .env e reinicie o servidor (Ctrl+C e node server.js).');
  console.log('');
})();
