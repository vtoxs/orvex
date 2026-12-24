// ORVEX — servidor multiplayer online (time contra time)
// Matchmaking automático por modo (Solo/Duo/Squad) com botão JOGAR; sala privada
// por código continua como opção secundária pra jogar com amigos. Sem robôs.
// Servidor autoritativo: vida, dano, placar, respawn e fim de partida validados aqui.
// Contas de jogador (v1.3): criar conta/entrar salva personagem e estatísticas.
// Senha guardada só como hash scrypt com salt; sessão por token aleatório (hash guardado).
// Aviso de atualização (v1.4): servidor informa versão mais nova + link do APK em /version.
// Tela de entrada (v1.6): cliente abre em criar conta/entrar/convidado; protocolo de contas igual.
// Personagens arredondados animados (v1.7): so cliente; protocolo igual, MIN_APP_VERSION segue 1.4.
// Correcoes visuais (v1.8): arma em primeira pessoa compacta, tracante some
// e para na parede/chao, respawn visivel; protocolo igual, MIN segue 1.4.
// Mapa neutro (v1.9): sem areas azul/vermelha no nascimento; so cliente, protocolo igual.
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const GOAL = parseInt(process.env.ORVEX_GOAL || '20', 10);       // eliminações pra vencer
const MATCH_TIME = parseInt(process.env.ORVEX_TIME || '180', 10); // segundos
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
const LATEST_APP_VERSION = process.env.ORVEX_LATEST_APP_VERSION || '1.9';
const UPDATE_URL = process.env.ORVEX_UPDATE_URL || 'https://muse.ai/files/1519010587958974/3097329880606410/eor8z0dyxmkf8waz29k8nnci/ORVEX-v1.9.apk'; // <-- link do APK mais novo (preencher a cada entrega)
const UPDATE_NOTES = process.env.ORVEX_UPDATE_NOTES || 'Novidades: mapa mais bonito e sem as áreas azul e vermelha no nascimento.';
const MIN_APP_VERSION = process.env.ORVEX_MIN_APP_VERSION || '1.4'; // abaixo disso o aviso é mais forte (versão antiga demais); só subir quando a antiga quebrar
const MAP = 56;
// Aparencia do personagem: listas fechadas (mesmos tamanhos do cliente), sem texto livre
const LOOK_LIMITS = { hair: 6, hairColor: 6, outfit: 6, skin: 4 };
function sanitizeLook(l){
  l = (l && typeof l === 'object') ? l : {};
  const idx = (v, n) => { v = parseInt(v, 10); return Number.isFinite(v) ? clamp(v, 0, n - 1) : 0; };
  return { g: l.g === 'f' ? 'f' : 'm',
    hair: idx(l.hair, LOOK_LIMITS.hair), hairColor: idx(l.hairColor, LOOK_LIMITS.hairColor),
    outfit: idx(l.outfit, LOOK_LIMITS.outfit), skin: idx(l.skin, LOOK_LIMITS.skin) };
}
const FIRE_MS = 110;          // intervalo mínimo entre tiros
const DMG_BODY = 34, DMG_HEAD = 60;

// ---------- Contas de jogador ----------
// Persistência em arquivo JSON com escrita atômica (tmp + rename). No Railway trial
// o disco é efêmero: um redeploy pode apagar o arquivo. ORVEX_ACCOUNTS_FILE permite
// apontar pra um volume persistente depois, sem mudar o código (troca por banco idem).
const ACCOUNTS_FILE = process.env.ORVEX_ACCOUNTS_FILE || path.join(__dirname, 'data', 'accounts.json');
const SESSION_MS = 30 * 24 * 60 * 60 * 1000; // token vale 30 dias
let db = { accounts: {}, sessions: {} };
try {
  const raw = fs.readFileSync(ACCOUNTS_FILE, 'utf8');
  const parsed = JSON.parse(raw);
  if (parsed && typeof parsed === 'object') {
    db.accounts = parsed.accounts && typeof parsed.accounts === 'object' ? parsed.accounts : {};
    db.sessions = parsed.sessions && typeof parsed.sessions === 'object' ? parsed.sessions : {};
  }
} catch (e) { if (e.code !== 'ENOENT') console.log('ORVEX contas: arquivo ilegível, começando vazio'); }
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
function newSession(username) {
  const token = crypto.randomBytes(32).toString('base64url');
  const th = crypto.createHash('sha256').update(token).digest('hex');
  db.sessions[th] = { username: username.toLowerCase(), expires: Date.now() + SESSION_MS };
  saveDb();
  return token;
}
function accountFromToken(token) {
  if (!token || typeof token !== 'string' || token.length > 200) return null;
  const th = crypto.createHash('sha256').update(token).digest('hex');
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

// Caixas de cobertura (mesmas do cliente) pra validar tiro através de parede
const COLLIDERS = [
  [0,0,10,10,6],[-20,-20,12,9,7],[20,20,12,9,7],[20,-20,12,9,7],[-20,20,12,9,7],
  [-34,0,8,14,5],[34,0,8,14,5],[0,-34,14,8,5],[0,34,14,8,5],
  [-13,-34,6,6,3.4],[13,34,6,6,3.4],[13,-34,6,6,3.4],[-13,34,6,6,3.4],
  [-38,-38,7,7,4],[38,38,7,7,4],[38,-38,7,7,4],[-38,38,7,7,4],
  [-9,-13,4,4,2.2],[9,13,4,4,2.2],[9,-13,4,4,2.2],[-9,13,4,4,2.2],
  [-26,14,5,5,2.6],[26,-14,5,5,2.6],[26,14,5,5,2.6],[-26,-14,5,5,2.6]
].map(c => ({ minX: c[0]-c[2]/2, maxX: c[0]+c[2]/2, minZ: c[1]-c[3]/2, maxZ: c[1]+c[3]/2, h: c[4] }));

const server = http.createServer((req, res) => {
  if (req.url === '/' || req.url === '/index.html') {
    const file = path.join(__dirname, 'public', 'index.html');
    fs.readFile(file, (err, data) => {
      if (err) { res.writeHead(200, {'Content-Type':'text/plain; charset=utf-8'}); res.end('ORVEX servidor online.'); }
      else { res.writeHead(200, {'Content-Type':'text/html; charset=utf-8'}); res.end(data); }
    });
  } else if (req.url === '/version' || req.url.startsWith('/version?')) {
    // O aplicativo consulta aqui ao abrir pra saber se tem atualização nova.
    res.writeHead(200, {'Content-Type':'application/json', 'Cache-Control':'no-store'});
    res.end(JSON.stringify({ ok: true, game: 'ORVEX', latestApp: LATEST_APP_VERSION,
      minApp: MIN_APP_VERSION, updateUrl: UPDATE_URL, notes: UPDATE_NOTES }));
  } else if (req.url === '/health') {
    res.writeHead(200, {'Content-Type':'application/json'});
    res.end(JSON.stringify({ ok: true, game: 'ORVEX', version: '1.9', latestApp: LATEST_APP_VERSION,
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
function spawnFor(team, idx){
  const z = team==='blue' ? MAP-8 : -MAP+8;
  const x = [-9,-3,3,9][idx % 4];
  return { x, y:0, z, yaw: team==='blue' ? 0 : Math.PI };
}
function publicPlayers(room){
  return [...room.players.values()].map(p=>({id:p.id,name:p.name,team:p.team,host:p.id===room.hostId,
    x:p.x,y:p.y,z:p.z,yaw:p.yaw,hp:p.hp,alive:p.alive,look:p.look}));
}
function broadcast(room, obj){
  const s=JSON.stringify(obj);
  for(const p of room.players.values()) if(p.ws.readyState===1) p.ws.send(s);
}
function sendLobby(room){ broadcast(room,{t:'lobby',players:publicPlayers(room)}); }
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
  room.phase='playing'; room.scores={blue:0,red:0}; room.endsAt=Date.now()+MATCH_TIME*1000;
  room.credited=new Set();
  const idx={blue:0,red:0};
  for(const p of room.players.values()){
    const s=spawnFor(p.team, idx[p.team]++);
    p.x=s.x;p.y=0;p.z=s.z;p.yaw=s.yaw;p.hp=100;p.alive=true;p.respawnAt=0;
    p.matchKills=0; p.matchDeaths=0;
  }
  broadcast(room,{t:'begin',goal:GOAL,scores:room.scores,timeLeft:MATCH_TIME,players:publicPlayers(room)});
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
  rooms.set(room.code,room);
  entries.forEach((e,i)=>{
    const player=e.player;
    player.queueMode=null; player.queueSince=0;
    player.team=(i%2===0)?'blue':'red'; // alterna na fila = times equilibrados
    player.room=room;
    const sp=spawnFor(player.team, Math.floor(i/2));
    player.x=sp.x; player.y=0; player.z=sp.z; player.yaw=sp.yaw;
    player.hp=100; player.alive=true; player.respawnAt=0;
    room.players.set(player.id,player);
  });
  for(const p of room.players.values()){
    if(p.ws.readyState===1) p.ws.send(JSON.stringify({t:'found',mode,code:room.code,
      teamSize:room.teamSize,you:p.id,host:false,matchmaking:true,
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

function rayEnd(o,d,maxDist){ // fim do tracante: para na parede/chao/borda, nao atravessa o ceu
  const max=maxDist||80;
  for(let t=1;t<max;t+=.75){
    const x=o.x+d.x*t,y=o.y+d.y*t,z=o.z+d.z*t;
    if(y<0||Math.abs(x)>MAP||Math.abs(z)>MAP)return t;
    for(const c of COLLIDERS) if(x>c.minX&&x<c.maxX&&z>c.minZ&&z<c.maxZ&&y<c.h)return t;
  }
  return max;
}
function lineBlocked(a,b){
  const steps=28;
  for(let i=1;i<steps;i++){
    const t=i/steps,x=a.x+(b.x-a.x)*t,y=a.y+(b.y-a.y)*t,z=a.z+(b.z-a.z)*t;
    for(const c of COLLIDERS) if(x>c.minX&&x<c.maxX&&z>c.minZ&&z<c.maxZ&&y<c.h) return true;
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
function handleShoot(room, shooter, m){
  const now=Date.now();
  if(room.phase!=='playing'||!shooter.alive||now-shooter.lastShot<FIRE_MS)return;
  shooter.lastShot=now;
  const o={x:+m.ox||0,y:+m.oy||0,z:+m.oz||0};
  let d={x:+m.dx||0,y:+m.dy||0,z:+m.dz||0};
  const len=Math.hypot(d.x,d.y,d.z); if(!len)return;
  d={x:d.x/len,y:d.y/len,z:d.z/len};
  // origem precisa estar perto do jogador (anti-trapaça básica)
  if(Math.hypot(o.x-shooter.x,o.z-shooter.z)>3||Math.abs(o.y-(shooter.y+1.62))>2.5)return;
  let best=null;
  for(const p of room.players.values()){
    if(p.id===shooter.id||p.team===shooter.team||!p.alive)continue;
    const tHead=raySphere(o,d,{x:p.x,y:p.y+1.82,z:p.z},0.42);
    const tBody=raySphere(o,d,{x:p.x,y:p.y+1.0,z:p.z},0.72);
    let t=null,head=false;
    if(tHead!==null&&(tBody===null||tHead<tBody)){t=tHead;head=true;}
    else if(tBody!==null){t=tBody;}
    if(t!==null&&t<130&&(!best||t<best.t))best={p,t,head};
  }
  let hitId=null,killedId=null,headshot=false;
  const endDist=rayEnd(o,d,80); let ex=o.x+d.x*endDist,ey=o.y+d.y*endDist,ez=o.z+d.z*endDist;
  if(best){
    const hitPoint={x:o.x+d.x*best.t,y:o.y+d.y*best.t,z:o.z+d.z*best.t};
    if(!lineBlocked(o,hitPoint)){
      hitId=best.p.id; headshot=best.head;
      ex=hitPoint.x;ey=hitPoint.y;ez=hitPoint.z;
      best.p.hp-=best.head?DMG_HEAD:DMG_BODY;
      if(best.p.hp<=0){
        best.p.hp=0; best.p.alive=false; best.p.respawnAt=now+3000;
        killedId=best.p.id; room.scores[shooter.team]++;
        shooter.matchKills=(shooter.matchKills|0)+1;
        best.p.matchDeaths=(best.p.matchDeaths|0)+1;
      }
    }
  }
  broadcast(room,{t:'shot',from:shooter.id,hitId,killedId,headshot,scores:room.scores,
    ex:+ex.toFixed(1),ey:+ey.toFixed(1),ez:+ez.toFixed(1)});
  if(room.scores.blue>=GOAL||room.scores.red>=GOAL)endMatch(room);
}

const wss=new WebSocketServer({server});
wss.on('connection',(ws,req)=>{
  const ip=String((req.headers['x-forwarded-for']||'').split(',')[0].trim()||req.socket.remoteAddress||'?');
  const player={id:nextId++,ws,look:sanitizeLook(null),name:'Jogador',team:'blue',x:0,y:0,z:0,yaw:0,pitch:0,hp:100,alive:true,lastShot:0,respawnAt:0,room:null,queueMode:null,queueSince:0,account:null,matchKills:0,matchDeaths:0};
  const send=o=>{if(ws.readyState===1)ws.send(JSON.stringify(o));};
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
      send({t:'authOk',token,profile:profileOf(player.account),created:true});
    }else{ // login
      const acc=db.accounts[lower];
      if(!acc){ noteLoginFail(key); return send({t:'authErr',msg:'Usuário ou senha errados. Confere e tenta de novo.'}); }
      const hash=await hashPassword(password,acc.salt);
      const ok=crypto.timingSafeEqual(hash,Buffer.from(acc.hash,'hex'));
      if(!ok){ noteLoginFail(key); return send({t:'authErr',msg:'Usuário ou senha errados. Confere e tenta de novo.'}); }
      loginFails.delete(key);
      const token=newSession(acc.username);
      bindAccount(acc);
      send({t:'authOk',token,profile:profileOf(acc)});
    }
  }
  ws.on('message',raw=>{
    let m; try{m=JSON.parse(raw);}catch(e){return;}
    if(m.t==='register'||m.t==='login'){
      handleAuth(m).catch(()=>send({t:'authErr',msg:'Deu erro no servidor. Tenta de novo.'}));
    }
    else if(m.t==='auth'){ // retoma sessão pelo token salvo no aparelho
      const acc=accountFromToken(m.token);
      if(!acc) return send({t:'authErr',msg:'Sessão expirada. Entra de novo com usuário e senha.',expired:true});
      bindAccount(acc);
      send({t:'authOk',token:m.token,profile:profileOf(acc),resumed:true});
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
      if(player.room)return;
      removeFromQueue(player);
      if(player.account){ player.name=player.account.username; player.look=sanitizeLook(m.look||player.account.look);
        player.account.look=player.look; saveDb(); } // logado: nome da conta, personagem salvo
      else { player.name=String(m.name||'Jogador').slice(0,14)||'Jogador'; player.look=sanitizeLook(m.look); }
      let room;
      if(m.t==='create'){
        const mode=MODES[m.mode]?m.mode:'squad';
        room={code:makeCode(),mode,teamSize:MODES[mode],players:new Map(),hostId:player.id,phase:'lobby',scores:{blue:0,red:0},endsAt:0};
        rooms.set(room.code,room);
      }else{
        room=rooms.get(String(m.code||'').toUpperCase());
        if(!room)return send({t:'err',msg:'Sala não encontrada. Confere o código.'});
        if(room.players.size>=room.teamSize*2)return send({t:'err',msg:'Sala cheia pro modo '+room.mode+' (máximo '+(room.teamSize*2)+' jogadores).'});
        if(room.phase==='playing')return send({t:'err',msg:'A partida já começou. Espera acabar pra entrar.'});
      }
      const team=pickTeam(room);
      if(!team)return send({t:'err',msg:'Times cheios no modo '+room.mode+'.'});
      player.team=team; player.room=room;
      const s=spawnFor(team,teamCounts(room)[team==='blue'?'b':'r']);
      player.x=s.x;player.z=s.z;player.yaw=s.yaw;
      room.players.set(player.id,player);
      send({t:'room',code:room.code,mode:room.mode,teamSize:room.teamSize,you:player.id,host:room.hostId===player.id,players:publicPlayers(room)});
      sendLobby(room);
    }
    else if(m.t==='start'){
      const room=player.room; if(!room||room.hostId!==player.id)return;
      const {b,r}=teamCounts(room);
      if(b<1||r<1)return send({t:'err',msg:'Precisa de pelo menos 1 jogador em cada time.'});
      startMatch(room);
    }
    else if(m.t==='state'){
      const room=player.room; if(!room||room.phase!=='playing'||!player.alive)return;
      const nx=clamp(+m.x||0,-MAP,MAP),nz=clamp(+m.z||0,-MAP,MAP),ny=clamp(+m.y||0,0,6);
      // limita velocidade (anti-teleporte básico)
      const dist=Math.hypot(nx-player.x,nz-player.z);
      if(dist<4){player.x=nx;player.z=nz;}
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

// loop do servidor: snapshots, respawn, fim por tempo
setInterval(()=>{
  const now=Date.now();
  for(const mode of Object.keys(queues)) if(queues[mode].length) tryMatch(mode);
  for(const room of rooms.values()){
    if(room.phase!=='playing')continue;
    for(const p of room.players.values()){
      if(!p.alive&&p.respawnAt&&now>=p.respawnAt){
        const s=spawnFor(p.team,Math.floor(Math.random()*4));
        p.x=s.x;p.y=0;p.z=s.z;p.yaw=s.yaw;p.hp=100;p.alive=true;p.respawnAt=0;
      }
    }
    const timeLeft=Math.max(0,(room.endsAt-now)/1000);
    broadcast(room,{t:'snap',scores:room.scores,timeLeft:+timeLeft.toFixed(1),
      players:[...room.players.values()].map(p=>({id:p.id,name:p.name,team:p.team,look:p.look,x:+p.x.toFixed(2),y:+p.y.toFixed(2),z:+p.z.toFixed(2),yaw:+p.yaw.toFixed(3),hp:p.hp,alive:p.alive}))}); // nome/time/aparencia no snap: entrada tardia nunca fica invisivel
    if(timeLeft<=0)endMatch(room);
  }
},66);

server.listen(PORT,()=>console.log('ORVEX servidor na porta '+PORT+' (matchmaking solo/duo/squad, meta '+GOAL+')'));
