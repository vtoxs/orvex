// ORVEX — servidor multiplayer online (time contra time)
// Corpo v4 + 3 roupas novas (v3.7): roupas velhas fora, so guerreira/
// tatica/streetwear por pecas + categoria tenis + 10 cabelos novos;
// look salvo antigo migra pra uma das novas no sanitizeLook.
// Matchmaking automático por modo (Solo/Duo/Squad) com botão JOGAR; sala privada
// por código continua como opção secundária pra jogar com amigos. Sem robôs.
// Servidor autoritativo: vida, dano, placar, respawn e fim de partida validados aqui.
// Contas de jogador (v1.3): criar conta/entrar salva personagem e estatísticas.
// Senha guardada só como hash scrypt com salt; sessão por token aleatório (hash guardado).
// Aviso de atualização (v1.4): servidor informa versão mais nova + link do APK em /version.
// Tela de entrada (v1.6): cliente abre em criar conta/entrar/convidado; protocolo de contas igual.
// Conjunto Agente Fantasma (v3.3): skin agente de terno original por pecas
// (mascara de gas/terno/calca social/sapato social), areas do Cofre.
// Conjunto Ninja Neon (v3.1): skin ninja futurista original por pecas
// (coque prateado/mascara/armadura/jogger/tenis neon), areas do Cofre.
// Conjunto Oni Carmesim (v3.1): skin samurai/oni original por pecas
// (mascara/quimono/bombacha/tabi/coque ronin), cada uma na sua area do
// Cofre; mask/maskColor aditivos, look antigo abre igual, MIN segue 2.0.
// Cofre (v3.0): tela de personagem estilo inventario (categorias, grade
// de itens com raridade, personagem grande a direita); so cliente,
// look/protocolo iguais aos da v2.9, MIN segue 2.0.
// Personagem por pecas (v2.9): cabelo/camiseta/calca/tenis/oculos separados
// (modelo+cor de cada peca, tirar/colocar), base pros skins futuros.
// Personagens V4 do Blender (v2.8): masculino/feminino humanizados aprovados;
// look ganhou glasses (0/1, aditivo: cliente antigo ignora), MIN segue 2.0.
// Correcoes visuais (v1.8): arma em primeira pessoa compacta, tracante some
// e para na parede/chao, respawn visivel; protocolo igual, MIN segue 1.4.
// Mapa neutro (v1.9): sem areas azul/vermelha no nascimento; so cliente, protocolo igual.
// Personagens urbanos (v2.0): estilo da referencia do usuario; so cliente.
// Aviso de atualizacao (v2.1): cliente reconsulta e mostra pendente no menu; MIN segue 2.0.
// Personagem de frente (v2.2): corpo remoto alinhado a mira; so cliente, protocolo igual.
// Personagem esportivo colorido (v2.2): opcao 3 do usuario; so cliente.
// Aviso definitivo (v2.3): causa era CORS (app em file://, /version sem
// Access-Control-Allow-Origin, fetch falhava calado). Correcao: CORS no
// /version e /health + versao enviada pelo WebSocket ao conectar.
// Aviso visivel (v2.4): cartao e chip de atualizacao bem maiores no cliente.
// Mapa novo + HUD novo + agachar/deitar (v2.4): Deserto Dourado alterna com a Vila Verde;
// cliente antigo (sem appVersion>=2.4) joga na Vila pra nao dessincronizar.
// Entrar com Google (v2.5): fluxo id_token/form_post no navegador, servidor
// valida assinatura/iss/aud/exp/nonce com as chaves publicas do Google,
// cria/recupera a conta e devolve a sessao pro jogo por polling com state
// de uso unico. Sem Client Secret em lugar nenhum; senha do Google nunca
// e pedida dentro do jogo.
// Login (v2.5): correcao urgente — na v2.4 o cliente quebrava ao carregar
// (posture usava POSTURES antes da declaracao) e nenhum botao da entrada
// funcionava. Aviso de atualizacao na entrada virou so chip, sem cobrir login.
// Sessao lembrada (v2.6): token longo (180 dias) e renovavel — cada abertura
// com sessao valida empurra o vencimento pra frente, entao quem joga nao
// precisa entrar de novo. Cliente guarda token+perfil no aparelho (no app,
// armazenamento nativo do Android) e abre direto no menu ja logado.
// Vida regenera (v2.0): apos 4s sem tomar dano, recupera ate 200 (servidor manda).
// Armas (v2.0): rifle/sniper/faca + granada, dano/alcance/cadencia no servidor.
// Folego (v2.0): correr gasta, recupera parado; velocidade validada aqui.
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const GOAL = parseInt(process.env.ORVEX_GOAL || '20', 10);       // eliminações pra vencer
const MATCH_TIME = parseInt(process.env.ORVEX_TIME || '600', 10); // 10 minutos por partida
const MODES = { solo: 1, duo: 2, squad: 4 }; // jogadores por time em cada modo
const QUEUE_WAIT_MS = parseInt(process.env.ORVEX_QUEUE_WAIT_MS || '12000', 10); // espera p/ começar com mínimo jogável
const COUNTDOWN_MS = parseInt(process.env.ORVEX_COUNTDOWN_MS || '3000', 10);   // contagem ao achar partida

// ===== ATUALIZAÇÃO DO APLICATIVO (aviso dentro do jogo) =====
// A CADA NOVA VERSÃO, trocar os 3 valores abaixo e republicar o servidor:
//   1) subir o APK novo e pegar o link de download dele;
//   2) LATEST_APP_VERSION = versão nova (ex.: '1.5');
//   3) UPDATE_URL = link de download do APK novo;
//   4) UPDATE_NOTES = novidades em uma frase curta.
// Quem abrir o jogo com versão antiga vê o aviso com botão ATUALIZAR.
// (Também dá pra trocar sem mexer no código, pelas variáveis de ambiente
//  ORVEX_LATEST_APP_VERSION / ORVEX_UPDATE_URL / ORVEX_UPDATE_NOTES.)
const LATEST_APP_VERSION = process.env.ORVEX_LATEST_APP_VERSION || '3.7';
const UPDATE_URL = process.env.ORVEX_UPDATE_URL || 'https://github.com/vtoxs/orvex/releases/download/v3.7/ORVEX-v3.7.apk'; // <-- link do APK mais novo (preencher a cada entrega)
const UPDATE_NOTES = process.env.ORVEX_UPDATE_NOTES || 'Corpo novo, 3 roupas novas (guerreira, tática e streetwear), tênis separado e 10 cabelos novos!';
const MIN_APP_VERSION = process.env.ORVEX_MIN_APP_VERSION || '2.0'; // mapa novo: versao antiga atravessaria as casas, entao o aviso fica forte
const MAP = 56;
// Aparencia do personagem: listas fechadas (mesmos tamanhos do cliente), sem texto livre
// v2.9: pecas separadas (cabelo/camiseta/calca/tenis/oculos, modelo+cor
// de cada uma), prontas pra skins futuras. Campos aditivos: cliente
// antigo ignora, look antigo migra (outfit vira cor da camiseta).
const LOOK_LIMITS = { hair: 5, hairColor: 8, outfit: 6, skin: 4, glasses: 1,
  shirt: 3, shirtColor: 10, pants: 3, pantsColor: 10, shoes: 3, shoesColor: 10, glassesColor: 10,
  mask: 1, maskColor: 10 };
const LOOK_DEFAULTS = { hair: 0, hairColor: 0, outfit: 0, skin: 1, glasses: 0,
  shirt: 2, shirtColor: 0, pants: 2, pantsColor: 1, shoes: 2, shoesColor: 0, glassesColor: 5,
  mask: 0, maskColor: 9 };
function sanitizeLook(l){
  l = (l && typeof l === 'object') ? l : {};
  const idx = (v, n, d) => { v = parseInt(v, 10); return Number.isFinite(v) ? clamp(v, 0, n - 1) : d; };
  // migracao v3.7: peca antiga de roupa vira uma das 3 novas
  const mig3 = (v, d) => { v = parseInt(v, 10);
    return Number.isFinite(v) ? (v >= 0 && v <= 2 ? v : ((v % 3) + 3) % 3) : d; };
  const out = { g: l.g === 'f' ? 'f' : 'm' };
  for (const k of Object.keys(LOOK_LIMITS))
    out[k] = (k === 'shirt' || k === 'pants' || k === 'shoes')
      ? mig3(l[k], LOOK_DEFAULTS[k])
      : idx(l[k], LOOK_LIMITS[k], LOOK_DEFAULTS[k]);
  return out;
}
const MAX_HP = 200;           // vida maxima (pedido do usuario)
const WEAPONS = {             // dano balanceado pra 200 de vida
  rifle:  { fireMs:110, dmgBody:40,  dmgHead:80,  mag:30, reloadMs:1300, range:130 },
  sniper: { fireMs:950, dmgBody:150, dmgHead:300, mag:5,  reloadMs:2200, range:200 },
  knife:  { fireMs:450, dmgBody:110, dmgHead:110, mag:0,  reloadMs:0,    range:2.8 },
};
const GRENADE = { count:2, fuseMs:1300, radius:7, maxDmg:140, minDmg:15, cooldownMs:800, speed:14 };
const SPRINT = { maxStamina:100, drainPerSec:20, regenPerSec:15, regenDelayMs:800, speed:11.6, walkSpeed:8.4, exhaustedUntil:25 };
/*__POSTURE_LOGIC_START__*/
/* Posturas (v2.4): em pe / agachado / deitado. Mesma tabela no cliente e
   no servidor: olho (camera e origem do tiro), alvo (cabeca/corpo) e
   velocidade maxima andam juntos, entao agachar/deitar protege de verdade
   atras de muro baixo e o servidor barra quem tentar correr deitado. */
const POSTURES={
  stand:{eye:1.62,headY:1.82,bodyY:1.00,headR:.42,bodyR:.72,speed:8.2,label:'EM PÉ'},
  crouch:{eye:1.05,headY:1.18,bodyY:.68,headR:.38,bodyR:.58,speed:4.2,label:'AGACHADO'},
  prone:{eye:.48,headY:.42,bodyY:.30,headR:.34,bodyR:.48,speed:1.6,label:'DEITADO'}};
function sanitizePosture(p){ return POSTURES[p]?p:'stand'; }
function postureInfo(p){ return POSTURES[sanitizePosture(p)]; }
/*__POSTURE_LOGIC_END__*/
const REGEN_DELAY_MS = parseInt(process.env.ORVEX_REGEN_DELAY_MS || '4000', 10); // sem dano por 4s comeca a recuperar
const REGEN_PER_SEC = parseFloat(process.env.ORVEX_REGEN_PER_SEC || '30');      // vida por segundo recuperando
function regenHp(hp, lastDamageAt, now, dtMs){ // pura, testavel
  if(hp<=0||hp>=MAX_HP||now-lastDamageAt<REGEN_DELAY_MS) return hp;
  return Math.min(MAX_HP, hp + REGEN_PER_SEC*dtMs/1000);
}

// ---------- Contas de jogador ----------
// Persistência em arquivo JSON com escrita atômica (tmp + rename). No Railway trial
// o disco é efêmero: um redeploy pode apagar o arquivo. ORVEX_ACCOUNTS_FILE permite
// apontar pra um volume persistente depois, sem mudar o código (troca por banco idem).
const ACCOUNTS_FILE = process.env.ORVEX_ACCOUNTS_FILE || path.join(__dirname, 'data', 'accounts.json');
const SESSION_MS = parseInt(process.env.ORVEX_SESSION_MS || String(180 * 24 * 60 * 60 * 1000), 10); // sessao lembrada: 180 dias, renovada a cada uso
let db = { accounts: {}, sessions: {} };
try {
  const raw = fs.readFileSync(ACCOUNTS_FILE, 'utf8');
  const parsed = JSON.parse(raw);
  if (parsed && typeof parsed === 'object') {
    db.accounts = parsed.accounts && typeof parsed.accounts === 'object' ? parsed.accounts : {};
    db.sessions = parsed.sessions && typeof parsed.sessions === 'object' ? parsed.sessions : {};
  }
} catch (e) { if (e.code !== 'ENOENT') console.log('ORVEX contas: arquivo ilegível, começando vazio'); }
{ // limpa sessoes vencidas ao subir (as validas continuam valendo e renovam no uso)
  let pruned = false;
  for (const [th, s] of Object.entries(db.sessions))
    if (!s || !s.expires || s.expires < Date.now()) { delete db.sessions[th]; pruned = true; }
  if (pruned) setImmediate(() => saveDb());
}
function saveDb() {
  try {
    fs.mkdirSync(path.dirname(ACCOUNTS_FILE), { recursive: true });
    const tmp = ACCOUNTS_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(db), { mode: 0o600 });
    fs.renameSync(tmp, ACCOUNTS_FILE); // troca atômica: nunca fica arquivo pela metade
  } catch (e) { console.log('ORVEX contas: falha ao salvar progresso'); }
}
const USER_RE = /^[A-Za-z0-9_.-]{3,14}$/;
function hashPassword(password, salt) {
  return new Promise((resolve, reject) =>
    crypto.scrypt(password, salt, 64, { N: 16384, r: 8, p: 1 }, (e, k) => e ? reject(e) : resolve(k)));
}
function levelOf(xp) { return Math.floor(Math.sqrt(Math.max(0, xp) / 100)) + 1; }
function profileOf(acc) {
  const xp = acc.stats.xp | 0, level = levelOf(xp);
  return { username: acc.username, look: sanitizeLook(acc.look),
    stats: { matches: acc.stats.matches | 0, wins: acc.stats.wins | 0,
      kills: acc.stats.kills | 0, deaths: acc.stats.deaths | 0, xp },
    level, xp, nextLevelXp: 100 * level * level };
}
function sessionHash(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}
function newSession(username) {
  const token = crypto.randomBytes(32).toString('base64url');
  db.sessions[sessionHash(token)] = { username: username.toLowerCase(), expires: Date.now() + SESSION_MS };
  saveDb();
  return token;
}
function sessionExpires(token) {
  const s = token && db.sessions[sessionHash(token)];
  return s ? s.expires : null;
}
function renewSession(token) { // sessao lembrada: usar renova o vencimento (deslizante)
  const s = token && db.sessions[sessionHash(token)];
  if (!s || s.expires < Date.now()) return null;
  if (s.expires < Date.now() + SESSION_MS - 60000) { // so grava se empurrar de verdade
    s.expires = Date.now() + SESSION_MS;
    saveDb();
  }
  return s.expires;
}
function accountFromToken(token) {
  if (!token || typeof token !== 'string' || token.length > 200) return null;
  const th = sessionHash(token);
  const s = db.sessions[th];
  if (!s) return null;
  if (s.expires < Date.now()) { delete db.sessions[th]; saveDb(); return null; }
  return db.accounts[s.username] || null;
}
// Limite simples de tentativas: 8 erros em 10 min (por conta+IP) bloqueia por 10 min.
const loginFails = new Map();
function loginBlocked(key) {
  const rec = loginFails.get(key);
  return !!(rec && rec.until > Date.now());
}
function noteLoginFail(key) {
  const now = Date.now();
  let rec = loginFails.get(key);
  if (!rec || now - rec.first > 10 * 60 * 1000) rec = { count: 0, first: now, until: 0 };
  rec.count++;
  if (rec.count >= 8) rec.until = now + 10 * 60 * 1000;
  loginFails.set(key, rec);
}

// ---------- Entrar com Google (OAuth id_token, sem segredo) ----------
// O jogo pede /auth/google/start, abre a URL do Google no navegador e fica
// consultando /auth/google/poll. O Google devolve o id_token por POST no
// /auth/google/callback; aqui validamos de verdade antes de criar sessao.
const GOOGLE_CLIENT_ID = process.env.ORVEX_GOOGLE_CLIENT_ID ||
  '60750874277-l1if0mkf7f7hbqornd5g46miov65srfg.apps.googleusercontent.com';
const GOOGLE_REDIRECT_URI = process.env.ORVEX_GOOGLE_REDIRECT_URI ||
  'https://orvex-production.up.railway.app/auth/google/callback';
const GOOGLE_CERTS_URL = process.env.ORVEX_GOOGLE_CERTS_URL ||
  'https://www.googleapis.com/oauth2/v3/certs';
const googlePending = new Map(); // state -> {nonce, look, expires, result}
let googleCertsCache = { at: 0, keys: [] };
async function googleCerts() {
  if (Date.now() - googleCertsCache.at < 60 * 60 * 1000 && googleCertsCache.keys.length)
    return googleCertsCache.keys;
  const r = await fetch(GOOGLE_CERTS_URL);
  if (!r.ok) throw new Error('certs http ' + r.status);
  const j = await r.json();
  googleCertsCache = { at: Date.now(), keys: Array.isArray(j.keys) ? j.keys : [] };
  return googleCertsCache.keys;
}
function b64urlJson(part) {
  return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
}
async function verifyGoogleIdToken(idToken, expectedNonce) {
  const parts = String(idToken || '').split('.');
  if (parts.length !== 3) throw new Error('token malformado');
  const header = b64urlJson(parts[0]);
  const payload = b64urlJson(parts[1]);
  if (header.alg !== 'RS256' || !header.kid) throw new Error('alg/kid invalido');
  const keys = await googleCerts();
  const jwk = keys.find(k => k.kid === header.kid);
  if (!jwk) throw new Error('chave desconhecida');
  const key = crypto.createPublicKey({ key: jwk, format: 'jwk' });
  const ok = crypto.verify('sha256', Buffer.from(parts[0] + '.' + parts[1]),
    key, Buffer.from(parts[2], 'base64url'));
  if (!ok) throw new Error('assinatura invalida');
  const now = Math.floor(Date.now() / 1000);
  if (payload.iss !== 'https://accounts.google.com' && payload.iss !== 'accounts.google.com')
    throw new Error('iss invalido');
  if (payload.aud !== GOOGLE_CLIENT_ID) throw new Error('aud invalido');
  if (!payload.exp || payload.exp < now) throw new Error('token expirado');
  if (!payload.sub) throw new Error('sem sub');
  if (expectedNonce && payload.nonce !== expectedNonce) throw new Error('nonce invalido');
  if (payload.email && payload.email_verified === false) throw new Error('email nao verificado');
  return payload;
}
function googleUsernameBase(payload) {
  const raw = String((payload.email || '').split('@')[0] || payload.name || 'jogador');
  let base = raw.normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^A-Za-z0-9_.-]/g, '').slice(0, 14);
  if (base.length < 3) base = ('jogador' + base).slice(0, 14);
  return base;
}
function accountFromGoogle(payload, look) {
  for (const acc of Object.values(db.accounts))
    if (acc.googleSub && acc.googleSub === payload.sub) return { acc, created: false };
  const base = googleUsernameBase(payload);
  let username = base, n = 2;
  while (db.accounts[username.toLowerCase()]) {
    const suffix = String(n++);
    username = base.slice(0, 14 - suffix.length) + suffix;
  }
  const acc = { username, salt: '', hash: '', googleSub: payload.sub,
    email: payload.email || '', createdAt: Date.now(), look: sanitizeLook(look),
    stats: { matches: 0, wins: 0, kills: 0, deaths: 0, xp: 0 } };
  db.accounts[username.toLowerCase()] = acc;
  saveDb();
  return { acc, created: true };
}
function googleAuthUrl(state, nonce) {
  const q = new URLSearchParams({
    client_id: GOOGLE_CLIENT_ID, redirect_uri: GOOGLE_REDIRECT_URI,
    response_type: 'id_token', response_mode: 'form_post',
    scope: 'openid email profile', state, nonce, prompt: 'select_account',
  });
  return 'https://accounts.google.com/o/oauth2/v2/auth?' + q.toString();
}
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', c => { data += c; if (data.length > (limit || 16384)) reject(new Error('body grande')); });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}
function googlePage(res, title, msg) {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end('<!DOCTYPE html><html lang="pt-BR"><head><meta charset="utf-8">' +
    '<meta name="viewport" content="width=device-width,initial-scale=1"><title>ORVEX</title></head>' +
    '<body style="background:#0b0e14;color:#fff;font-family:Arial,sans-serif;text-align:center;padding:48px 20px">' +
    '<div style="font-size:44px;font-weight:900"><span style="color:#ff6a00">O</span>RVEX</div>' +
    '<h1 style="font-size:26px">' + title + '</h1><p style="font-size:18px;color:#ffd9b8">' + msg + '</p></body></html>');
}
async function handleGoogleHttp(req, res, url) {
  const cors = { 'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type' };
  const json = (code, obj) => { res.writeHead(code,
    { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...cors });
    res.end(JSON.stringify(obj)); };
  if (req.method === 'OPTIONS') { res.writeHead(204, cors); res.end(); return true; }
  if (url.pathname === '/auth/google/start' && req.method === 'POST') {
    let look = null;
    try { look = JSON.parse(await readBody(req) || '{}').look; } catch (e) {}
    for (const [k, v] of googlePending) if (v.expires < Date.now()) googlePending.delete(k);
    const state = crypto.randomBytes(32).toString('base64url');
    const nonce = crypto.randomBytes(32).toString('base64url');
    googlePending.set(state, { nonce, look, expires: Date.now() + 10 * 60 * 1000, result: null });
    json(200, { ok: true, state, url: googleAuthUrl(state, nonce) });
    return true;
  }
  if (url.pathname === '/auth/google/poll' && req.method === 'GET') {
    const state = url.searchParams.get('state') || '';
    const pending = googlePending.get(state);
    if (!pending || pending.expires < Date.now()) {
      googlePending.delete(state);
      json(404, { ok: false, error: 'Login com Google expirou. Tenta de novo.' });
      return true;
    }
    if (!pending.result) { json(200, { ok: true, pending: true }); return true; }
    googlePending.delete(state); // uso unico: sessao so e entregue uma vez
    if (pending.result.error) json(200, { ok: false, error: pending.result.error });
    else json(200, { ok: true, pending: false, ...pending.result });
    return true;
  }
  if (url.pathname === '/auth/google/callback' && req.method === 'POST') {
    let form;
    try { form = new URLSearchParams(await readBody(req, 32768)); }
    catch (e) { googlePage(res, 'Deu erro no login', 'Volta pro ORVEX e tenta de novo.'); return true; }
    const state = form.get('state') || '';
    const pending = googlePending.get(state);
    if (!pending || pending.expires < Date.now()) {
      googlePage(res, 'Login expirou', 'Volta pro ORVEX e toca em Entrar com Google de novo.');
      return true;
    }
    try {
      if (form.get('error')) throw new Error('google recusou');
      const payload = await verifyGoogleIdToken(form.get('id_token'), pending.nonce);
      const { acc, created } = accountFromGoogle(payload, pending.look);
      const token = newSession(acc.username);
      pending.result = { token, profile: profileOf(acc), created, sessionExpires: sessionExpires(token) };
      googlePage(res, '✅ Login feito!', 'Volta pro ORVEX que você já entrou. Pode fechar esta página.');
    } catch (e) {
      pending.result = { error: 'O Google não confirmou o login. Tenta de novo ou entra como convidado.' };
      googlePage(res, 'Não deu pra entrar', 'Volta pro ORVEX e tenta de novo, ou entra como convidado.');
    }
    return true;
  }
  return false;
}

/*__MAP_LOGIC_START__*/
/* Mapas v2.4: Vila Verde (v2.0) e Deserto Dourado (novo), layouts e
   visuais diferentes, casas que da pra entrar, algumas de dois andares
   com laje por rampas, barreiras/muros e respawns proprios. Simetricos
   pros dois times. Mesma funcao no cliente e no servidor:
   caixas {x,z,w,d,h,y0,kind} (h=topo, y0=base), rampas e respawns. */
const MAP_LIST=[{id:'vila',name:'🏡 Vila Verde'},{id:'deserto',name:'🏜️ Deserto Dourado'}];
function mapInfo(id){ return MAP_LIST.find(m=>m.id===id)||MAP_LIST[0]; }
function buildMapData(mapId){
  const info=mapInfo(mapId), desert=info.id==='deserto';
  const boxes=[],ramps=[];
  const B=(x,z,w,d,h,y0,kind,color)=>boxes.push({x,z,w,d,h,y0:y0||0,kind:kind||'wall',color:color||0});
  const R=(x,z,w,d,axis,dir,h0,h1)=>ramps.push({x,z,w,d,axis,dir,h0,h1});
  // Props do BOB v3.6 (caixa/barreira/barril): cobertura nos dois mapas,
  // conjuntos simetricos pros dois times, longe de spawn e sem fechar as
  // ruas em cruz nem as portas. A caixa aqui e o colisor (movimento e tiro
  // param nela, cliente e servidor); o visual e o GLB real embutido.
  function addProps(){
    const P=(kind,x,z,w,d,h,rot)=>boxes.push({x,z,w,d,h,y0:0,kind,rot:rot||0,color:0});
    [[10,20],[-10,-20],[-10,20],[10,-20],[20,10],[-20,-10],[-20,10],[20,-10]]
      .forEach(p=>P('prop-caixa',p[0],p[1],1.7,1.7,1.6,0));
    P('prop-barreira',11,0,.95,2.7,1.35,1); P('prop-barreira',-11,0,.95,2.7,1.35,1);
    P('prop-barreira',0,11,2.7,.95,1.35,0); P('prop-barreira',0,-11,2.7,.95,1.35,0);
    [[11.9,18.1],[-11.9,-18.1],[-11.9,18.1],[11.9,-18.1],
     [18.1,11.9],[-18.1,-11.9],[-18.1,11.9],[18.1,-11.9]]
      .forEach(p=>P('prop-barril',p[0],p[1],1,1,1.45,0));
  }
  // muros da borda
  B(0,-57,116,2,5,0,'border');B(0,57,116,2,5,0,'border');
  B(-57,0,2,116,5,0,'border');B(57,0,2,116,5,0,'border');
  // casa: porta virada pro centro do mapa, janelas nas laterais, interior livre
  function house(cx,cz,twoStory,color,pal){
    pal=pal||{roof:0x5f6670,platform:0x8a8f98,floor:0x9a7b5a,crate:0x8a6a4a};
    const sx=cx<0?-1:1,sz=cz<0?-1:1,W=12,D=9,T=.5;
    const H=twoStory?6.4:3.4, frontZ=cz-sz*(D/2-T/2), backZ=cz+sz*(D/2-T/2);
    const doorX=cx-2.2*sx, doorW=1.9;
    // parede da frente com vao da porta + verga por cima
    const leftW=(doorX-doorW/2)-(cx-W/2), rightW=(cx+W/2)-(doorX+doorW/2);
    B(cx-W/2+leftW/2,frontZ,leftW,T,H,0,'wall',color);
    B(cx+W/2-rightW/2,frontZ,rightW,T,H,0,'wall',color);
    B(doorX,frontZ,doorW,T,H,2.45,'wall',color);
    B(cx,backZ,W,T,H,0,'wall',color); // parede dos fundos
    // laterais com janela (peitoril + parte de cima + pilares)
    [-1,1].forEach(side=>{
      const x=cx+side*(W/2-T/2);
      B(x,cz,T,D,1.0,0,'wall',color);
      B(x,cz,T,D,H,2.3,'wall',color);
      B(x,cz-sz*3.4,T,1.6,2.3,1.0,'wall',color);
      B(x,cz+sz*3.4,T,1.6,2.3,1.0,'wall',color);
    });
    if(!twoStory){
      // laje plana + rampa externa lateral pra subir no telhado
      B(cx,cz,W+.4,D+.4,3.65,3.4,'roof',pal.roof);
      B(cx,frontZ,W+.4,T,4.35,3.65,'parapet',color);
      B(cx,backZ,W+.4,T,4.35,3.65,'parapet',color);
      B(cx-(W/2-T/2),cz,T,D,4.35,3.65,'parapet',color);
      const rx=cx+sx*(W/2+1.6);
      R(rx,cz,2.4,10,'z',sz,0,3.65); // sobe em direcao aos fundos ate a laje
      B(rx,cz+sz*5.6,2.4,1.6,3.65,0,'platform',pal.platform);
      return;
    }
    // dois andares: piso superior na metade dos fundos, rampa interna ate ele,
    // segunda rampa ate a laje (abertura no teto sobre a rampa)
    B(cx,cz+sz*2.1,W-1,4.4,3.25,3.0,'floor',pal.floor);
    R(cx+3.6*sx,cz,2.2,7.6,'z',sz,0,3.25);            // terreo -> 2o andar
    R(cx-3.6*sx,cz,2.2,7.6,'z',-sz,3.25,6.55);        // 2o andar -> laje
    B(cx+2.6*sx,cz,6.6,D+.4,6.8,6.55,'roof',pal.roof); // laje (lado sem abertura)
    B(cx-4.9*sx,cz+sz*2.6,2.6,4.2,6.8,6.55,'roof',pal.roof);
    // mureta da laje com abertura onde a rampa chega
    B(cx,frontZ,W+.4,T,7.5,6.8,'parapet',color);
    B(cx,backZ,W+.4,T,7.5,6.8,'parapet',color);
    B(cx+sx*(W/2-T/2),cz,T,D,7.5,6.8,'parapet',color);
    B(cx-sx*(W/2-T/2),cz+sz*2.4,T,4.4,7.5,6.8,'parapet',color);
    // movel simples dentro (mesa/balcao de cobertura)
    B(cx+1.5*sx,cz+sz*2.6,2.6,1.1,1.05,0,'crate',pal.crate);
  }
  if(!desert){
  house(-20,-20,true,0xb08968); house(20,20,true,0xb08968);   // diagonal: dois andares + laje
  house(20,-20,false,0xa8836a); house(-20,20,false,0xa8836a); // diagonal: um andar + laje por rampa
  // casa central de um andar, duas portas (frente e fundos), laje por rampa
  (function(){
    const cx=0,cz=0,W=10,D=10,T=.5,H=3.4,color=0xc0a080;
    [-1,1].forEach(sz=>{
      const z=cz+sz*(D/2-T/2),doorX=sz*2;
      const leftW=(doorX-.95)-(cx-W/2),rightW=(cx+W/2)-(doorX+.95);
      B(cx-W/2+leftW/2,z,leftW,T,H,0,'wall',color);
      B(cx+W/2-rightW/2,z,rightW,T,H,0,'wall',color);
      B(doorX,z,1.9,T,H,2.45,'wall',color);
    });
    [-1,1].forEach(side=>{
      const x=cx+side*(W/2-T/2);
      B(x,cz,T,D,1.0,0,'wall',color); B(x,cz,T,D,H,2.3,'wall',color);
      B(x,cz-3.6,T,1.8,2.3,1.0,'wall',color); B(x,cz+3.6,T,1.8,2.3,1.0,'wall',color);
    });
    B(cx,cz,W+.4,D+.4,3.65,3.4,'roof',0x5f6670);
    B(cx,cz-(D/2-T/2),W+.4,T,4.35,3.65,'parapet',color);
    B(cx,cz+(D/2-T/2),W+.4,T,4.35,3.65,'parapet',color);
    R(cx+W/2+1.6,cz,2.4,11,'z',1,0,3.65);
    B(cx+W/2+1.6,cz+6.1,2.4,1.6,3.65,0,'platform',0x8a8f98);
    B(cx-2,cz,2.4,1.1,1.05,0,'crate',0x8a6a4a);
  })();
  // barreiras, muros baixos e caixas de cobertura (simetricos)
  const spots=[
    [-34,0,8,14,5],[34,0,8,14,5],[0,-34,14,8,5],[0,34,14,8,5],
    [-13,-34,6,6,3.4],[13,34,6,6,3.4],[13,-34,6,6,3.4],[-13,34,6,6,3.4],
    [-38,-38,7,7,4],[38,38,7,7,4],[38,-38,7,7,4],[-38,38,7,7,4],
    [-9,-13,4,4,2.2],[9,13,4,4,2.2],[9,-13,4,4,2.2],[-9,13,4,4,2.2],
    [-26,14,5,5,2.6],[26,-14,5,5,2.6],[26,14,5,5,2.6],[-26,-14,5,5,2.6],
    [-16,0,1.2,10,2.4],[16,0,1.2,10,2.4],[0,-16,10,1.2,2.4],[0,16,10,1.2,2.4],
    [-44,-8,6,1.2,2.2],[44,8,6,1.2,2.2],[-44,8,1.2,6,2.2],[44,-8,1.2,6,2.2],
    [-14,-44,6,1.2,2.2],[14,44,6,1.2,2.2],[14,-44,1.2,6,2.2],[-14,44,1.2,6,2.2]
  ];
  spots.forEach(s=>B(s[0],s[1],s[2],s[3],s[4],0,s[4]>=5?'building':'crate',s[4]>=5?0x7f8c99:0xd9a441));
  [[-46,-14],[46,14],[-46,26],[46,-26],[-16,-46],[16,46]].forEach(p=>
    B(p[0],p[1],1,1,3,0,'tree',0x6b4a2b));
  addProps();
  return {id:info.id,name:info.name,boxes,ramps,respawns:[[0,48],[0,-48],[48,0],[-48,0],
    [44,44],[-44,-44],[44,-44],[-44,44],[-30,44],[30,-44],[30,44],[-30,-44],
    [44,20],[-44,-20],[-44,20],[44,-20],[0,24],[0,-24],[24,0],[-24,0]]};
  }
  // ===== Deserto Dourado: casas de adobe, bazar central, ruinas e cactos =====
  const pal={roof:0x9c4a2f,platform:0xc98d54,floor:0xb98a5e,crate:0x8a5a34};
  house(-25,-18,true,0xd9a066,pal); house(25,18,true,0xd9a066,pal); // dois andares + laje
  house(25,-25,false,0xe0b078,pal); house(-25,25,false,0xe0b078,pal); // um andar + laje por rampa
  // bazar central: entradas nos 4 lados, barracas dentro, telhado com claraboia
  (function(){
    const color=0xdca96f,T=.5,H=3.2;
    [-1,1].forEach(sz=>{
      const z=sz*6;
      B(-5.6,z,6.8,T,H,0,'wall',color); B(5.6,z,6.8,T,H,0,'wall',color);
      B(0,z,4.4,T,H,2.45,'wall',color); // verga sobre a entrada
    });
    [-1,1].forEach(sx=>{
      const x=sx*9;
      B(x,-4,T,4,H,0,'wall',color); B(x,4,T,4,H,0,'wall',color);
      B(x,0,T,4,H,2.45,'wall',color);
    });
    // telhado em faixas terracota/turquesa dos dois lados (centro aberto)
    [-1,1].forEach(sz=>{
      [-6,0,6].forEach((x,i)=>B(x,sz*3.8,6.1,4.8,3.55,3.3,'roof',i===1?0x2a9d8f:0x9c4a2f));
    });
    R(6,10.5,2.4,10,'z',-1,0,3.55); B(6,5.2,2.4,1.8,3.55,0,'platform',pal.platform);
    R(-6,-10.5,2.4,10,'z',1,0,3.55); B(-6,-5.2,2.4,1.8,3.55,0,'platform',pal.platform);
    [[-4,-2.5],[4,2.5],[4,-2.5],[-4,2.5]].forEach(p=>B(p[0],p[1],3,1.2,1.1,0,'crate',0x8a5a34));
    B(0,0,3,3,1.2,0,'crate',0x2a9d8f); // fonte central de cobertura
  })();
  // torres, ruinas, muros de adobe e caixas (simetria de 180 graus = justo)
  const dspots=[
    [-42,0,8,16,6],[42,0,8,16,6],[0,-40,14,7,5.5],[0,40,14,7,5.5],
    [-42,-42,8,8,4.5],[42,42,8,8,4.5],[42,-42,8,8,4.5],[-42,42,8,8,4.5],
    [-14,-36,12,1.4,2.6],[14,36,12,1.4,2.6],[14,-36,12,1.4,2.6],[-14,36,12,1.4,2.6],
    [-38,18,1.4,12,2.6],[38,-18,1.4,12,2.6],[38,18,1.4,12,2.6],[-38,-18,1.4,12,2.6],
    [-12,-12,4.5,4.5,2.4],[12,12,4.5,4.5,2.4],[12,-12,4.5,4.5,2.4],[-12,12,4.5,4.5,2.4],
    [-30,-2,7,1.4,2.2],[30,2,7,1.4,2.2],[-30,10,1.4,7,2.2],[30,-10,1.4,7,2.2],
    [-6,-24,5,5,2.8],[6,24,5,5,2.8],[6,-24,5,5,2.8],[-6,24,5,5,2.8],
    [-46,28,6,1.2,2.2],[46,-28,6,1.2,2.2],[46,28,6,1.2,2.2],[-46,-28,6,1.2,2.2]
  ];
  dspots.forEach(sp=>B(sp[0],sp[1],sp[2],sp[3],sp[4],0,sp[4]>=4.5?'building':'crate',
    sp[4]>=4.5?0xc98d54:0xe0b078));
  [[-48,-18],[48,18],[48,-18],[-48,18],[-18,-48],[18,48],[18,-48],[-18,48],
   [-34,36],[34,-36],[34,36],[-34,-36]].forEach(p=>B(p[0],p[1],1,1,3.2,0,'cactus',0x2e7d4f));
  addProps();
  return {id:info.id,name:info.name,boxes,ramps,respawns:[[0,50],[0,-50],[50,0],[-50,0],
    [48,48],[-48,-48],[48,-48],[-48,48],[-34,44],[34,-44],[34,44],[-34,-44],
    [44,12],[-44,-12],[-44,12],[44,-12],[0,28],[0,-28],[28,0],[-28,0]]};
}
function groundHeightAt(data,x,z,curY){ // chao sob o jogador: laje/piso/rampa ou 0
  let g=0;
  for(const b of data.boxes){
    if(b.kind!=='roof'&&b.kind!=='floor'&&b.kind!=='platform')continue;
    if(x>b.x-b.w/2&&x<b.x+b.w/2&&z>b.z-b.d/2&&z<b.z+b.d/2&&b.h<=curY+.65&&b.h>g)g=b.h;
  }
  for(const r of data.ramps){
    if(x>r.x-r.w/2&&x<r.x+r.w/2&&z>r.z-r.d/2&&z<r.z+r.d/2){
      const t=r.axis==='z'?(z-(r.z-r.d/2))/r.d:(x-(r.x-r.w/2))/r.w;
      const h=r.dir>0?r.h0+(r.h1-r.h0)*t:r.h1-(r.h1-r.h0)*t;
      if(h<=curY+.65&&h>g)g=h;
    }
  }
  return g;
}
function collideBoxes(data,pos,r){ // empurra pra fora das paredes (sem atravessar)
  for(const b of data.boxes){
    if(pos.y>=b.h-.01)continue;                 // em cima da caixa/laje
    if(pos.y+1.65<=(b.y0||0))continue;          // embaixo da laje/piso
    const minX=b.x-b.w/2,maxX=b.x+b.w/2,minZ=b.z-b.d/2,maxZ=b.z+b.d/2;
    const nx=Math.max(minX,Math.min(maxX,pos.x)),nz=Math.max(minZ,Math.min(maxZ,pos.z));
    const dx=pos.x-nx,dz=pos.z-nz,d2=dx*dx+dz*dz;
    if(d2<r*r){
      if(d2<1e-6){ // centro dentro da caixa: sai pelo lado mais perto
        const dl=pos.x-minX,dr=maxX-pos.x,dn=pos.z-minZ,df=maxZ-pos.z,m=Math.min(dl,dr,dn,df);
        if(m===dl)pos.x=minX-r;else if(m===dr)pos.x=maxX+r;else if(m===dn)pos.z=minZ-r;else pos.z=maxZ+r;
        continue;
      }
      const d=Math.sqrt(d2); pos.x=nx+dx/d*r; pos.z=nz+dz/d*r;
    }
  }
}
/*__MAP_LOGIC_END__*/

const MAP_DATAS={};
const COLLIDERS_BY_MAP={};
for(const info of MAP_LIST){
  MAP_DATAS[info.id]=buildMapData(info.id);
  COLLIDERS_BY_MAP[info.id]=MAP_DATAS[info.id].boxes.map(b=>({minX:b.x-b.w/2,maxX:b.x+b.w/2,
    minZ:b.z-b.d/2,maxZ:b.z+b.d/2,h:b.h,y0:b.y0||0}));
}
let nextMapIndex=1; // primeira partida compativel ja mostra o Deserto Dourado; depois alterna
function supportsMaps(player){ // cliente v2.4+ sabe trocar de mapa; antigo fica na Vila
  const parts=String(player&&player.appVersion||'').split('.').map(v=>parseInt(v,10)||0);
  return parts[0]>2||(parts[0]===2&&(parts[1]||0)>=4);
}
function chooseMap(players){
  if(!players.every(supportsMaps))return mapInfo('vila');
  const info=MAP_LIST[nextMapIndex%MAP_LIST.length]; nextMapIndex++;
  return info;
}
function setRoomMap(room,info){ room.mapId=info.id; room.mapName=info.name; }
function mapFields(room){ const info=mapInfo(room&&room.mapId);
  return {mapId:info.id,mapName:(room&&room.mapName)||info.name}; }
function roomColliders(room){ return COLLIDERS_BY_MAP[mapInfo(room&&room.mapId).id]; }

const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://localhost');
  if (url.pathname.startsWith('/auth/google/')) {
    handleGoogleHttp(req, res, url).catch(() => {
      if (!res.headersSent) { res.writeHead(500, {'Content-Type':'application/json','Access-Control-Allow-Origin':'*'}); }
      res.end(JSON.stringify({ ok: false, error: 'Deu erro no servidor. Tenta de novo.' }));
    });
  } else if (req.url === '/' || req.url === '/index.html') {
    const file = path.join(__dirname, 'public', 'index.html');
    fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(200, {'Content-Type':'text/plain; charset=utf-8'}); res.end('ORVEX servidor online.'); }
      else { res.writeHead(200, {'Content-Type':'text/html; charset=utf-8'}); res.end(data); }
    });
  } else if (req.url === '/version' || req.url.startsWith('/version?')) {
    // O aplicativo consulta aqui ao abrir pra saber se tem atualização nova.
    res.writeHead(200, {'Content-Type':'application/json', 'Cache-Control':'no-store', 'Access-Control-Allow-Origin':'*'}); // CORS: app roda em file:// (origem null), sem isto o fetch do aviso falha no WebView
    res.end(JSON.stringify({ ok: true, game: 'ORVEX', latestApp: LATEST_APP_VERSION,
      minApp: MIN_APP_VERSION, updateUrl: UPDATE_URL, notes: UPDATE_NOTES }));
  } else if (req.url === '/health') {
    res.writeHead(200, {'Content-Type':'application/json', 'Access-Control-Allow-Origin':'*'});
    res.end(JSON.stringify({ ok: true, game: 'ORVEX', version: '3.7', latestApp: LATEST_APP_VERSION,
      rooms: rooms.size,
      accounts: Object.keys(db.accounts).length,
      queues: Object.fromEntries(Object.entries(queues).map(([m,q])=>[m,q.length])) }));
  } else { res.writeHead(404); res.end(); }
});

const rooms = new Map(); // code -> room
const queues = { solo: [], duo: [], squad: [] }; // filas de matchmaking por modo (FIFO)
let nextId = 1;
const clamp = (v,a,b)=>Math.max(a,Math.min(b,v));
function makeCode(){
  const chars='ABCDEFGHJKMNPQRSTUVWXYZ23456789';
  let code; do { code=''; for(let i=0;i<4;i++) code+=chars[Math.floor(Math.random()*chars.length)]; } while(rooms.has(code));
  return code;
}
function pickRespawn(room,player){ // ponto aleatorio do mapa atual, longe de inimigos
  const enemies=[...room.players.values()].filter(p=>p.alive&&p.team!==player.team&&p.id!==player.id);
  const points=MAP_DATAS[mapInfo(room.mapId).id].respawns;
  const pts=[...points].sort(()=>Math.random()-.5);
  let best=null,bestDist=-1;
  for(const pt of pts){
    const d=enemies.length?Math.min(...enemies.map(e=>Math.hypot(e.x-pt[0],e.z-pt[1]))):999;
    if(d>=18)return {x:pt[0],z:pt[1]};
    if(d>bestDist){bestDist=d;best=pt;}
  }
  return {x:best[0],z:best[1]};
}
function spawnFor(team, idx){
  const z = team==='blue' ? MAP-8 : -MAP+8;
  const x = [-9,-3,3,9][idx % 4];
  return { x, y:0, z, yaw: team==='blue' ? 0 : Math.PI };
}
function publicPlayers(room){
  return [...room.players.values()].map(p=>({id:p.id,name:p.name,team:p.team,host:p.id===room.hostId,
    x:p.x,y:p.y,z:p.z,yaw:p.yaw,hp:p.hp,alive:p.alive,look:p.look,posture:sanitizePosture(p.posture)}));
}
function broadcast(room, obj){
  const s=JSON.stringify(obj);
  for(const p of room.players.values()) if(p.ws.readyState===1) p.ws.send(s);
}
function sendLobby(room){ broadcast(room,{t:'lobby',...mapFields(room),players:publicPlayers(room)}); }
function teamCounts(room){
  let b=0,r=0; for(const p of room.players.values()) (p.team==='blue'?b++:r++);
  return {b,r};
}
function pickTeam(room){
  const {b,r}=teamCounts(room), ts=room.teamSize;
  if(b<ts && (r>=ts || b<=r)) return 'blue';
  if(r<ts) return 'red';
  return null;
}
function startMatch(room){
  if(room.countdownTimer){clearTimeout(room.countdownTimer);room.countdownTimer=null;}
  if(room.phase==='ended'){ // revanche na mesma sala: troca pro outro mapa
    const players=[...room.players.values()];
    if(players.every(supportsMaps))setRoomMap(room,MAP_LIST.find(m=>m.id!==room.mapId)||MAP_LIST[0]);
    else setRoomMap(room,mapInfo('vila'));
  }
  if(!room.mapId)setRoomMap(room,chooseMap([...room.players.values()]));
  room.phase='playing'; room.scores={blue:0,red:0}; room.endsAt=Date.now()+MATCH_TIME*1000;
  room.credited=new Set();
  const idx={blue:0,red:0};
  for(const p of room.players.values()){
    const s=spawnFor(p.team, idx[p.team]++);
    p.x=s.x;p.y=0;p.z=s.z;p.yaw=s.yaw;p.hp=MAX_HP;p.alive=true;p.respawnAt=0;p.lastDamageAt=0;resetLoadout(p);
    p.matchKills=0; p.matchDeaths=0;
  }
  broadcast(room,{t:'begin',goal:GOAL,scores:room.scores,timeLeft:MATCH_TIME,...mapFields(room),players:publicPlayers(room)});
}
// Salva estatísticas/XP de quem está logado (convidado não salva nada).
function creditMatch(room, p, won){
  if(!p.account || !room.credited || room.credited.has(p.id)) return;
  room.credited.add(p.id);
  const st=p.account.stats;
  const kills=p.matchKills|0, deaths=p.matchDeaths|0;
  const xpGain=20+(won?30:0)+kills*10;
  st.matches=(st.matches|0)+1; if(won)st.wins=(st.wins|0)+1;
  st.kills=(st.kills|0)+kills; st.deaths=(st.deaths|0)+deaths; st.xp=(st.xp|0)+xpGain;
  p.account.look=sanitizeLook(p.look);
  saveDb();
  if(p.ws.readyState===1) p.ws.send(JSON.stringify({t:'profile',profile:profileOf(p.account),
    lastMatch:{xp:xpGain,kills,deaths,won:!!won}}));
}
function endMatch(room){
  if(room.phase!=='playing')return;
  room.phase='ended';
  const {blue,red}=room.scores;
  const winner = blue===red ? 'draw' : (blue>red?'blue':'red');
  broadcast(room,{t:'end',winner,scores:room.scores});
  for(const p of room.players.values()) creditMatch(room,p,winner===p.team);
  sendLobby(room);
}

// ---------- Matchmaking automático (botão JOGAR) ----------
function queueInfo(mode){
  return {t:'queue',mode,count:queues[mode].length,needed:MODES[mode]*2,
    waitMs:QUEUE_WAIT_MS};
}
function notifyQueue(mode){
  const info=JSON.stringify(queueInfo(mode));
  for(const e of queues[mode]) if(e.player.ws.readyState===1) e.player.ws.send(info);
}
function removeFromQueue(player, notify=true){
  const mode=player.queueMode; if(!mode) return false;
  const q=queues[mode], i=q.findIndex(e=>e.player===player);
  if(i>=0) q.splice(i,1);
  player.queueMode=null; player.queueSince=0;
  if(notify) notifyQueue(mode);
  return i>=0;
}
function formMatch(mode, entries){
  const room={code:makeCode(),mode,teamSize:MODES[mode],players:new Map(),
    hostId:entries[0].player.id,phase:'countdown',scores:{blue:0,red:0},endsAt:0,
    matchmaking:true,countdownTimer:null};
  setRoomMap(room,chooseMap(entries.map(e=>e.player))); // alterna Vila/Deserto
  rooms.set(room.code,room);
  entries.forEach((e,i)=>{
    const player=e.player;
    player.queueMode=null; player.queueSince=0;
    player.team=(i%2===0)?'blue':'red'; // alterna na fila = times equilibrados
    player.room=room;
    const sp=spawnFor(player.team, Math.floor(i/2));
    player.x=sp.x; player.y=0; player.z=sp.z; player.yaw=sp.yaw;
    player.hp=MAX_HP; player.alive=true; player.respawnAt=0; player.lastDamageAt=0; resetLoadout(player);
    room.players.set(player.id,player);
  });
  for(const p of room.players.values()){
    if(p.ws.readyState===1) p.ws.send(JSON.stringify({t:'found',mode,code:room.code,
      teamSize:room.teamSize,you:p.id,host:false,matchmaking:true,...mapFields(room),
      countdown:Math.round(COUNTDOWN_MS/100)/10,players:publicPlayers(room)}));
  }
  room.countdownTimer=setTimeout(()=>{
    room.countdownTimer=null;
    if(room.phase!=='countdown')return;
    const {b,r}=teamCounts(room);
    if(b>=1&&r>=1&&Math.abs(b-r)<=1){ startMatch(room); return; }
    // alguém caiu na contagem e quebrou o equilíbrio: devolve todo mundo pra fila (frente)
    const back=[...room.players.values()];
    rooms.delete(room.code);
    for(const p of back){ p.room=null; }
    const now=Date.now();
    queues[mode]=back.map(p=>{p.queueMode=mode;p.queueSince=now;return{player:p,since:now};})
      .concat(queues[mode]);
    for(const p of back) if(p.ws.readyState===1)
      p.ws.send(JSON.stringify({t:'err',msg:'Um jogador saiu. Procurando de novo…'}));
    notifyQueue(mode); tryMatch(mode);
  },COUNTDOWN_MS);
}
function tryMatch(mode){
  const q=queues[mode], needed=MODES[mode]*2;
  // limpa desconectados antes de formar
  for(let i=q.length-1;i>=0;i--) if(q[i].player.ws.readyState!==1){
    q[i].player.queueMode=null; q.splice(i,1);
  }
  if(q.length>=needed){
    const entries=q.splice(0,needed);
    notifyQueue(mode);
    formMatch(mode,entries);
    return true;
  }
  // mínimo jogável: pelo menos 1x1, número par (equilibrado) e espera curta cumprida
  if(q.length>=2 && q.length%2===0 && Date.now()-q[0].since>=QUEUE_WAIT_MS){
    const entries=q.splice(0,q.length);
    notifyQueue(mode);
    formMatch(mode,entries);
    return true;
  }
  return false;
}
function enqueue(player,mode){
  removeFromQueue(player,false);
  player.queueMode=mode; player.queueSince=Date.now();
  queues[mode].push({player,since:player.queueSince});
  notifyQueue(mode);
  tryMatch(mode);
}

function rayEnd(o,d,maxDist,room){ // fim do tracante no mapa atual: para na parede/chao/borda
  const max=maxDist||80;
  for(let t=1;t<max;t+=.75){
    const x=o.x+d.x*t,y=o.y+d.y*t,z=o.z+d.z*t;
    if(y<0||Math.abs(x)>MAP||Math.abs(z)>MAP)return t;
    for(const c of roomColliders(room)) if(x>c.minX&&x<c.maxX&&z>c.minZ&&z<c.maxZ&&y<c.h&&y>(c.y0||0))return t;
  }
  return max;
}
function lineBlocked(a,b,room){
  const steps=28;
  for(let i=1;i<steps;i++){
    const t=i/steps,x=a.x+(b.x-a.x)*t,y=a.y+(b.y-a.y)*t,z=a.z+(b.z-a.z)*t;
    for(const c of roomColliders(room)) if(x>c.minX&&x<c.maxX&&z>c.minZ&&z<c.maxZ&&y<c.h&&y>(c.y0||0)) return true;
  }
  return false;
}
// distância do raio (origem+direção normalizada) até esfera; retorna t ou null
function raySphere(o,d,c,r){
  const ox=o.x-c.x,oy=o.y-c.y,oz=o.z-c.z;
  const b=ox*d.x+oy*d.y+oz*d.z, cc=ox*ox+oy*oy+oz*oz-r*r, disc=b*b-cc;
  if(disc<0)return null;
  const t=-b-Math.sqrt(disc);
  return t>0.5?t:null;
}
function resetLoadout(p){ p.weapon='rifle'; p.ammo={rifle:WEAPONS.rifle.mag,sniper:WEAPONS.sniper.mag};
  p.reloadingUntil=0; p.grenades=GRENADE.count; p.stamina=SPRINT.maxStamina; p.sprinting=false; p.exhausted=false; p.posture='stand'; }
function applyDamage(room, victim, dmg, attacker, now){
  if(!victim.alive||dmg<=0) return false;
  victim.hp-=dmg; victim.lastDamageAt=now;
  if(victim.hp<=0){
    victim.hp=0; victim.alive=false; victim.respawnAt=now+3000;
    if(attacker&&attacker.team!==victim.team){ room.scores[attacker.team]++; attacker.matchKills=(attacker.matchKills|0)+1; }
    victim.matchDeaths=(victim.matchDeaths|0)+1;
    return true;
  }
  return false;
}
function grenadeDamage(dist){ // dano em area: cai com a distancia
  if(dist>=GRENADE.radius) return 0;
  return Math.round(GRENADE.minDmg+(GRENADE.maxDmg-GRENADE.minDmg)*(1-dist/GRENADE.radius));
}
function handleGrenade(room, thrower, m){
  const now=Date.now();
  if(room.phase!=='playing'||!thrower.alive||thrower.grenades<=0||now-thrower.lastGrenadeAt<GRENADE.cooldownMs)return;
  const o={x:+m.ox||0,y:+m.oy||0,z:+m.oz||0};
  let d={x:+m.dx||0,y:+m.dy||0,z:+m.dz||0};
  const len=Math.hypot(d.x,d.y,d.z); if(!len)return;
  d={x:d.x/len,y:d.y/len,z:d.z/len};
  if(Math.hypot(o.x-thrower.x,o.z-thrower.z)>3||Math.abs(o.y-(thrower.y+postureInfo(thrower.posture).eye))>.45)return; // olho da postura
  thrower.grenades--; thrower.lastGrenadeAt=now;
  const g={id:nextGrenadeId++,owner:thrower.id,team:thrower.team,
    x:o.x+d.x*.6,y:o.y+d.y*.6,z:o.z+d.z*.6,
    vx:d.x*GRENADE.speed,vy:d.y*GRENADE.speed+3.2,vz:d.z*GRENADE.speed,
    explodeAt:now+GRENADE.fuseMs};
  room.grenades=room.grenades||[]; room.grenades.push(g);
  broadcast(room,{t:'grenade',id:g.id,from:thrower.id,x:+g.x.toFixed(2),y:+g.y.toFixed(2),z:+g.z.toFixed(2),
    vx:+g.vx.toFixed(2),vy:+g.vy.toFixed(2),vz:+g.vz.toFixed(2),fuseMs:GRENADE.fuseMs,left:thrower.grenades});
}
function explodeGrenade(room,g,now){
  const hits=[];
  for(const p of room.players.values()){
    if(!p.alive)continue;
    const dist=Math.hypot(p.x-g.x,(p.y+postureInfo(p.posture).bodyY)-g.y,p.z-g.z);
    let dmg=grenadeDamage(dist);
    if(!dmg)continue;
    if(p.team===g.team&&p.id!==g.owner)continue;      // nao machuca o proprio time
    if(p.id===g.owner)dmg=Math.round(dmg*.3);          // machuca pouco quem jogou
    if(lineBlocked({x:g.x,y:g.y,z:g.z},{x:p.x,y:p.y+postureInfo(p.posture).bodyY,z:p.z},room))continue; // parede protege
    const killed=applyDamage(room,p,dmg,room.players.get(g.owner),now);
    hits.push({id:p.id,dmg,killed});
  }
  broadcast(room,{t:'explosion',id:g.id,from:g.owner,x:+g.x.toFixed(2),y:+g.y.toFixed(2),z:+g.z.toFixed(2),hits,scores:room.scores});
  if(room.scores.blue>=GOAL||room.scores.red>=GOAL)endMatch(room);
}
let nextGrenadeId=1;
function handleShoot(room,shooter,m){
  const now=Date.now();
  const W=WEAPONS[shooter.weapon]||WEAPONS.rifle;
  if(room.phase!=='playing'||!shooter.alive||now-shooter.lastShot<W.fireMs)return;
  if(shooter.weapon!=='knife'){
    if(now<shooter.reloadingUntil)return;
    if(shooter.ammo[shooter.weapon]<=0)return;
    shooter.ammo[shooter.weapon]--;
  }
  shooter.lastShot=now;
  const o={x:+m.ox||0,y:+m.oy||0,z:+m.oz||0};
  let d={x:+m.dx||0,y:+m.dy||0,z:+m.dz||0};
  const len=Math.hypot(d.x,d.y,d.z); if(!len)return;
  d={x:d.x/len,y:d.y/len,z:d.z/len};
  // origem precisa estar perto do jogador (anti-trapaça básica)
  if(Math.hypot(o.x-shooter.x,o.z-shooter.z)>3||Math.abs(o.y-(shooter.y+postureInfo(shooter.posture).eye))>.45)return; // olho da postura
  let best=null;
  for(const p of room.players.values()){
    if(p.id===shooter.id||p.team===shooter.team||!p.alive)continue;
    const P=postureInfo(p.posture); // agachado/deitado: alvo menor e mais baixo
    const tHead=raySphere(o,d,{x:p.x,y:p.y+P.headY,z:p.z},P.headR);
    const tBody=raySphere(o,d,{x:p.x,y:p.y+P.bodyY,z:p.z},P.bodyR);
    let t=null,head=false;
    if(tHead!==null&&(tBody===null||tHead<tBody)){t=tHead;head=true;}
    else if(tBody!==null){t=tBody;}
    if(t!==null&&t<W.range&&(!best||t<best.t))best={p,t,head};
  }
  let hitId=null,killedId=null,headshot=false;
  const endDist=shooter.weapon==='knife'?W.range:rayEnd(o,d,80,room); let ex=o.x+d.x*endDist,ey=o.y+d.y*endDist,ez=o.z+d.z*endDist;
  if(best){
    const hitPoint={x:o.x+d.x*best.t,y:o.y+d.y*best.t,z:o.z+d.z*best.t};
    if(!lineBlocked(o,hitPoint,room)){
      hitId=best.p.id; headshot=best.head;
      ex=hitPoint.x;ey=hitPoint.y;ez=hitPoint.z;
      if(applyDamage(room,best.p,best.head?W.dmgHead:W.dmgBody,shooter,now))killedId=best.p.id;
    }
  }
  broadcast(room,{t:'shot',from:shooter.id,weapon:shooter.weapon,hitId,killedId,headshot,scores:room.scores,
    ex:+ex.toFixed(1),ey:+ey.toFixed(1),ez:+ez.toFixed(1)});
  if(room.scores.blue>=GOAL||room.scores.red>=GOAL)endMatch(room);
}

const wss=new WebSocketServer({server});
wss.on('connection',(ws,req)=>{
  const ip=String((req.headers['x-forwarded-for']||'').split(',')[0].trim()||req.socket.remoteAddress||'?');
  const player={id:nextId++,ws,look:sanitizeLook(null),name:'Jogador',team:'blue',x:0,y:0,z:0,yaw:0,pitch:0,hp:MAX_HP,alive:true,lastShot:0,respawnAt:0,lastDamageAt:0,weapon:'rifle',ammo:{rifle:30,sniper:5},reloadingUntil:0,grenades:GRENADE.count,lastGrenadeAt:0,stamina:SPRINT.maxStamina,sprinting:false,exhausted:false,lastSprintAt:0,lastStateAt:0,room:null,queueMode:null,queueSince:0,account:null,appVersion:'',posture:'stand',matchKills:0,matchDeaths:0};
  const send=o=>{if(ws.readyState===1)ws.send(JSON.stringify(o));};
  send({t:'version',latestApp:LATEST_APP_VERSION,minApp:MIN_APP_VERSION,updateUrl:UPDATE_URL,notes:UPDATE_NOTES}); // aviso garantido, WebSocket nao tem CORS
  function bindAccount(acc){
    player.account=acc; player.name=acc.username; player.look=sanitizeLook(acc.look);
  }
  async function handleAuth(m){
    const username=String(m.username||'').trim();
    const password=String(m.password||'');
    const key=ip+'|'+username.toLowerCase();
    if(loginBlocked(key)) return send({t:'authErr',msg:'Muitas tentativas erradas. Espera uns minutos e tenta de novo.'});
    if(!USER_RE.test(username)) return send({t:'authErr',msg:'Nome de usuário: 3 a 14 letras, números, ponto, traço ou _.'});
    if(password.length<6||password.length>64) return send({t:'authErr',msg:'Senha: pelo menos 6 caracteres.'});
    const lower=username.toLowerCase();
    if(m.t==='register'){
      if(db.accounts[lower]) return send({t:'authErr',msg:'Esse nome de usuário já existe. Escolhe outro ou toca em ENTRAR.'});
      const salt=crypto.randomBytes(16).toString('hex');
      const hash=(await hashPassword(password,salt)).toString('hex');
      if(db.accounts[lower]) return send({t:'authErr',msg:'Esse nome de usuário já existe. Escolhe outro ou toca em ENTRAR.'});
      db.accounts[lower]={username,salt,hash,createdAt:Date.now(),look:sanitizeLook(m.look),
        stats:{matches:0,wins:0,kills:0,deaths:0,xp:0}};
      const token=newSession(username); // newSession salva o banco
      bindAccount(db.accounts[lower]);
      send({t:'authOk',token,profile:profileOf(player.account),created:true,sessionExpires:sessionExpires(token)});
    }else{ // login
      const acc=db.accounts[lower];
      if(!acc){ noteLoginFail(key); return send({t:'authErr',msg:'Essa conta não existe. Confere o nome, toca em CRIAR CONTA ou entra como convidado.'}); }
      if(!acc.hash) return send({t:'authErr',msg:'Essa conta é do Google. Toca em Entrar com Google pra entrar.'});
      const hash=await hashPassword(password,acc.salt);
      const ok=crypto.timingSafeEqual(hash,Buffer.from(acc.hash,'hex'));
      if(!ok){ noteLoginFail(key); return send({t:'authErr',msg:'Usuário ou senha errados. Confere e tenta de novo.'}); }
      loginFails.delete(key);
      const token=newSession(acc.username);
      bindAccount(acc);
      send({t:'authOk',token,profile:profileOf(acc),sessionExpires:sessionExpires(token)});
    }
  }
  ws.on('message',raw=>{
    let m; try{m=JSON.parse(raw);}catch(e){return;}
    if(m.t==='register'||m.t==='login'){
      handleAuth(m).catch(()=>send({t:'authErr',msg:'Deu erro no servidor. Tenta de novo.'}));
    }
    else if(m.t==='auth'){ // retoma sessão pelo token salvo no aparelho e renova o vencimento
      const acc=accountFromToken(m.token);
      if(!acc) return send({t:'authErr',msg:'Sua sessão expirou. Entra de novo com Google, com sua conta ou como convidado — depois disso o jogo lembra de você e entra direto.',expired:true});
      bindAccount(acc);
      send({t:'authOk',token:m.token,profile:profileOf(acc),resumed:true,sessionExpires:renewSession(m.token)});
    }
    else if(m.t==='logout'){
      if(m.token&&typeof m.token==='string'){
        const th=crypto.createHash('sha256').update(m.token).digest('hex');
        if(db.sessions[th]){delete db.sessions[th];saveDb();}
      }
      player.account=null;
      send({t:'loggedOut'});
    }
    else if(m.t==='saveProgress'){ // personagem/nome salvos na conta
      if(!player.account) return send({t:'authErr',msg:'Entra na sua conta pra salvar o progresso.'});
      player.look=sanitizeLook(m.look); player.account.look=player.look;
      saveDb();
      send({t:'profile',profile:profileOf(player.account)});
    }
    else if(m.t==='queue'){
      player.appVersion=String(m.appVersion||'').slice(0,12);
      const mode=MODES[m.mode]?m.mode:'squad';
      if(player.account){ player.name=player.account.username; player.look=sanitizeLook(m.look||player.account.look);
        player.account.look=player.look; saveDb(); } // logado: nome da conta, personagem salvo
      else { player.name=String(m.name||'Jogador').slice(0,14)||'Jogador'; player.look=sanitizeLook(m.look); }
      if(player.room)leave(); // saiu da partida anterior pra procurar outra
      enqueue(player,mode);
    }
    else if(m.t==='cancelQueue'){
      const qm=player.queueMode;
      removeFromQueue(player);
      send({t:'queueCancelled'});
      if(qm)tryMatch(qm); // sair pode deixar número par pra quem ficou
    }
    else if(m.t==='create'||m.t==='join'){
      player.appVersion=String(m.appVersion||'').slice(0,12);
      if(player.room)return;
      removeFromQueue(player);
      if(player.account){ player.name=player.account.username; player.look=sanitizeLook(m.look||player.account.look);
        player.account.look=player.look; saveDb(); } // logado: nome da conta, personagem salvo
      else { player.name=String(m.name||'Jogador').slice(0,14)||'Jogador'; player.look=sanitizeLook(m.look); }
      let room;
      if(m.t==='create'){
        const mode=MODES[m.mode]?m.mode:'squad';
        room={code:makeCode(),mode,teamSize:MODES[mode],players:new Map(),hostId:player.id,phase:'lobby',scores:{blue:0,red:0},endsAt:0};
        setRoomMap(room,chooseMap([player]));
        rooms.set(room.code,room);
      }else{
        room=rooms.get(String(m.code||'').toUpperCase());
        if(!room)return send({t:'err',msg:'Sala não encontrada. Confere o código.'});
        if(room.players.size>=room.teamSize*2)return send({t:'err',msg:'Sala cheia pro modo '+room.mode+' (máximo '+(room.teamSize*2)+' jogadores).'});
        if(room.phase==='playing')return send({t:'err',msg:'A partida já começou. Espera acabar pra entrar.'});
        if(!supportsMaps(player))setRoomMap(room,mapInfo('vila')); // cliente antigo nao conhece o deserto
      }
      const team=pickTeam(room);
      if(!team)return send({t:'err',msg:'Times cheios no modo '+room.mode+'.'});
      player.team=team; player.room=room;
      const s=spawnFor(team,teamCounts(room)[team==='blue'?'b':'r']);
      player.x=s.x;player.z=s.z;player.yaw=s.yaw;
      room.players.set(player.id,player);
      send({t:'room',code:room.code,mode:room.mode,teamSize:room.teamSize,you:player.id,host:room.hostId===player.id,...mapFields(room),players:publicPlayers(room)});
      sendLobby(room);
    }
    else if(m.t==='start'){
      const room=player.room; if(!room||room.hostId!==player.id)return;
      const {b,r}=teamCounts(room);
      if(b<1||r<1)return send({t:'err',msg:'Precisa de pelo menos 1 jogador em cada time.'});
      startMatch(room);
    }
    else if(m.t==='weapon'){
      if(WEAPONS[m.weapon]){ player.weapon=m.weapon; player.reloadingUntil=0; }
    }
    else if(m.t==='reload'){
      const W=WEAPONS[player.weapon];
      if(W&&W.mag&&player.ammo[player.weapon]<W.mag)player.reloadingUntil=Date.now()+W.reloadMs;
    }
    else if(m.t==='grenade'){
      if(player.room)handleGrenade(player.room,player,m);
    }
    else if(m.t==='state'){
      const room=player.room; if(!room||room.phase!=='playing'||!player.alive)return;
      const now=Date.now();
      const nx=clamp(+m.x||0,-MAP,MAP),nz=clamp(+m.z||0,-MAP,MAP),ny=clamp(+m.y||0,0,10); // laje do 2o andar + pulo
      // folego e velocidade validados no servidor
      const dtMs=player.lastStateAt?Math.min(500,now-player.lastStateAt):66;
      player.lastStateAt=now;
      player.posture=m.sprint?'stand':sanitizePosture(m.posture); // correr levanta
      const wantSprint=!!m.sprint&&player.posture==='stand'&&!player.exhausted&&player.stamina>0;
      const dist=Math.hypot(nx-player.x,nz-player.z);
      const maxSpeed=wantSprint?SPRINT.speed:(player.posture==='stand'?SPRINT.walkSpeed:postureInfo(player.posture).speed+.4);
      const maxDist=maxSpeed*dtMs/1000+.45; // folga pra rede
      if(dist<=maxDist){player.x=nx;player.z=nz;}
      else if(dist>0){ player.x+=(nx-player.x)/dist*maxDist; player.z+=(nz-player.z)/dist*maxDist; }
      const moved=Math.min(dist,maxDist);
      player.sprinting=wantSprint&&moved>.05;
      if(player.sprinting){
        player.stamina=Math.max(0,player.stamina-SPRINT.drainPerSec*dtMs/1000);
        player.lastSprintAt=now;
        if(player.stamina<=0){player.exhausted=true;player.sprinting=false;}
      }else if(now-(player.lastSprintAt||0)>=SPRINT.regenDelayMs){
        player.stamina=Math.min(SPRINT.maxStamina,player.stamina+SPRINT.regenPerSec*dtMs/1000);
        if(player.exhausted&&player.stamina>=SPRINT.exhaustedUntil)player.exhausted=false;
      }
      player.y=ny; player.yaw=+m.yaw||0; player.pitch=+m.pitch||0;
    }
    else if(m.t==='shoot'){
      if(player.room)handleShoot(player.room,player,m);
    }
    else if(m.t==='leave'){ leave(); }
  });
  function leave(){
    removeFromQueue(player);
    const room=player.room; if(!room)return;
    if(room.phase==='playing')creditMatch(room,player,false); // saiu no meio: salva o que fez, sem vitória
    room.players.delete(player.id); player.room=null;
    if(room.players.size===0){rooms.delete(room.code);return;}
    if(room.hostId===player.id)room.hostId=[...room.players.keys()][0];
    if(room.phase==='playing'){
      const {b,r}=teamCounts(room);
      if(b===0||r===0)endMatch(room);
    }
    // na contagem do matchmaking, o timer decide (começa equilibrado ou volta pra fila)
    sendLobby(room);
  }
  ws.on('close',leave);
  ws.on('error',()=>{});
});

// loop do servidor: snapshots, respawn, regeneracao de vida, fim por tempo
let lastTickAt=Date.now();
setInterval(()=>{
  const now=Date.now(), dtMs=Math.min(250,now-lastTickAt); lastTickAt=now;
  for(const mode of Object.keys(queues)) if(queues[mode].length) tryMatch(mode);
  for(const room of rooms.values()){
    if(room.phase!=='playing')continue;
    for(const p of room.players.values()){
      if(!p.alive&&p.respawnAt&&now>=p.respawnAt){
        const s=pickRespawn(room,p); // renasce em lugar aleatorio e seguro
        p.x=s.x;p.y=0;p.z=s.z;p.yaw=Math.atan2(s.x,s.z);p.hp=MAX_HP;p.alive=true;p.respawnAt=0;p.lastDamageAt=0;resetLoadout(p);
      }
      if(p.alive&&p.hp<MAX_HP) p.hp=regenHp(p.hp,p.lastDamageAt||0,now,dtMs); // vida volta sozinha sem tomar dano
      if(p.reloadingUntil&&now>=p.reloadingUntil){ const W=WEAPONS[p.weapon]; if(W&&W.mag)p.ammo[p.weapon]=W.mag; p.reloadingUntil=0; }
    }
    if(room.grenades&&room.grenades.length){
      for(const g of [...room.grenades]){
        g.vy-=18*dtMs/1000; g.x+=g.vx*dtMs/1000; g.y+=g.vy*dtMs/1000; g.z+=g.vz*dtMs/1000;
        if(g.y<.15){g.y=.15;g.vy*=-.35;g.vx*=.7;g.vz*=.7;} // quica no chao
        if(now>=g.explodeAt){ room.grenades.splice(room.grenades.indexOf(g),1); explodeGrenade(room,g,now); }
      }
    }
    const timeLeft=Math.max(0,(room.endsAt-now)/1000);
    broadcast(room,{t:'snap',scores:room.scores,timeLeft:+timeLeft.toFixed(1),...mapFields(room),
      players:[...room.players.values()].map(p=>({id:p.id,name:p.name,team:p.team,look:p.look,x:+p.x.toFixed(2),y:+p.y.toFixed(2),z:+p.z.toFixed(2),yaw:+p.yaw.toFixed(3),hp:+p.hp.toFixed(1),alive:p.alive,regen:p.alive&&p.hp<MAX_HP&&now-(p.lastDamageAt||0)>=REGEN_DELAY_MS,weapon:p.weapon,grenades:p.grenades,stamina:Math.round(p.stamina),exhausted:p.exhausted,posture:sanitizePosture(p.posture)}))}); // nome/time/aparencia no snap: entrada tardia nunca fica invisivel
    if(timeLeft<=0)endMatch(room);
  }
},66);

server.listen(PORT,()=>console.log('ORVEX servidor na porta '+PORT+' (matchmaking solo/duo/squad, meta '+GOAL+')'));
