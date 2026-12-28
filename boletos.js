/* ══════════════════════════════════════════════════════════════
   BOLETOS — Contas a pagar da empresa (Douglas + quem tiver perfis.acesso_contas)
   Usado pelo index.html (Comissões → Caixa) e pelo mobile2.html (Financeiro).
   Depende dos globais já existentes nos dois arquivos: SUPA_URL, SUPA_KEY, tok(), toast().
   Tabela: contas_pagar (RLS contas_pode_acessar). Arquivos: bucket anexos, pasta boletos/.
   Ao marcar pago → RPC conta_pagar_pagar lança a saída no caixa_empresa (origem 'boleto').
   ══════════════════════════════════════════════════════════════ */
(function(){
'use strict';

const CATEGORIAS = ['Impostos','Energia','Água','Telefone/Internet','Aluguel','Contabilidade','Fornecedor','Marketing/Anúncios','Sistemas/Assinaturas','Cartão de crédito','Funcionários','Outros'];
// Centro de custo: só classifica a conta (o lançamento no Caixa da empresa continua igual)
const CENTROS = { empresa: '🏢 Empresa', casa: '🏠 Casa' };
const centroDe = c => c && c.centro_custo === 'casa' ? 'casa' : 'empresa';
const ST = { lista: [], carregado: false, hostId: null, opts: {}, verPagos: false, verFuturos: false, centro: 'todas' };

// ── utilitários ──
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const brl = v => 'R$ ' + Number(v || 0).toLocaleString('pt-BR', {minimumFractionDigits:2, maximumFractionDigits:2});
const hoje = () => { const d = new Date(); return new Date(d - d.getTimezoneOffset()*60000).toISOString().slice(0,10); };
const somaDias = (iso, n) => { const d = new Date(iso + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0,10); };
const diasAte = iso => Math.round((new Date(iso + 'T12:00:00Z') - new Date(hoje() + 'T12:00:00Z')) / 86400000);
const dtBR = iso => iso ? iso.slice(8,10) + '/' + iso.slice(5,7) + '/' + iso.slice(0,4) : '—';
const soDig = s => String(s || '').replace(/\D/g, '');
const aviso = (m, t) => { try { toast(m, t || 'ok'); } catch(e) { console.log(m); } };
const token = () => { try { return tok(); } catch(e) { return null; } };

// Quem pode usar as Contas a pagar: o Douglas e quem tiver perfis.acesso_contas = true (ex.: Leticia).
// O saldo do Caixa da empresa continua só do Douglas (isso é controlado no index.html / caixa_eh_dono).
function ehDono(){
  try { const p = (typeof _perfil !== 'undefined' && _perfil) || null; return !!(p && (p.acesso_contas === true || /^douglas/i.test(p.nome || ''))); }
  catch(e) { return false; }
}

async function rest(path, method = 'GET', body = null, prefer = null){
  const h = {'Content-Type':'application/json', 'apikey': SUPA_KEY, 'Authorization': 'Bearer ' + (token() || SUPA_KEY)};
  if (prefer) h['Prefer'] = prefer; else if (method === 'POST') h['Prefer'] = 'return=representation';
  const r = await fetch(SUPA_URL + '/rest/v1/' + path, {method, headers: h, body: body ? JSON.stringify(body) : null});
  const t = await r.text();
  if (!r.ok) {
    let msg = t; try { const j = JSON.parse(t); msg = j.message || t; } catch(e) {}
    if (/contas_pagar_linha_uniq/.test(msg)) msg = 'Esse boleto já está cadastrado (mesma linha digitável).';
    throw new Error(msg);
  }
  return t ? JSON.parse(t) : null;
}

// ══════════════════════════════════════════════════════════════
// VALIDAÇÃO DA LINHA DIGITÁVEL (FEBRABAN) — não depende da IA
// ══════════════════════════════════════════════════════════════
function mod10(num){
  let soma = 0, peso = 2;
  for (let i = num.length - 1; i >= 0; i--) {
    let p = parseInt(num[i], 10) * peso;
    if (p > 9) p = Math.floor(p / 10) + (p % 10);
    soma += p; peso = peso === 2 ? 1 : 2;
  }
  return (10 - (soma % 10)) % 10;
}
function mod11Bancario(num){
  let soma = 0, peso = 2;
  for (let i = num.length - 1; i >= 0; i--) { soma += parseInt(num[i], 10) * peso; peso = peso === 9 ? 2 : peso + 1; }
  const dv = 11 - (soma % 11);
  return (dv === 0 || dv === 10 || dv === 11) ? 1 : dv;
}
function mod11Arrecadacao(num){
  let soma = 0, peso = 2;
  for (let i = num.length - 1; i >= 0; i--) { soma += parseInt(num[i], 10) * peso; peso = peso === 9 ? 2 : peso + 1; }
  const r = soma % 11;
  return (r === 0 || r === 1) ? 0 : 11 - r;
}
function fatorParaData(fator){
  if (!fator) return null;
  const base = (iso, n) => somaDias(iso, n);
  const antiga = base('1997-10-07', fator);
  if (fator < 1000) return antiga;
  const nova = base('2025-02-22', fator - 1000);   // fator reiniciou em 22/02/2025
  return Math.abs(diasAte(nova)) <= Math.abs(diasAte(antiga)) ? nova : antiga;
}
/** Analisa linha digitável (47/48 dígitos) ou código de barras (44). */
function analisarLinha(entrada){
  const d = soDig(entrada);
  const r = { ok: false, tipo: null, erro: '', valor: null, vencimento: null, linha: d, barras: null };
  if (!d) { r.erro = 'vazia'; return r; }
  if (d.length === 47) {
    r.tipo = 'bancario';
    const c1 = d.slice(0,9), c2 = d.slice(10,20), c3 = d.slice(21,31);
    if (mod10(c1) !== +d[9] || mod10(c2) !== +d[20] || mod10(c3) !== +d[31]) {
      r.erro = d[0] === '8'
        ? 'Parece uma guia (DAS, DARF, conta de consumo), que tem 48 números — esta linha tem 47, está faltando um número.'
        : 'Algum número da linha digitável está errado (os dígitos de conferência não batem).';
      return r;
    }
    const barras = d.slice(0,4) + d[32] + d.slice(33,47) + d.slice(4,9) + d.slice(10,20) + d.slice(21,31);
    if (mod11Bancario(barras.slice(0,4) + barras.slice(5)) !== +barras[4]) { r.erro = 'Dígito geral do boleto não confere.'; return r; }
    r.barras = barras;
  } else if (d.length === 48) {
    r.tipo = 'arrecadacao';
    if (d[0] !== '8') { r.erro = 'Linha de 48 dígitos deveria começar com 8.'; return r; }
    const ref = d[2], fn = (ref === '6' || ref === '7') ? mod10 : mod11Arrecadacao;
    let barras = '';
    for (let i = 0; i < 4; i++) {
      const bloco = d.slice(i*12, i*12 + 11), dv = +d[i*12 + 11];
      if (fn(bloco) !== dv) { r.erro = 'O bloco ' + (i+1) + ' da linha digitável está com algum número errado.'; return r; }
      barras += bloco;
    }
    r.barras = barras;
  } else if (d.length === 44) {
    r.barras = d; r.tipo = d[0] === '8' ? 'arrecadacao' : 'bancario';
    if (r.tipo === 'bancario' && mod11Bancario(d.slice(0,4) + d.slice(5)) !== +d[4]) { r.erro = 'Código de barras com dígito errado.'; return r; }
  } else {
    r.erro = 'A linha digitável tem ' + d.length + ' números (o certo é 47 ou 48).'; return r;
  }
  const b = r.barras;
  if (r.tipo === 'bancario') {
    const v = parseInt(b.slice(9,19), 10) / 100; if (v > 0) r.valor = v;
    r.vencimento = fatorParaData(parseInt(b.slice(5,9), 10));
  } else {
    if (b[2] === '6' || b[2] === '8') { const v = parseInt(b.slice(4,15), 10) / 100; if (v > 0) r.valor = v; }
  }
  r.ok = true;
  return r;
}
function formatarLinha(d){
  d = soDig(d);
  if (d.length === 47) return d.slice(0,5)+'.'+d.slice(5,10)+' '+d.slice(10,15)+'.'+d.slice(15,21)+' '+d.slice(21,26)+'.'+d.slice(26,32)+' '+d[32]+' '+d.slice(33);
  if (d.length === 48) return [0,12,24,36].map(i => d.slice(i,i+11)+'-'+d[i+11]).join(' ');
  return d;
}

// ── Pix copia e cola: CRC16 + leitura de valor/nome ──
function crc16(str){
  let crc = 0xFFFF;
  for (let i = 0; i < str.length; i++) {
    crc ^= str.charCodeAt(i) << 8;
    for (let j = 0; j < 8; j++) crc = (crc & 0x8000) ? ((crc << 1) ^ 0x1021) & 0xFFFF : (crc << 1) & 0xFFFF;
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}
function analisarPix(p){
  const s = String(p || '').trim();
  const r = { ok: false, valor: null, nome: null, erro: '' };
  if (!s) return r;
  if (!s.startsWith('000201') || s.length < 30) { r.erro = 'Não parece um Pix copia e cola.'; return r; }
  const i = s.lastIndexOf('6304');
  if (i < 0 || s.length !== i + 8 || crc16(s.slice(0, i + 4)) !== s.slice(i + 4).toUpperCase()) { r.erro = 'Código Pix incompleto ou com erro.'; return r; }
  let k = 0;
  while (k + 4 <= s.length) {
    const tag = s.slice(k, k+2), len = parseInt(s.slice(k+2, k+4), 10); if (isNaN(len)) break;
    const val = s.slice(k+4, k+4+len);
    if (tag === '54') r.valor = parseFloat(val);
    if (tag === '59') r.nome = val;
    k += 4 + len;
  }
  r.ok = true; return r;
}

// ══════════════════════════════════════════════════════════════
// PDF COM SENHA (ex.: fatura da Vivo) — tenta os primeiros dígitos do CNPJ
// ══════════════════════════════════════════════════════════════
const CNPJS_EMPRESA = ['44538708000176'];   // CNPJ da empresa — as senhas saem daqui
function senhasCandidatas(){
  const lista = [''];
  CNPJS_EMPRESA.forEach(c => [4, 3, 5, 6, 8, 14].forEach(n => lista.push(c.slice(0, n))));
  try { JSON.parse(localStorage.getItem('bol_senhas') || '[]').forEach(x => lista.push(x)); } catch(e) {}
  return [...new Set(lista)];
}
function lembrarSenha(x){
  try { const l = JSON.parse(localStorage.getItem('bol_senhas') || '[]'); if (x && !l.includes(x)) { l.push(x); localStorage.setItem('bol_senhas', JSON.stringify(l.slice(-10))); } } catch(e) {}
}
async function pdfEhProtegido(blob){
  const txt = new TextDecoder('latin1').decode(new Uint8Array(await blob.arrayBuffer()));
  return /\/Encrypt\b/.test(txt);
}
let _pdfjs = null;
async function carregarPdfJs(){
  if (_pdfjs) return _pdfjs;
  if (!window.pdfjsLib) {
    await new Promise((res, rej) => {
      const sc = document.createElement('script');
      sc.src = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.min.js';
      sc.onload = res; sc.onerror = () => rej(new Error('não consegui carregar o leitor de PDF'));
      document.head.appendChild(sc);
    });
  }
  window.pdfjsLib.GlobalWorkerOptions.workerSrc = 'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';
  _pdfjs = window.pdfjsLib;
  return _pdfjs;
}
/** Abre um PDF protegido testando as senhas; se nenhuma servir, pergunta. Devolve {doc, senha}. */
async function abrirPdfProtegido(blob, perguntar = true){
  const lib = await carregarPdfJs();
  const dados = new Uint8Array(await blob.arrayBuffer());
  const tentar = async senha => {
    try { return await lib.getDocument({ data: dados.slice(), password: senha }).promise; }
    catch(e) { if (e && (e.name === 'PasswordException' || /password/i.test(e.message || ''))) return null; throw e; }
  };
  for (const s of senhasCandidatas()) { const doc = await tentar(s); if (doc) return { doc, senha: s }; }
  while (perguntar) {
    const s = prompt('Este PDF tem senha e os primeiros números do CNPJ não abriram.\nDigite a senha do PDF (ou deixe vazio para cancelar):');
    if (!s) break;
    const doc = await tentar(s.trim());
    if (doc) { lembrarSenha(s.trim()); return { doc, senha: s.trim() }; }
    alert('Senha errada, tente de novo.');
  }
  throw new Error('PDF protegido por senha — não foi possível abrir.');
}
/** Transforma as primeiras páginas do PDF em imagens JPEG (para a IA ler). */
async function pdfParaImagens(doc, maxPag = 3){
  const imgs = [];
  for (let i = 1; i <= Math.min(doc.numPages, maxPag); i++) {
    const pg = await doc.getPage(i);
    const v1 = pg.getViewport({ scale: 1 });
    const vp = pg.getViewport({ scale: Math.min(2.5, 1700 / v1.width) });
    const c = document.createElement('canvas'); c.width = Math.round(vp.width); c.height = Math.round(vp.height);
    const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
    await pg.render({ canvasContext: ctx, viewport: vp }).promise;
    imgs.push(await new Promise(res => c.toBlob(b => res(b), 'image/jpeg', 0.85)));
  }
  return imgs;
}

// ══════════════════════════════════════════════════════════════
// LEITURA PELA IA (usa o /api/chat que já existe no CRM)
// ══════════════════════════════════════════════════════════════
function lerArquivoBase64(blob){
  return new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result).split(',')[1]); fr.onerror = rej; fr.readAsDataURL(blob); });
}
async function reduzirImagem(file){
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = url; });
    const max = 2000, esc_ = Math.min(1, max / Math.max(img.width, img.height));
    const c = document.createElement('canvas'); c.width = Math.round(img.width * esc_); c.height = Math.round(img.height * esc_);
    c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
    return await new Promise(res => c.toBlob(b => res(b), 'image/jpeg', 0.85));
  } finally { URL.revokeObjectURL(url); }
}
const PROMPT_SISTEMA = 'Você extrai dados de boletos e cobranças brasileiras (boleto bancário, guia de arrecadação/concessionária, DAS, DARF, fatura com Pix). Responda SOMENTE com um objeto JSON válido, sem texto antes ou depois, sem markdown.';
const PROMPT_USUARIO = 'Leia este documento e devolva exatamente este JSON (use null quando não encontrar):\n' +
  '{"beneficiario":"quem recebe o pagamento (nome curto, ex: Enel, Vivo, Receita Federal)",' +
  '"cnpj_beneficiario":"só números ou null","pagador":"nome do pagador ou null",' +
  '"descricao":"descrição curta da cobrança, ex: Energia out/2026, DAS competência 10/2026",' +
  '"categoria":"uma destas: ' + CATEGORIAS.join(', ') + '",' +
  '"valor":número em reais (ex 189.9; se houver desconto, o valor CHEIO do documento, sem o desconto),"vencimento":"AAAA-MM-DD",' +
  '"valor_com_desconto":número em reais quando o próprio boleto disser que cobra MENOS para quem paga até uma data (ex: Até o dia 10/03/2027, cobrar R$ 900,00; desconto de R$ 50,00 até o vencimento), já com o desconto descontado; se houver mais de uma data de desconto, use a última; NUNCA use pagamento mínimo, parcelamento, multa ou juros; senão null,' +
  '"desconto_ate":"AAAA-MM-DD, último dia desse desconto, ou null",' +
  '"linha_digitavel":"a linha digitável completa, só números (47 ou 48 dígitos), copiada com máximo cuidado dígito por dígito",' +
  '"pix_copia_cola":"o código Pix copia e cola completo (começa com 000201) ou null",' +
  '"observacoes":"multa/juros/desconto ou algo importante, ou null"}';

/** Desconto para pagar até uma data, lido pela IA. Só vale se fizer sentido; na dúvida fica o valor cheio. */
function acharDesconto(d){
  const a = analisarLinha(d.linha_digitavel), cheio = (a.ok && a.valor) || Number(d.valor) || 0;
  const v = Math.round((Number(d.valor_com_desconto) || 0) * 100) / 100;
  if (!cheio || !(v > 0) || v > cheio - 0.01) return null;
  const venc = (a.ok && a.vencimento) || d.vencimento || null;
  const ate = /^\d{4}-\d{2}-\d{2}$/.test(d.desconto_ate || '') ? d.desconto_ate : venc;
  if (v < cheio * 0.5) return { recusado: 'A IA leu um valor com desconto de ' + brl(v) + ', baixo demais perto do cheio (' + brl(cheio) + '). Deixei o cheio: confira no boleto.' };
  if (!ate) return { recusado: 'O boleto parece ter desconto (' + brl(v) + '), mas não achei até que dia vale. Deixei o valor cheio: confira no boleto.' };
  if (ate < hoje()) return { recusado: 'O desconto (' + brl(v) + ') valia até ' + dtBR(ate) + ' e já passou. Deixei o valor cheio.' };
  return { valor: v, cheio, ate, antes: !!(venc && ate < venc) };
}

async function lerComIA(file){
  let blob = file, tipo = file.type || '';
  const ehPdf = /pdf/i.test(tipo) || /\.pdf$/i.test(file.name || '');
  let blocos, senha = null;
  if (ehPdf && await pdfEhProtegido(file)) {
    // PDF com senha: abre aqui no navegador e manda as páginas como imagem para a IA
    const r = await abrirPdfProtegido(file);
    senha = r.senha || null;
    const imgs = await pdfParaImagens(r.doc);
    blocos = [];
    for (const im of imgs) blocos.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: await lerArquivoBase64(im) } });
  } else {
    if (!ehPdf) { blob = await reduzirImagem(file); tipo = 'image/jpeg'; }
    if (blob.size > 3.2 * 1024 * 1024) throw new Error('Arquivo grande demais (máx. 3 MB). Tire um print só da parte do boleto.');
    const b64 = await lerArquivoBase64(blob);
    blocos = [ehPdf
      ? { type: 'document', source: { type: 'base64', media_type: 'application/pdf', data: b64 } }
      : { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: b64 } }];
  }
  const res = await fetch('/api/chat', {
    method: 'POST', headers: {'Content-Type':'application/json'},
    body: JSON.stringify({ system: PROMPT_SISTEMA, max_tokens: 4000, messages: [{ role: 'user', content: [...blocos, { type: 'text', text: PROMPT_USUARIO }] }] })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) throw new Error('A IA não conseguiu ler: ' + (data.error?.message || data.error || res.status));
  const txt = (data.content || []).map(c => c.text || '').join('').trim();
  const ini = txt.indexOf('{'), fim = txt.lastIndexOf('}');
  if (ini < 0 || fim < 0) throw new Error('A IA não devolveu os dados do boleto.');
  return { dados: JSON.parse(txt.slice(ini, fim + 1)), blob, tipo, ehPdf, senha, blocos, original: file };
}

// ══════════════════════════════════════════════════════════════
// RELEITURA DA LINHA DIGITÁVEL quando os números não batem
// 1º) PDF: procura a linha direto no texto do PDF (não depende da leitura por imagem)
// 2º) IA lê de novo só a linha, até 2 vezes, sabendo quais leituras estavam erradas
// ══════════════════════════════════════════════════════════════
async function linhaDoTextoPdf(file, senha, valor){
  try {
    const lib = await carregarPdfJs();
    const doc = await lib.getDocument({ data: new Uint8Array(await file.arrayBuffer()), password: senha || '' }).promise;
    const toks = [];
    for (let i = 1; i <= Math.min(doc.numPages, 3); i++) {
      const tc = await (await doc.getPage(i)).getTextContent();
      tc.items.forEach(it => (String(it.str || '').match(/\d+/g) || []).forEach(t => toks.push(t)));
    }
    const achadas = [];
    for (let i = 0; i < toks.length; i++) {
      let s = '';
      for (let j = i; j < toks.length && s.length < 48; j++) {
        s += toks[j];
        if ((s.length === 47 || s.length === 48) && analisarLinha(s).ok) { achadas.push(s); break; }
      }
    }
    if (!achadas.length) return null;
    // se tiver mais de uma, prefere a que tem o mesmo valor do boleto
    const v = Number(valor) || 0;
    return achadas.find(s => { const a = analisarLinha(s); return v && a.valor && Math.abs(a.valor - v) < 0.01; }) || achadas[0];
  } catch(e) { return null; }
}
async function relerLinhaIA(blocos, erradas, erro){
  const txt = 'Preciso SOMENTE da linha digitável deste documento. ' +
    'Leitura(s) anterior(es), que estão ERRADAS: ' + erradas.map(x => '"' + x + '" (' + x.length + ' dígitos)').join(', ') + '. Motivo: ' + erro + '\n' +
    'Lembre: guias de arrecadação (DAS, DARF, GPS, contas de água/luz/telefone — começam com 8) têm 48 dígitos em 4 grupos de 12 (11 números + 1 dígito verificador). Boleto bancário tem 47 dígitos.\n' +
    'Leia de novo, grupo por grupo, devagar, conferindo cada número no documento. Não invente números. ' +
    'Responda SOMENTE com JSON: {"grupos":["grupo 1","grupo 2","..."],"linha_digitavel":"todos os números juntos"}';
  const res = await fetch('/api/chat', {
    method: 'POST', headers: {'Content-Type':'application/json'},
    body: JSON.stringify({ system: PROMPT_SISTEMA, max_tokens: 500, messages: [{ role: 'user', content: [...blocos, { type: 'text', text: txt }] }] })
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || data.error) return null;
  const t = (data.content || []).map(c => c.text || '').join('');
  const ini = t.indexOf('{'), fim = t.lastIndexOf('}');
  if (ini < 0 || fim < 0) return null;
  try { const j = JSON.parse(t.slice(ini, fim + 1)); return soDig(j.linha_digitavel || (j.grupos || []).join('')) || null; } catch(e) { return null; }
}
/** Tenta consertar uma linha que não bateu. Devolve {linha, fonte:'pdf'|'ia'|null, falhou}. */
async function consertarLinha(arq, linha, valor, progresso){
  const a = analisarLinha(linha);
  if (a.ok || !arq) return { linha, fonte: null, falhou: !a.ok };
  if (arq.ehPdf && arq.original) {
    progresso('🔎 A linha digitável não bateu. Procurando a linha direto no texto do PDF...');
    const t = await linhaDoTextoPdf(arq.original, arq.senha, valor);
    if (t) return { linha: t, fonte: 'pdf' };
  }
  if (!arq.blocos) return { linha, fonte: null, falhou: true };
  const erradas = [linha]; let erro = a.erro;
  for (let i = 1; i <= 2; i++) {
    progresso('🔄 A linha digitável não bateu. A IA está lendo de novo (tentativa ' + i + ' de 2)...');
    const nova = await relerLinhaIA(arq.blocos, erradas, erro).catch(() => null);
    if (!nova) continue;
    const b = analisarLinha(nova);
    if (b.ok) return { linha: nova, fonte: 'ia', tentativa: i };
    if (!erradas.includes(nova)) erradas.push(nova);
    erro = b.erro;
  }
  return { linha, fonte: null, falhou: true };
}
function msgReleitura(r){
  if (r.fonte === 'pdf') return ['ok', '🔄 A IA tinha lido a linha errada. Peguei a linha direto do texto do PDF e agora os números batem.'];
  if (r.fonte === 'ia') return ['ok', '🔄 A IA tinha lido a linha errada. Ela leu de novo (tentativa ' + r.tentativa + ') e agora os números batem.'];
  return ['err', '❌ Tentei ler a linha de novo' + (_arquivoAtual && _arquivoAtual.ehPdf ? ' (no texto do PDF e com a IA, 2 vezes)' : ' com a IA, 2 vezes') + ' e não bateu. Copie a linha do boleto e cole no campo abaixo.'];
}

// ══════════════════════════════════════════════════════════════
// DADOS
// ══════════════════════════════════════════════════════════════
async function carregar(){
  const desde = somaDias(hoje(), -60);
  ST.lista = await rest('contas_pagar?select=*&or=(status.in.(pendente,agendado),and(status.eq.pago,data_pagamento.gte.' + desde + '),and(status.eq.pago,comprovante_path.is.null))&order=vencimento.asc') || [];
  ST.carregado = true; ST.ts = Date.now();
  return ST.lista;
}
function situacao(c){
  if (c.status === 'pago' && !c.comprovante_path) return { cor: 'var(--r)', fundo: 'var(--r2)', txt: '📎 Falta comprovante · pago ' + dtBR(c.data_pagamento).slice(0,5) };
  if (c.status === 'pago') return { cor: 'var(--g)', fundo: 'var(--g2)', txt: 'Pago ' + dtBR(c.data_pagamento).slice(0,5) };
  if (c.status === 'agendado') return { cor: 'var(--b)', fundo: 'var(--b2)', txt: 'Agendado ' + dtBR(c.data_agendada || c.vencimento).slice(0,5) };
  const n = diasAte(c.vencimento);
  if (n < 0) return { cor: 'var(--r)', fundo: 'var(--r2)', txt: 'Vencido ' + dtBR(c.vencimento).slice(0,5) };
  if (n === 0) return { cor: 'var(--r)', fundo: 'var(--r2)', txt: 'Vence hoje' };
  if (n <= 7) return { cor: 'var(--acc)', fundo: 'var(--acc2)', txt: (n === 1 ? 'Vence amanhã' : 'Vence ' + dtBR(c.vencimento).slice(0,5)) };
  return { cor: 'var(--mut2)', fundo: 'var(--sur)', txt: 'Vence ' + dtBR(c.vencimento).slice(0,5) };
}

// ══════════════════════════════════════════════════════════════
// TELA PRINCIPAL (seção "Contas a pagar")
// ══════════════════════════════════════════════════════════════
function css(){
  if (document.getElementById('bolCSS')) return;
  const s = document.createElement('style'); s.id = 'bolCSS';
  s.textContent = `
.bol-wrap{background:var(--sur);border:1px solid var(--bor);border-radius:var(--rad2);padding:14px;margin-bottom:16px}
.bol-top{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:12px}
.bol-tit{font-size:11px;font-weight:700;color:var(--mut2);text-transform:uppercase;letter-spacing:.5px;flex:1;min-width:120px}
.bol-btn{background:var(--card);border:1px solid var(--bor2,var(--bor));color:var(--txt);border-radius:var(--rad3);padding:7px 11px;font-size:12px;font-weight:600;font-family:var(--font);cursor:pointer;white-space:nowrap}
.bol-btn:active{transform:scale(.97)}
.bol-btn.acc{background:var(--acc);color:#111;border-color:var(--acc)}
.bol-btn.g{color:var(--g);border-color:var(--g3,var(--g))}
.bol-btn.r{color:var(--r);border-color:var(--r3,var(--r))}
.bol-chips{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:8px;margin-bottom:12px}
.bol-chip{background:var(--card);border:1px solid var(--bor);border-radius:var(--rad3);padding:8px 10px}
.bol-chip b{display:block;font-family:var(--mono);font-size:15px}
.bol-chip span{font-size:10px;color:var(--mut2);text-transform:uppercase;letter-spacing:.4px}
.bol-row{display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:10px 0;border-top:1px solid var(--bor)}
.bol-st{font-size:11px;font-weight:700;border-radius:6px;padding:3px 8px;white-space:nowrap}
.bol-info{flex:1;min-width:150px}
.bol-info .n{font-size:13px;font-weight:600}
.bol-info .d{font-size:11px;color:var(--mut2)}
.bol-cc{font-size:10px;font-weight:700;border:1px solid var(--bor);background:var(--card);color:var(--mut2);border-radius:20px;padding:1px 7px;margin-left:4px;cursor:pointer;vertical-align:middle;font-family:var(--font)}
.bol-cc.casa{color:var(--acc);border-color:var(--acc);background:var(--acc2)}
.bol-val{font-family:var(--mono);font-weight:700;font-size:13px;white-space:nowrap}
.bol-acts{display:flex;gap:6px;flex-wrap:wrap}
.bol-ov{position:fixed;inset:0;background:rgba(0,0,0,.65);z-index:99999;display:flex;align-items:center;justify-content:center;padding:12px}
.bol-box{background:var(--sur);border:1px solid var(--bor2,var(--bor));border-radius:var(--rad2);width:100%;max-width:560px;max-height:92vh;overflow:auto;padding:16px;color:var(--txt);font-family:var(--font)}
.bol-box h3{font-size:15px;margin:0 0 10px}
.bol-grid{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.bol-f{display:flex;flex-direction:column;gap:4px;font-size:11px;color:var(--mut2);font-weight:600}
.bol-f.full{grid-column:1/-1}
.bol-box *,.bol-wrap *{box-sizing:border-box}
.bol-f input,.bol-f select,.bol-f textarea{background:var(--card);border:1px solid var(--bor);border-radius:var(--rad3);padding:9px 10px;color:var(--txt);font-family:var(--font);font-size:14px;outline:none;width:100%}
.bol-f textarea{font-family:var(--mono);font-size:12px;resize:vertical;min-height:58px}
.bol-msg{font-size:12px;border-radius:var(--rad3);padding:8px 10px;margin:8px 0}
.bol-msg.ok{background:var(--g2);color:var(--g)} .bol-msg.err{background:var(--r2);color:var(--r)} .bol-msg.warn{background:var(--acc2);color:var(--acc)}
.bol-foot{display:flex;gap:8px;justify-content:flex-end;margin-top:14px;flex-wrap:wrap}
@media(max-width:560px){.bol-grid{grid-template-columns:1fr}.bol-ov{align-items:flex-end;padding:0}.bol-box{border-radius:var(--rad2) var(--rad2) 0 0;max-height:94vh;padding-bottom:calc(16px + env(safe-area-inset-bottom))}}
`;
  document.head.appendChild(s);
}

async function render(hostId, opts){
  ST.hostId = hostId; ST.opts = opts || {};
  const el = document.getElementById(hostId); if (!el) return;
  if (!ehDono()) { el.innerHTML = ''; return; }
  css();
  if (!ST.carregado) el.innerHTML = '<div class="bol-wrap" style="color:var(--mut2);text-align:center">⏳ Carregando contas a pagar...</div>';
  else desenhar();   // mostra o que já tem
  // as telas do CRM se redesenham sozinhas a cada poucos segundos: só busca de novo se os dados tiverem mais de 60s
  if (ST.carregado && Date.now() - (ST.ts || 0) < 60000) return;
  try { await carregar(); }
  catch(e) { el.innerHTML = '<div class="bol-wrap" style="color:var(--r)">Erro ao carregar contas a pagar: ' + esc(e.message) + '</div>'; return; }
  desenhar();
}
function desenhar(){
  const el = document.getElementById(ST.hostId); if (!el) return;
  const lista = ST.centro === 'todas' ? ST.lista : ST.lista.filter(c => centroDe(c) === ST.centro);
  const abertas = lista.filter(c => c.status === 'pendente' || c.status === 'agendado');
  const pagas = lista.filter(c => c.status === 'pago').sort((a,b) => (b.data_pagamento||'').localeCompare(a.data_pagamento||''));
  const semComp = pagas.filter(c => !c.comprovante_path), pagasOk = pagas.filter(c => c.comprovante_path);
  const pend = abertas.filter(c => c.status === 'pendente');
  const venc = pend.filter(c => diasAte(c.vencimento) < 0);
  const prox = pend.filter(c => { const n = diasAte(c.vencimento); return n >= 0 && n <= 7; });
  const agend = abertas.filter(c => c.status === 'agendado');
  const mes = hoje().slice(0,7), pagasMes = pagas.filter(c => (c.data_pagamento||'').startsWith(mes));
  const soma = a => a.reduce((s,c) => s + Number(c.valor||0), 0);
  const chip = (lbl, arr, cor) => '<div class="bol-chip"><span>' + lbl + ' (' + arr.length + ')</span><b style="color:' + cor + '">' + brl(soma(arr)) + '</b></div>';

  let h = '<div class="bol-wrap">';
  h += '<div class="bol-top"><div class="bol-tit">📄 Contas a pagar</div>'
     + '<button class="bol-btn" onclick="Boletos.novoManual()">⌨️ Digitar</button>'
     + '<button class="bol-btn acc" onclick="Boletos.escolherArquivo()">📤 Enviar boleto</button>'
     + '<input type="file" id="bolFile" accept="application/pdf,image/*" style="display:none" onchange="Boletos.arquivoEscolhido(this)"></div>';
  const fBtn = (k, txt) => '<button class="bol-btn' + (ST.centro === k ? ' acc' : '') + '" onclick="Boletos.filtrarCentro(\'' + k + '\')">' + txt + '</button>';
  const pagasMesTodas = ST.lista.filter(c => c.status === 'pago' && (c.data_pagamento||'').startsWith(mes));
  const somaC = k => soma(pagasMesTodas.filter(c => centroDe(c) === k));
  h += '<div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-bottom:10px">'
     + '<span style="font-size:11px;font-weight:700;color:var(--mut2);text-transform:uppercase;letter-spacing:.4px;margin-right:2px">Centro de custo</span>'
     + fBtn('todas', 'Todas') + fBtn('empresa', CENTROS.empresa) + fBtn('casa', CENTROS.casa)
     + '<span style="font-size:12px;color:var(--mut2);margin-left:auto">Pagos no mês: 🏢 <b style="color:var(--txt)">' + brl(somaC('empresa')) + '</b> · 🏠 <b style="color:var(--txt)">' + brl(somaC('casa')) + '</b></span></div>';
  h += '<div class="bol-chips">' + chip('Vencidos', venc, 'var(--r)') + chip('Próx. 7 dias', prox, 'var(--acc)') + chip('Agendados', agend, 'var(--b)') + chip('Pagos no mês', pagasMes, 'var(--g)') + (semComp.length ? chip('Sem comprovante', semComp, 'var(--r)') : '') + '</div>';
  if (!abertas.length && !semComp.length) h += '<div style="padding:18px;text-align:center;color:var(--mut2);font-size:13px;border:1px dashed var(--bor);border-radius:var(--rad3)">Nenhuma conta em aberto. Toque em <b>Enviar boleto</b> e mande o PDF ou a foto: a IA preenche tudo.</div>';
  // Compactação: à vista só o que importa agora (este mês ou próximos 7 dias + vencidas + sem comprovante).
  // Meses seguintes e pagas ficam recolhidos, agrupados por mês.
  const refData = c => c.status === 'agendado' ? (c.data_agendada || c.vencimento) : c.vencimento;
  const fimMes = somaDias(hoje().slice(0,8) + '01', 40).slice(0,8) + '01';   // 1º dia do mês seguinte
  const corte = somaDias(hoje(), 7) >= fimMes ? somaDias(hoje(), 8) : fimMes; // vê até o fim do mês ou 7 dias à frente
  const agora = abertas.filter(c => refData(c) < corte), futuras = abertas.filter(c => refData(c) >= corte);
  semComp.forEach(c => { h += linha(c); });   // pagas sem comprovante ficam sempre à vista até anexar
  agora.forEach(c => { h += linha(c); });
  if (!agora.length && !semComp.length && futuras.length) h += '<div style="padding:10px 0;color:var(--mut2);font-size:12px;border-top:1px solid var(--bor)">Nada vencendo este mês. 🎉</div>';
  const MESES = ['jan','fev','mar','abr','mai','jun','jul','ago','set','out','nov','dez'];
  const nomeMes = ym => MESES[+ym.slice(5,7) - 1] + '/' + ym.slice(0,4);
  const porMes = (arr, campo) => { const g = {}; arr.forEach(c => { const k = (campo(c) || '').slice(0,7); (g[k] = g[k] || []).push(c); }); return g; };
  const grupo = (titulo, arr) => '<div style="font-size:11px;font-weight:700;color:var(--mut2);text-transform:uppercase;letter-spacing:.4px;padding:10px 0 2px">' + titulo + ' — ' + arr.length + ' · ' + brl(soma(arr)) + '</div>';
  const botao = (fn, aberto, txt) => '<div style="margin-top:8px"><button class="bol-btn" style="width:100%;text-align:left" onclick="Boletos.' + fn + '()">' + (aberto ? '▼ ' : '▶ ') + txt + '</button></div>';
  if (futuras.length) {
    h += botao('toggleFuturos', ST.verFuturos, 'Próximos meses — ' + futuras.length + (futuras.length > 1 ? ' contas' : ' conta') + ' · ' + brl(soma(futuras)));
    if (ST.verFuturos) { const g = porMes(futuras, refData); Object.keys(g).sort().forEach(k => { h += grupo(nomeMes(k), g[k]); g[k].forEach(c => { h += linha(c); }); }); }
  }
  if (pagasOk.length) {
    const doMes = pagasOk.filter(c => (c.data_pagamento || '').startsWith(mes)), antes = pagasOk.length - doMes.length;
    h += botao('togglePagos', ST.verPagos, 'Pagas — ' + nomeMes(mes) + ' (' + doMes.length + ') · meses anteriores (' + antes + ')');
    if (ST.verPagos) { const g = porMes(pagasOk, c => c.data_pagamento); Object.keys(g).sort().reverse().forEach(k => { h += grupo('Pagas em ' + nomeMes(k), g[k]); g[k].forEach(c => { h += linha(c); }); }); }
  }
  h += '</div>';
  el.innerHTML = h;
}
function linha(c){
  const s = situacao(c), pago = c.status === 'pago';
  let acts = '';
  if (!pago) {
    if (c.linha_digitavel) acts += '<button class="bol-btn" onclick="Boletos.copiar(\'' + c.id + '\',\'linha\')">📋 Linha</button>';
    if (c.pix_copia_cola) acts += '<button class="bol-btn" onclick="Boletos.copiar(\'' + c.id + '\',\'pix\')">📋 Pix</button>';
    acts += c.status === 'agendado'
      ? '<button class="bol-btn" onclick="Boletos.desagendar(\'' + c.id + '\')">↩️ Desagendar</button>'
      : '<button class="bol-btn" onclick="Boletos.agendar(\'' + c.id + '\')">📅 Agendar</button>';
    acts += '<button class="bol-btn g" onclick="Boletos.pagar(\'' + c.id + '\')">✅ Pago</button>';
  } else {
    acts += c.comprovante_path
      ? '<button class="bol-btn g" onclick="Boletos.verComprovante(\'' + c.id + '\')">🧾 Comprovante</button>'
        + '<button class="bol-btn" title="Trocar comprovante (anexou o arquivo errado)" onclick="Boletos.anexarComprovante(\'' + c.id + '\',true)">🔄 Trocar</button>'
      : '<button class="bol-btn acc" onclick="Boletos.anexarComprovante(\'' + c.id + '\')">📎 Anexar comprovante</button>';
    acts += '<button class="bol-btn" onclick="Boletos.desfazer(\'' + c.id + '\')">↩️ Desfazer</button>';
  }
  if (c.arquivo_path) acts += '<button class="bol-btn" title="Ver arquivo" onclick="Boletos.verArquivo(\'' + c.id + '\')">📎</button>';
  if (!pago) acts += '<button class="bol-btn" title="Editar" onclick="Boletos.editar(\'' + c.id + '\')">✏️</button>';
  return '<div class="bol-row"><span class="bol-st" style="color:' + s.cor + ';background:' + s.fundo + '">' + s.txt + '</span>'
    + '<div class="bol-info"><div class="n">' + esc(c.beneficiario || 'Sem beneficiário')
    + ' <button class="bol-cc' + (centroDe(c) === 'casa' ? ' casa' : '') + '" title="Centro de custo — clique para trocar" onclick="Boletos.trocarCentro(\'' + c.id + '\')">' + CENTROS[centroDe(c)] + '</button></div><div class="d">' + esc([c.descricao, c.categoria].filter(Boolean).join(' · ')) + (pago ? '' : ' · venc. ' + dtBR(c.vencimento)) + '</div></div>'
    + '<div class="bol-val" style="' + (pago ? 'color:var(--mut2);text-decoration:line-through' : '') + '">' + brl(c.valor) + '</div>'
    + '<div class="bol-acts">' + acts + '</div></div>';
}

// ══════════════════════════════════════════════════════════════
// MODAIS
// ══════════════════════════════════════════════════════════════
function abrirModal(html){
  fecharModal();
  const ov = document.createElement('div'); ov.className = 'bol-ov'; ov.id = 'bolModal';
  ov.innerHTML = '<div class="bol-box">' + html + '</div>';
  ov.addEventListener('click', e => { if (e.target === ov) fecharModal(); });
  document.body.appendChild(ov);
  return ov;
}
function fecharModal(){ document.getElementById('bolModal')?.remove(); }

let _arquivoAtual = null;   // {blob, tipo, ehPdf, nome, senha}
function escolherArquivo(){ document.getElementById('bolFile')?.click(); }
async function arquivoEscolhido(inp){
  const file = inp.files && inp.files[0]; inp.value = '';
  if (!file) return;
  abrirModal('<h3>🤖 Lendo o boleto...</h3><div style="color:var(--mut2);font-size:13px">A IA está lendo <b>' + esc(file.name || 'arquivo') + '</b>. Leva uns 10 a 20 segundos.</div>');
  try {
    const r = await lerComIA(file);
    _arquivoAtual = { blob: r.blob, tipo: r.tipo, ehPdf: r.ehPdf, nome: file.name || (r.ehPdf ? 'boleto.pdf' : 'boleto.jpg'), senha: r.senha, blocos: r.blocos, original: r.original };
    const d = r.dados || {};
    // linha digitável lida errada? tenta de novo antes de mostrar o formulário
    let releitura = null;
    if (soDig(d.linha_digitavel) && !analisarLinha(d.linha_digitavel).ok) {
      const prog = m => { const el = document.getElementById('bolProg'); if (el) el.textContent = m; };
      abrirModal('<h3>🤖 Lendo o boleto...</h3><div id="bolProg" style="color:var(--mut2);font-size:13px"></div>');
      releitura = await consertarLinha(_arquivoAtual, soDig(d.linha_digitavel), d.valor, prog);
      d.linha_digitavel = releitura.linha;
    }
    const desc = acharDesconto(d), comDesc = desc && desc.valor ? desc : null;
    formulario({
      beneficiario: d.beneficiario || '', cnpj: soDig(d.cnpj_beneficiario) || '', descricao: (d.descricao || '') + (comDesc ? ' (valor cheio no boleto: ' + brl(comDesc.cheio) + ', desconto até ' + dtBR(comDesc.ate) + ')' : ''),
      categoria: CATEGORIAS.includes(d.categoria) ? d.categoria : 'Outros', centro_custo: ST.centro === 'casa' ? 'casa' : 'empresa',
      valor: comDesc ? comDesc.valor : (d.valor != null ? Number(d.valor) : ''), vencimento: /^\d{4}-\d{2}-\d{2}$/.test(d.vencimento || '') ? d.vencimento : '',
      linha_digitavel: soDig(d.linha_digitavel), pix_copia_cola: (d.pix_copia_cola || '').trim(), observacoes: [desc && desc.recusado, d.observacoes].filter(Boolean).join(' · ')
    }, { ia: d, desconto: comDesc, titulo: '🤖 Lido pela IA — confira antes de salvar', releitura });
  } catch(e) {
    _arquivoAtual = null;
    abrirModal('<h3>Não deu para ler</h3><div class="bol-msg err">' + esc(e.message) + '</div><div style="font-size:13px;color:var(--mut2)">Você pode tentar outra foto (mais nítida, só o boleto) ou digitar os dados.</div>'
      + '<div class="bol-foot"><button class="bol-btn" onclick="Boletos.fechar()">Fechar</button><button class="bol-btn acc" onclick="Boletos.novoManual()">⌨️ Digitar</button></div>');
  }
}
function novoManual(){ _arquivoAtual = null; formulario({ categoria: 'Outros', centro_custo: ST.centro === 'casa' ? 'casa' : 'empresa' }, { titulo: '⌨️ Nova conta a pagar' }); }
function editar(id){
  const c = ST.lista.find(x => x.id === id); if (!c) return;
  _arquivoAtual = null;
  formulario({ ...c, cnpj: c.cnpj || '' }, { titulo: '✏️ Editar conta', id });
}

function formulario(v, o){
  const cats = CATEGORIAS.map(c => '<option' + (c === v.categoria ? ' selected' : '') + '>' + esc(c) + '</option>').join('');
  let h = '<h3>' + esc(o.titulo) + '</h3><div id="bolChecks"></div>'
    + '<div class="bol-grid">'
    + '<label class="bol-f">Beneficiário (quem recebe)<input id="bf_benef" value="' + esc(v.beneficiario) + '" placeholder="Ex.: Enel"></label>'
    + '<label class="bol-f">Categoria<select id="bf_cat">' + cats + '</select></label>'
    + '<label class="bol-f full">Descrição<input id="bf_desc" value="' + esc(v.descricao) + '" placeholder="Ex.: Energia out/2026"></label>'
    + '<label class="bol-f">Valor (R$)<input id="bf_valor" type="number" step="0.01" min="0" inputmode="decimal" value="' + (v.valor !== '' && v.valor != null ? Number(v.valor).toFixed(2) : '') + '"></label>'
    + '<label class="bol-f">Vencimento<input id="bf_venc" type="date" value="' + esc(v.vencimento || '') + '"></label>'
    + '<label class="bol-f full">Linha digitável / código de barras<textarea id="bf_linha" rows="2" placeholder="Cole aqui (só números ou com pontos)" oninput="Boletos.checar()">' + esc(v.linha_digitavel ? formatarLinha(v.linha_digitavel) : '') + '</textarea></label>'
    + '<label class="bol-f full">Pix copia e cola (se tiver)<textarea id="bf_pix" rows="2" placeholder="00020126..." oninput="Boletos.checar()">' + esc(v.pix_copia_cola || '') + '</textarea></label>'
    + '<label class="bol-f">CNPJ do beneficiário<input id="bf_cnpj" inputmode="numeric" value="' + esc(v.cnpj || '') + '"></label>'
    + '<label class="bol-f">Centro de custo<select id="bf_centro">' + Object.keys(CENTROS).map(k => '<option value="' + k + '"' + (centroDe(v) === k ? ' selected' : '') + '>' + CENTROS[k] + '</option>').join('') + '</select></label>'
    + '<label class="bol-f">Avisar no celular<select id="bf_avisar"><option value="1"' + (v.avisar === false ? '' : ' selected') + '>Sim (2 dias antes e todo dia até pagar)</option><option value="0"' + (v.avisar === false ? ' selected' : '') + '>Não</option></select></label>'
    + '</div>';
  if (v.observacoes) h += '<div class="bol-msg warn">📝 ' + esc(v.observacoes) + '</div>';
  if (_arquivoAtual) h += '<div style="font-size:11px;color:var(--mut2);margin-top:8px">📎 ' + esc(_arquivoAtual.nome) + ' será guardado junto' + (_arquivoAtual.senha ? ' (senha do PDF: ' + esc(_arquivoAtual.senha) + ')' : '') + '.</div>';
  else h += '<label class="bol-f full" style="margin-top:10px">' + (v.arquivo_path ? '📎 Trocar o arquivo (já tem um anexado)' : '📎 Anexar o PDF ou foto (opcional)') + '<input type="file" id="bf_arq" accept="application/pdf,image/*"></label>';
  h += '<div class="bol-foot">'
    + (o.id ? '<button class="bol-btn r" style="margin-right:auto" onclick="Boletos.excluir(\'' + o.id + '\')">🗑 Excluir</button>' : '')
    + '<button class="bol-btn" onclick="Boletos.fechar()">Cancelar</button>'
    + '<button class="bol-btn acc" id="bf_salvar" onclick="Boletos.salvar(' + (o.id ? '\'' + o.id + '\'' : 'null') + ')">💾 Salvar conta</button></div>';
  abrirModal(h);
  ST._ia = o.ia || null;
  ST._releitura = o.releitura || null;
  ST._desconto = o.desconto || null;
  ST._linhaSalva = o.id ? soDig(v.linha_digitavel) : '';   // conta já salva: o valor dela manda (pode ter desconto)
  checar(true);
}

/** Botão "Tentar ler de novo" (aparece quando a linha não bate e o arquivo ainda está aberto). */
async function relerAgora(){
  const box = document.getElementById('bolChecks'), ta = document.getElementById('bf_linha');
  if (!box || !ta || !_arquivoAtual) return;
  const prog = m => { box.innerHTML = '<div class="bol-msg warn">' + esc(m) + '</div>'; };
  const r = await consertarLinha(_arquivoAtual, soDig(ta.value), parseFloat(document.getElementById('bf_valor')?.value) || null, prog);
  if (!document.getElementById('bf_linha')) return;   // modal foi fechado no meio
  if (r.fonte) ta.value = formatarLinha(r.linha);
  ST._releitura = r;
  checar(true);
}

/** Confere linha digitável e Pix, e completa valor/vencimento a partir da linha. */
function checar(primeira){
  const box = document.getElementById('bolChecks'); if (!box) return;
  const msgs = [];
  const linha = document.getElementById('bf_linha').value, pix = document.getElementById('bf_pix').value;
  const elV = document.getElementById('bf_valor'), elD = document.getElementById('bf_venc');
  if (primeira && ST._releitura) { msgs.push(msgReleitura(ST._releitura)); ST._releitura = null; }
  const dsc = ST._desconto, usaDsc = !!dsc && Math.abs(parseFloat(elV.value) - dsc.valor) < 0.01;
  if (usaDsc) msgs.push([dsc.antes ? 'warn' : 'ok', '💡 Usei o valor com desconto: ' + brl(dsc.valor) + ', para pagar até ' + dtBR(dsc.ate) + (dsc.antes ? ', que é ANTES do vencimento' : '') + '. Depois disso o boleto é ' + brl(dsc.cheio) + '. Confira no boleto.']);
  if (soDig(linha)) {
    const a = analisarLinha(linha);
    if (!a.ok) msgs.push(['err', '❌ ' + a.erro + ' Confira com o papel antes de pagar.'
      + (_arquivoAtual && _arquivoAtual.blocos ? ' <button class="bol-btn" style="margin-left:6px" onclick="Boletos.relerAgora()">🤖 Tentar ler de novo</button>' : '')]);
    else {
      msgs.push(['ok', '✅ Linha digitável conferida (os números batem).']);
      if (a.valor) {
        const atual = parseFloat(elV.value);
        if (!atual) elV.value = a.valor.toFixed(2);
        else if (usaDsc && Math.abs(a.valor - dsc.cheio) < 0.01) { /* valor com desconto lido do boleto: mantém */ }
        else if (Math.abs(atual - a.valor) > 0.009 && ST._linhaSalva && soDig(linha) === ST._linhaSalva) msgs.push(['ok', '💡 O valor cheio no boleto é ' + brl(a.valor) + '. Mantive ' + brl(atual) + ' (desconto ou ajuste).']);
        else if (Math.abs(atual - a.valor) > 0.009) { msgs.push(['warn', '⚠️ Pela linha digitável o valor é ' + brl(a.valor) + ' (estava ' + brl(atual) + '). Corrigi.']); elV.value = a.valor.toFixed(2); }
      }
      if (a.vencimento) {
        if (!elD.value) elD.value = a.vencimento;
        else if (elD.value !== a.vencimento && primeira) msgs.push(['warn', '⚠️ Pela linha digitável o vencimento seria ' + dtBR(a.vencimento) + '. Confira (alguns boletos têm data diferente impressa).']);
      }
    }
  }
  if (pix.trim()) {
    const p = analisarPix(pix);
    if (!p.ok) msgs.push(['err', '❌ Pix: ' + p.erro]);
    else {
      msgs.push(['ok', '✅ Pix copia e cola válido' + (p.nome ? ' — ' + esc(p.nome) : '') + '.']);
      if (p.valor && !parseFloat(elV.value)) elV.value = p.valor.toFixed(2);
    }
  }
  if (!soDig(linha) && !pix.trim()) msgs.push(['warn', 'Sem linha digitável nem Pix: a conta fica só como lembrete.']);
  box.innerHTML = msgs.map(m => '<div class="bol-msg ' + m[0] + '">' + m[1] + '</div>').join('');
}

async function salvar(id){
  const g = k => document.getElementById(k);
  const linhaD = soDig(g('bf_linha').value), pix = g('bf_pix').value.trim();
  const valor = parseFloat(g('bf_valor').value), venc = g('bf_venc').value;
  if (!(valor > 0)) { aviso('Informe o valor', 'warn'); return; }
  if (!venc) { aviso('Informe o vencimento', 'warn'); return; }
  if (linhaD && !analisarLinha(linhaD).ok && !confirm('A linha digitável não passou na conferência. Salvar assim mesmo?')) return;
  if (pix && !analisarPix(pix).ok && !confirm('O Pix copia e cola parece ter erro. Salvar assim mesmo?')) return;
  const btn = g('bf_salvar'); if (btn) { btn.disabled = true; btn.textContent = '⏳ Salvando...'; }
  const arq = g('bf_arq') && g('bf_arq').files && g('bf_arq').files[0];
  if (!_arquivoAtual && arq) {
    const ehPdf = /pdf/i.test(arq.type || '') || /\.pdf$/i.test(arq.name || '');
    let senha = null;
    if (ehPdf) { try { if (await pdfEhProtegido(arq)) senha = (await abrirPdfProtegido(arq)).senha || null; } catch(e) {} }
    _arquivoAtual = { blob: arq, tipo: arq.type || (ehPdf ? 'application/pdf' : 'image/jpeg'), ehPdf, nome: arq.name, senha };
  }
  const corpo = {
    beneficiario: g('bf_benef').value.trim() || null, categoria: g('bf_cat').value, descricao: g('bf_desc').value.trim() || null,
    valor: Math.round(valor * 100) / 100, vencimento: venc, linha_digitavel: linhaD || null, pix_copia_cola: pix || null,
    cnpj: soDig(g('bf_cnpj').value) || null, avisar: g('bf_avisar').value === '1',
    centro_custo: g('bf_centro') && g('bf_centro').value === 'casa' ? 'casa' : 'empresa'
  };
  try {
    if (_arquivoAtual) {
      const ext = _arquivoAtual.ehPdf ? 'pdf' : ((_arquivoAtual.tipo || '').includes('png') ? 'png' : 'jpg');
      const path = 'boletos/' + venc.slice(0,7) + '/' + (crypto.randomUUID ? crypto.randomUUID() : Date.now()) + '.' + ext;
      const up = await fetch(SUPA_URL + '/storage/v1/object/anexos/' + path, {
        method: 'POST', headers: {'apikey': SUPA_KEY, 'Authorization': 'Bearer ' + token(), 'Content-Type': _arquivoAtual.tipo || 'application/octet-stream', 'x-upsert': 'true'}, body: _arquivoAtual.blob });
      if (!up.ok) throw new Error('Falha ao guardar o arquivo: ' + (await up.text()));
      corpo.arquivo_path = path; corpo.arquivo_nome = _arquivoAtual.nome; corpo.arquivo_senha = _arquivoAtual.senha || null;
    }
    if (id) await rest('contas_pagar?id=eq.' + id, 'PATCH', corpo, 'return=minimal');
    else { if (ST._ia) corpo.ia_bruto = ST._ia; await rest('contas_pagar', 'POST', corpo); }
    fecharModal(); _arquivoAtual = null;
    aviso(id ? '✅ Conta atualizada' : '✅ Conta salva — vou te avisar do vencimento');
    await atualizar();
  } catch(e) {
    aviso('Erro ao salvar: ' + e.message, 'err');
    if (btn) { btn.disabled = false; btn.textContent = '💾 Salvar conta'; }
  }
}
async function excluir(id){
  const c = ST.lista.find(x => x.id === id); if (!c) return;
  if (!confirm('Excluir a conta "' + (c.beneficiario || '') + '" de ' + brl(c.valor) + '?')) return;
  try {
    await rest('contas_pagar?id=eq.' + id, 'DELETE', null, 'return=minimal');
    if (c.arquivo_path) fetch(SUPA_URL + '/storage/v1/object/anexos/' + c.arquivo_path, { method: 'DELETE', headers: {'apikey': SUPA_KEY, 'Authorization': 'Bearer ' + token()} }).catch(() => {});
    fecharModal(); aviso('Conta excluída'); await atualizar();
  } catch(e) { aviso('Erro ao excluir: ' + e.message, 'err'); }
}

// ── ações da lista ──
async function copiar(id, qual){
  const c = ST.lista.find(x => x.id === id); if (!c) return;
  const txt = qual === 'pix' ? c.pix_copia_cola : soDig(c.linha_digitavel);
  try { await navigator.clipboard.writeText(txt); aviso(qual === 'pix' ? '📋 Pix copiado — cole no app do banco' : '📋 Linha digitável copiada — cole no app do banco'); }
  catch(e) { prompt('Copie:', txt); }
}
function pedirData(titulo, texto, padrao, rotulo, acao){
  abrirModal('<h3>' + titulo + '</h3><div style="font-size:13px;color:var(--mut2);margin-bottom:10px">' + texto + '</div>'
    + '<label class="bol-f">' + rotulo + '<input type="date" id="bf_data" value="' + padrao + '"></label>'
    + '<div class="bol-foot"><button class="bol-btn" onclick="Boletos.fechar()">Cancelar</button><button class="bol-btn acc" id="bf_ok">Confirmar</button></div>');
  document.getElementById('bf_ok').onclick = async () => {
    const d = document.getElementById('bf_data').value; if (!d) { aviso('Informe a data', 'warn'); return; }
    const b = document.getElementById('bf_ok'); b.disabled = true; b.textContent = '⏳...';
    try { await acao(d); fecharModal(); await atualizar(); }
    catch(e) { aviso('Erro: ' + e.message, 'err'); b.disabled = false; b.textContent = 'Confirmar'; }
  };
}
function agendar(id){
  const c = ST.lista.find(x => x.id === id); if (!c) return;
  pedirData('📅 Agendar pagamento', 'Agende no app do Itaú e marque aqui a data. Enquanto estiver agendada, não te aviso do vencimento.<br><b>' + esc(c.beneficiario || '') + '</b> · ' + brl(c.valor),
    c.vencimento < hoje() ? hoje() : c.vencimento, 'Data agendada no banco',
    async d => { await rest('contas_pagar?id=eq.' + id, 'PATCH', { status: 'agendado', data_agendada: d }, 'return=minimal'); aviso('📅 Marcada como agendada'); });
}
async function desagendar(id){
  try { await rest('contas_pagar?id=eq.' + id, 'PATCH', { status: 'pendente', data_agendada: null }, 'return=minimal'); aviso('Agendamento removido'); await atualizar(); }
  catch(e) { aviso('Erro: ' + e.message, 'err'); }
}
function pagar(id){
  const c = ST.lista.find(x => x.id === id); if (!c) return;
  const padrao = (c.status === 'agendado' && c.data_agendada && c.data_agendada <= hoje()) ? c.data_agendada : hoje();
  abrirModal('<h3>✅ Marcar como pago</h3><div style="font-size:13px;color:var(--mut2);margin-bottom:10px"><b>' + esc(c.beneficiario || '') + '</b> · ' + brl(c.valor) + '<br>Vai entrar como <b>saída</b> no Caixa da empresa.</div>'
    + '<div class="bol-grid"><label class="bol-f">Data do pagamento<input type="date" id="bf_data" value="' + padrao + '"></label>'
    + '<label class="bol-f">Comprovante (PDF ou foto)<input type="file" id="bf_comp" accept="application/pdf,image/*"></label></div>'
    + '<div style="font-size:11px;color:var(--mut2);margin-top:8px">Sem o comprovante agora? Use <b>Anexar depois</b>: a baixa é feita, mas vou cobrar todo dia até anexar.</div>'
    + '<div class="bol-foot"><button class="bol-btn" onclick="Boletos.fechar()">Cancelar</button>'
    + '<button class="bol-btn" id="bf_depois">⏰ Anexar depois</button>'
    + '<button class="bol-btn acc" id="bf_ok">✅ Confirmar com comprovante</button></div>');
  const go = async comArquivo => {
    const d = document.getElementById('bf_data').value; if (!d) { aviso('Informe a data', 'warn'); return; }
    if (d > hoje()) { aviso('A data do pagamento não pode ser no futuro. Se ainda vai pagar, use Agendar.', 'warn'); return; }
    const arq = document.getElementById('bf_comp').files[0];
    if (comArquivo && !arq) { aviso('Escolha o arquivo do comprovante — ou use "Anexar depois"', 'warn'); return; }
    const bOk = document.getElementById('bf_ok'), bDp = document.getElementById('bf_depois');
    bOk.disabled = bDp.disabled = true; (comArquivo ? bOk : bDp).textContent = '⏳...';
    try { await rest('rpc/conta_pagar_pagar', 'POST', { p_id: id, p_data: d }, 'return=minimal'); }
    catch(e) { aviso('Erro: ' + e.message, 'err'); bOk.disabled = bDp.disabled = false; bOk.textContent = '✅ Confirmar com comprovante'; bDp.textContent = '⏰ Anexar depois'; return; }
    if (comArquivo) {
      try { await gravarComprovante(id, arq); aviso('✅ Pago, lançado no Caixa e comprovante guardado'); }
      catch(e) { aviso('Pago e lançado no Caixa, mas o comprovante não subiu (' + e.message + '). Anexe de novo pelo botão 📎.', 'err'); }
    } else aviso('✅ Pago e lançado no Caixa. Falta o comprovante — vou cobrar todo dia até anexar.', 'warn');
    fecharModal(); await atualizar();
  };
  document.getElementById('bf_ok').onclick = () => go(true);
  document.getElementById('bf_depois').onclick = () => go(false);
}
async function gravarComprovante(id, arq){
  const ehPdf = /pdf/i.test(arq.type || '') || /\.pdf$/i.test(arq.name || '');
  let blob = arq, tipo = arq.type || (ehPdf ? 'application/pdf' : 'image/jpeg');
  if (!ehPdf) { try { blob = await reduzirImagem(arq); tipo = 'image/jpeg'; } catch(e) {} }
  const ext = ehPdf ? 'pdf' : (tipo.includes('png') ? 'png' : 'jpg');
  const path = 'boletos/comprovantes/' + hoje().slice(0,7) + '/' + (crypto.randomUUID ? crypto.randomUUID() : Date.now()) + '.' + ext;
  const up = await fetch(SUPA_URL + '/storage/v1/object/anexos/' + path, {
    method: 'POST', headers: {'apikey': SUPA_KEY, 'Authorization': 'Bearer ' + token(), 'Content-Type': tipo, 'x-upsert': 'true'}, body: blob });
  if (!up.ok) throw new Error('falha ao guardar o arquivo');
  await rest('contas_pagar?id=eq.' + id, 'PATCH', { comprovante_path: path, comprovante_nome: arq.name || ('comprovante.' + ext), comprovante_em: new Date().toISOString() }, 'return=minimal');
}
// Conta da lista carregada ou, se for antiga (fora dos últimos 60 dias), busca no banco
async function buscarConta(id){
  let c = ST.lista.find(x => x.id === id);
  if (!c) { try { c = ((await rest('contas_pagar?select=*&id=eq.' + id)) || [])[0]; } catch(e) {} }
  return c || null;
}
async function anexarComprovante(id, trocar){
  const c = await buscarConta(id); if (!c) { aviso('Conta não encontrada', 'err'); return; }
  css();
  const antigo = trocar ? c.comprovante_path : null;
  abrirModal('<h3>' + (trocar ? '🔄 Trocar comprovante' : '📎 Anexar comprovante') + '</h3><div style="font-size:13px;color:var(--mut2);margin-bottom:10px"><b>' + esc(c.beneficiario || '') + '</b> · ' + brl(c.valor) + ' · pago em ' + dtBR(c.data_pagamento) + '</div>'
    + (antigo ? '<div style="font-size:12px;color:var(--mut2);margin-bottom:10px">Arquivo atual: <b>' + esc(c.comprovante_nome || 'comprovante') + '</b> — será substituído. O pagamento e o Caixa não mudam.</div>' : '')
    + '<label class="bol-f">Comprovante (PDF ou foto)<input type="file" id="bf_comp" accept="application/pdf,image/*"></label>'
    + '<div class="bol-foot"><button class="bol-btn" onclick="Boletos.fechar()">Cancelar</button><button class="bol-btn acc" id="bf_ok">📎 Guardar comprovante</button></div>');
  document.getElementById('bf_ok').onclick = async () => {
    const arq = document.getElementById('bf_comp').files[0]; if (!arq) { aviso('Escolha o arquivo do comprovante', 'warn'); return; }
    const b = document.getElementById('bf_ok'); b.disabled = true; b.textContent = '⏳ Enviando...';
    try {
      await gravarComprovante(id, arq);
      if (antigo) fetch(SUPA_URL + '/storage/v1/object/anexos/' + antigo, { method: 'DELETE', headers: {'apikey': SUPA_KEY, 'Authorization': 'Bearer ' + token()} }).catch(() => {});
      fecharModal(); aviso(antigo ? '✅ Comprovante trocado' : '✅ Comprovante guardado'); await atualizar();
    }
    catch(e) { aviso('Erro: ' + e.message, 'err'); b.disabled = false; b.textContent = '📎 Guardar comprovante'; }
  };
}
async function desfazer(id){
  const c = ST.lista.find(x => x.id === id); if (!c) return;
  if (!confirm('Desfazer o pagamento de "' + (c.beneficiario || '') + '"? A saída de ' + brl(c.valor) + ' sai do Caixa da empresa' + (c.comprovante_path ? ' e o comprovante anexado é apagado' : '') + '.')) return;
  try {
    await rest('rpc/conta_pagar_desfazer', 'POST', { p_id: id }, 'return=minimal');
    if (c.comprovante_path) fetch(SUPA_URL + '/storage/v1/object/anexos/' + c.comprovante_path, { method: 'DELETE', headers: {'apikey': SUPA_KEY, 'Authorization': 'Bearer ' + token()} }).catch(() => {});
    aviso('Pagamento desfeito'); await atualizar();
  }
  catch(e) { aviso('Erro: ' + e.message, 'err'); }
}
async function verArquivo(id){
  const c = ST.lista.find(x => x.id === id); if (!c || !c.arquivo_path) return;
  if (c.arquivo_senha) { aviso('🔑 Senha do PDF: ' + c.arquivo_senha); try { navigator.clipboard.writeText(c.arquivo_senha); } catch(e) {} }
  await abrirAnexo(c.arquivo_path);
}
async function verComprovante(id){
  const c = await buscarConta(id); if (!c || !c.comprovante_path) { aviso('Essa conta ainda não tem comprovante', 'warn'); return; }
  await abrirAnexo(c.comprovante_path);
}
// Extrato do Caixa: abre o comprovante da conta ligada ao lançamento (ou pede para anexar)
async function comprovanteDoCaixa(caixaId){
  let c = ST.lista.find(x => String(x.caixa_id) === String(caixaId));
  if (!c) { try { c = ((await rest('contas_pagar?select=*&caixa_id=eq.' + caixaId)) || [])[0]; } catch(e) {} }
  if (!c) { aviso('Nenhuma conta ligada a esse lançamento', 'warn'); return; }
  if (c.comprovante_path) await abrirAnexo(c.comprovante_path); else await anexarComprovante(c.id);
}
async function abrirAnexo(path){
  const w = window.open('', '_blank');
  try {
    const r = await fetch(SUPA_URL + '/storage/v1/object/anexos/' + path, { headers: {'apikey': SUPA_KEY, 'Authorization': 'Bearer ' + token()} });
    if (!r.ok) throw new Error('não foi possível abrir');
    const url = URL.createObjectURL(await r.blob());
    if (w) w.location = url; else window.open(url, '_blank');
  } catch(e) { if (w) w.close(); aviso('Erro ao abrir arquivo: ' + e.message, 'err'); }
}
function filtrarCentro(k){ ST.centro = ['empresa','casa'].includes(k) ? k : 'todas'; desenhar(); }
// Troca Casa ⇄ Empresa (vale também para conta paga: é só classificação, o Caixa não muda)
async function trocarCentro(id){
  const c = await buscarConta(id); if (!c) return;
  const novo = centroDe(c) === 'casa' ? 'empresa' : 'casa';
  try {
    await rest('contas_pagar?id=eq.' + id, 'PATCH', { centro_custo: novo }, 'return=minimal');
    c.centro_custo = novo; const l = ST.lista.find(x => x.id === id); if (l) l.centro_custo = novo;
    aviso('Centro de custo: ' + CENTROS[novo]);
    desenhar();
    if (typeof ST.opts.aoMudar === 'function') { try { await ST.opts.aoMudar(); } catch(e) {} }
  } catch(e) { aviso('Erro: ' + e.message, 'err'); }
}
function togglePagos(){ ST.verPagos = !ST.verPagos; desenhar(); }
function toggleFuturos(){ ST.verFuturos = !ST.verFuturos; desenhar(); }
async function atualizar(){
  ST.ts = 0;   // força buscar de novo
  if (typeof ST.opts.aoMudar === 'function') { try { await ST.opts.aoMudar(); return; } catch(e) {} }
  await render(ST.hostId, ST.opts);
}

// ══════════════════════════════════════════════════════════════
// CARD NA ABA ALERTAS
// ══════════════════════════════════════════════════════════════
async function alerta(hostId, irPara){
  const el = document.getElementById(hostId); if (!el) return;
  if (!ehDono()) { el.innerHTML = ''; return; }
  css();
  try { if (!ST.carregado || Date.now() - (ST.ts || 0) > 60000) await carregar(); } catch(e) { el.innerHTML = ''; return; }
  const lim = somaDias(hoje(), 3);
  const lst = ST.lista.filter(c => c.status === 'pendente' && c.vencimento <= lim).sort((a,b) => a.vencimento.localeCompare(b.vencimento));
  const semComp = ST.lista.filter(c => c.status === 'pago' && !c.comprovante_path);
  if (!lst.length && !semComp.length) { el.innerHTML = ''; return; }
  const total = lst.reduce((s,c) => s + Number(c.valor||0), 0);
  let h = '<div class="bol-wrap" style="border-color:var(--r3,var(--r));margin:0 0 14px">'
    + '<div class="bol-top" style="margin-bottom:4px"><div class="bol-tit" style="color:var(--r)">💸 Contas a pagar' + (lst.length ? ' — ' + lst.length + ' · ' + brl(total) : '') + (semComp.length ? ' · 📎 ' + semComp.length + ' sem comprovante' : '') + '</div>'
    + (irPara ? '<button class="bol-btn" onclick="' + irPara + '">Abrir contas</button>' : '') + '</div>';
  lst.slice(0, 6).forEach(c => {
    const s = situacao(c);
    h += '<div class="bol-row"><span class="bol-st" style="color:' + s.cor + ';background:' + s.fundo + '">' + s.txt + '</span><div class="bol-info"><div class="n">' + esc(c.beneficiario || '') + '</div><div class="d">' + esc(c.descricao || '') + '</div></div><div class="bol-val">' + brl(c.valor) + '</div>'
      + '<div class="bol-acts">' + (c.linha_digitavel ? '<button class="bol-btn" onclick="Boletos.copiar(\'' + c.id + '\',\'linha\')">📋 Linha</button>' : '') + (c.pix_copia_cola ? '<button class="bol-btn" onclick="Boletos.copiar(\'' + c.id + '\',\'pix\')">📋 Pix</button>' : '') + '</div></div>';
  });
  semComp.forEach(c => {
    const s = situacao(c);
    h += '<div class="bol-row"><span class="bol-st" style="color:' + s.cor + ';background:' + s.fundo + '">' + s.txt + '</span><div class="bol-info"><div class="n">' + esc(c.beneficiario || '') + '</div><div class="d">' + esc(c.descricao || '') + '</div></div><div class="bol-val">' + brl(c.valor) + '</div>'
      + '<div class="bol-acts"><button class="bol-btn acc" onclick="Boletos.anexarComprovante(\'' + c.id + '\')">📎 Anexar comprovante</button></div></div>';
  });
  el.innerHTML = h + '</div>';
}

window.Boletos = {
  ehDono, render, alerta, escolherArquivo, arquivoEscolhido, novoManual, editar, salvar, excluir, checar, relerAgora,
  copiar, agendar, desagendar, pagar, desfazer, verArquivo, verComprovante, comprovanteDoCaixa, anexarComprovante, filtrarCentro, trocarCentro, togglePagos, toggleFuturos, fechar: fecharModal,
  _teste: { analisarLinha, analisarPix, fatorParaData, formatarLinha, crc16 }
};
})();
