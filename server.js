// ORVEX — servidor multiplayer online (time contra time, 4 contra 4)
// Salas com código de 4 letras, máximo 4 jogadores por partida (2 por time), sem robôs.
// Servidor autoritativo: vida, dano, placar, respawn e fim de partida validados aqui.
'use strict';
const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');

const PORT = process.env.PORT || 3000;
const GOAL = parseInt(process.env.ORVEX_GOAL || '20', 10);       // eliminações pra vencer
const MATCH_TIME = parseInt(process.env.ORVEX_TIME || '180', 10); // segundos
const MODES = { solo: 1, duo: 2, squad: 4 }; // jogadores por time em cada modo
const MAP = 56;
const FIRE_MS = 110;          // intervalo mínimo entre tiros
const DMG_BODY = 34, DMG_HEAD = 60;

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
  } else if (req.url === '/health') {
    res.writeHead(200, {'Content-Type':'application/json'});
    res.end(JSON.stringify({ ok: true, game: 'ORVEX', rooms: rooms.size }));
  } else { res.writeHead(404); res.end(); }
});

const rooms = new Map(); // code -> room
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
    x:p.x,y:p.y,z:p.z,yaw:p.yaw,hp:p.hp,alive:p.alive}));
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
  room.phase='playing'; room.scores={blue:0,red:0}; room.endsAt=Date.now()+MATCH_TIME*1000;
  const idx={blue:0,red:0};
  for(const p of room.players.values()){
    const s=spawnFor(p.team, idx[p.team]++);
    p.x=s.x;p.y=0;p.z=s.z;p.yaw=s.yaw;p.hp=100;p.alive=true;p.respawnAt=0;
  }
  broadcast(room,{t:'begin',goal:GOAL,scores:room.scores,timeLeft:MATCH_TIME,players:publicPlayers(room)});
}
function endMatch(room){
  if(room.phase!=='playing')return;
  room.phase='ended';
  const {blue,red}=room.scores;
  const winner = blue===red ? 'draw' : (blue>red?'blue':'red');
  broadcast(room,{t:'end',winner,scores:room.scores});
  sendLobby(room);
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
  let ex=o.x+d.x*80,ey=o.y+d.y*80,ez=o.z+d.z*80;
  if(best){
    const hitPoint={x:o.x+d.x*best.t,y:o.y+d.y*best.t,z:o.z+d.z*best.t};
    if(!lineBlocked(o,hitPoint)){
      hitId=best.p.id; headshot=best.head;
      ex=hitPoint.x;ey=hitPoint.y;ez=hitPoint.z;
      best.p.hp-=best.head?DMG_HEAD:DMG_BODY;
      if(best.p.hp<=0){
        best.p.hp=0; best.p.alive=false; best.p.respawnAt=now+3000;
        killedId=best.p.id; room.scores[shooter.team]++;
      }
    }
  }
  broadcast(room,{t:'shot',from:shooter.id,hitId,killedId,headshot,scores:room.scores,
    ex:+ex.toFixed(1),ey:+ey.toFixed(1),ez:+ez.toFixed(1)});
  if(room.scores.blue>=GOAL||room.scores.red>=GOAL)endMatch(room);
}

const wss=new WebSocketServer({server});
wss.on('connection',ws=>{
  const player={id:nextId++,ws,name:'Jogador',team:'blue',x:0,y:0,z:0,yaw:0,pitch:0,hp:100,alive:true,lastShot:0,respawnAt:0,room:null};
  const send=o=>{if(ws.readyState===1)ws.send(JSON.stringify(o));};
  ws.on('message',raw=>{
    let m; try{m=JSON.parse(raw);}catch(e){return;}
    if(m.t==='create'||m.t==='join'){
      if(player.room)return;
      player.name=String(m.name||'Jogador').slice(0,14)||'Jogador';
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
    const room=player.room; if(!room)return;
    room.players.delete(player.id); player.room=null;
    if(room.players.size===0){rooms.delete(room.code);return;}
    if(room.hostId===player.id)room.hostId=[...room.players.keys()][0];
    if(room.phase==='playing'){
      const {b,r}=teamCounts(room);
      if(b===0||r===0)endMatch(room);
    }
    sendLobby(room);
  }
  ws.on('close',leave);
  ws.on('error',()=>{});
});

// loop do servidor: snapshots, respawn, fim por tempo
setInterval(()=>{
  const now=Date.now();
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
      players:[...room.players.values()].map(p=>({id:p.id,x:+p.x.toFixed(2),y:+p.y.toFixed(2),z:+p.z.toFixed(2),yaw:+p.yaw.toFixed(3),hp:p.hp,alive:p.alive}))});
    if(timeLeft<=0)endMatch(room);
  }
},66);

server.listen(PORT,()=>console.log('ORVEX servidor na porta '+PORT+' (solo/duo/squad, meta '+GOAL+')'));
