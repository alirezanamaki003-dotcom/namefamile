
const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const path = require("path");

const app = express();
const server = http.createServer(app);
const io = new Server(server);
app.use(express.static(path.join(__dirname, "public")));
app.get("/health", (_,res)=>res.json({ok:true}));

const LETTERS = ["ا","ب","پ","ت","ث","ج","چ","ح","خ","د","ذ","ر","ز","ژ","س","ش","ص","ض","ط","ظ","ع","غ","ف","ق","ک","گ","ل","م","ن","و","ه","ی"];
const CATEGORIES = ["اسم","فامیل","شهر","کشور","اشیا","حیوان","غذا","گل","کتاب","فیلم","ماشین","سریال"];
const rooms = new Map();

function norm(s="") {
  return String(s).toLowerCase()
    .replace(/[يى]/g,"ی").replace(/ك/g,"ک").replace(/ۀ/g,"ه").replace(/ة/g,"ه")
    .replace(/[\p{P}\p{S}\p{Z}\p{C}\s]/gu, "")
    .replace(/[0-9۰-۹]/g, "");
}
function firstLetter(s) { return norm(s).charAt(0); }
// طبق قانون بازی، فرهنگ لغت یا دسته‌بندی معنایی نداریم؛ فقط حرف اول بررسی می‌شود.
function validWord(_cat, word, letter) {
  const n = norm(word);
  return n.length > 0 && firstLetter(word) === norm(letter);
}
function publicRoom(r) {
 return {code:r.code,hostId:r.hostId,players:[...r.players.values()].map(p=>({id:p.id,name:p.name,score:p.score,ready:p.ready})),
  phase:r.phase,settings:r.settings,letter:r.letter,stopCount:r.stopVotes.size,playerCount:r.players.size,
  deadline:r.deadline,round:r.round};
}
function emitRoom(r){io.to(r.code).emit("room:update",publicRoom(r));}
function code(){let s; do{s=String(Math.floor(100000+Math.random()*900000));}while(rooms.has(s));return s;}
function roomFor(socket){const c=socket.data.room;return c?rooms.get(c):null;}
function isHost(r,s){return r && r.hostId===s.id;}
function newBag(r){
 if(!r.bag.length) r.bag=[...LETTERS].sort(()=>Math.random()-.5);
 return r.bag;
}
function chooseLetter(r){const bag=newBag(r);r.letter=bag.pop();}

io.on("connection", socket=>{
 socket.on("room:create", ({name}, cb=()=>{})=>{
  const c=code(), pName=String(name||"بازیکن").trim().slice(0,20)||"بازیکن";
  const r={code:c,hostId:socket.id,players:new Map(),phase:"lobby",settings:{timed:false,seconds:90,categories:["اسم","فامیل","شهر","کشور","اشیا","حیوان","غذا"]},
   bag:[],letter:null,round:0,stopVotes:new Set(),answers:{},scores:{},deadline:null,timer:null,stopTimer:null,results:null};
  r.players.set(socket.id,{id:socket.id,name:pName,score:0,ready:true});
  rooms.set(c,r);socket.join(c);socket.data.room=c;cb({ok:true,room:publicRoom(r)});emitRoom(r);
 });
 socket.on("room:join",({code,name},cb=()=>{})=>{
  const r=rooms.get(String(code||"").trim());
  if(!r||r.phase!=="lobby"){cb({ok:false,error:"اتاق پیدا نشد یا بازی شروع شده است."});return;}
  if(r.players.size>=20){cb({ok:false,error:"ظرفیت اتاق تکمیل است."});return;}
  const pName=String(name||"بازیکن").trim().slice(0,20)||"بازیکن";
  r.players.set(socket.id,{id:socket.id,name:pName,score:0,ready:true});socket.join(r.code);socket.data.room=r.code;
  cb({ok:true,room:publicRoom(r)});emitRoom(r);
 });
 socket.on("room:settings",({timed,seconds,categories})=>{
  const r=roomFor(socket);if(!isHost(r,socket)||r.phase!=="lobby")return;
  const cats=[...new Set((categories||[]).filter(x=>CATEGORIES.includes(x)))];
  if(!cats.length)return;
  r.settings={timed:!!timed,seconds:Math.max(15,Math.min(600,Number(seconds)||90)),categories:cats};emitRoom(r);
 });
 socket.on("game:start",()=>{
  const r=roomFor(socket);if(!isHost(r,socket)||r.phase!=="lobby"||r.players.size<1)return;
  r.phase="playing";r.round++;r.answers={};r.stopVotes.clear();r.results=null;chooseLetter(r);
  r.deadline=r.settings.timed?Date.now()+r.settings.seconds*1000:null;
  if(r.timer)clearTimeout(r.timer);
  if(r.settings.timed)r.timer=setTimeout(()=>finish(r),r.settings.seconds*1000);
  io.to(r.code).emit("game:started",{letter:r.letter,categories:r.settings.categories,deadline:r.deadline,round:r.round});emitRoom(r);
 });
 socket.on("answer:save",({answers})=>{
  const r=roomFor(socket);if(!r||r.phase!=="playing"||r.stopVotes.has(socket.id))return;
  const allowed={};for(const cat of r.settings.categories)allowed[cat]=String(answers?.[cat]||"").slice(0,60);
  r.answers[socket.id]=allowed;
 });
 socket.on("game:stop",()=>{
  const r=roomFor(socket);if(!r||r.phase!=="playing"||r.stopVotes.has(socket.id))return;
  const cats=r.settings.categories, a=r.answers[socket.id]||{};
  const filled=cats.filter(c=>norm(a[c]||"")).length;
  if(filled<Math.ceil(cats.length/2)){socket.emit("game:error","برای استوپ باید حداقل نصف دسته‌ها را پر کنی.");return;}
  r.stopVotes.add(socket.id);
  io.to(r.code).emit("stop:update",{count:r.stopVotes.size,total:r.players.size});
  if(r.stopVotes.size>=Math.ceil(r.players.size/2)){
   r.phase="countdown";r.deadline=Date.now()+10000;
   io.to(r.code).emit("game:countdown",{seconds:10});
   if(r.timer)clearTimeout(r.timer);
   r.stopTimer=setTimeout(()=>finish(r),10000);
  }
  emitRoom(r);
 });
 function finish(r){
  if(!rooms.has(r.code)||!["playing","countdown"].includes(r.phase))return;
  clearTimeout(r.timer);clearTimeout(r.stopTimer);r.phase="results";r.deadline=null;
  const ids=[...r.players.keys()], cats=r.settings.categories, totals={};
  for(const id of ids) totals[id]=0;
  const detail={};
  for(const cat of cats){
   const entries=ids.map(id=>({id,name:r.players.get(id).name,word:(r.answers[id]||{})[cat]||""}));
   const valid=entries.map(e=>({...e,ok:validWord(cat,e.word,r.letter)}));
   const blanks=valid.filter(e=>!norm(e.word)).length;
   const groups={};for(const e of valid.filter(x=>x.ok)){const n=norm(e.word);(groups[n]??=[]).push(e.id);}
   detail[cat]=valid.map(e=>{
    let pts=0,status="خالی";
    if(e.ok){const count=groups[norm(e.word)].length;pts=count>1?5:10;pts+=blanks*5;status=count>1?"تکراری":"درست";}
    else if(norm(e.word))status="حرف اشتباه";
    totals[e.id]+=pts;return {...e,points:pts,status};
   });
  }
  for(const id of ids)r.players.get(id).score+=totals[id];
  r.results={letter:r.letter,categories:cats,detail,totals,players:ids.map(id=>({id,name:r.players.get(id).name,total:totals[id],score:r.players.get(id).score}))};
  io.to(r.code).emit("game:results",r.results);emitRoom(r);
 }
 socket.on("score:adjust",({playerId,delta})=>{
  const r=roomFor(socket);if(!isHost(r,socket)||r.phase!=="results"||!r.players.has(playerId))return;
  const d=Math.max(-1000,Math.min(1000,Number(delta)||0));
  r.players.get(playerId).score+=d;r.results.players=r.results.players.map(p=>p.id===playerId?{...p,score:r.players.get(playerId).score}:p);
  io.to(r.code).emit("score:updated",{playerId,delta:d,score:r.players.get(playerId).score,results:r.results});
 });
 socket.on("game:replay",()=>{
  const r=roomFor(socket);if(!isHost(r,socket)||r.phase!=="results")return;
  r.phase="lobby";r.letter=null;r.results=null;r.stopVotes.clear();r.answers={};r.deadline=null;
  for(const p of r.players.values())p.ready=true;
  emitRoom(r);io.to(r.code).emit("game:replay-ready");
 });
 socket.on("room:leave",()=>{
  const r=roomFor(socket);if(!r)return;
  r.players.delete(socket.id);r.stopVotes.delete(socket.id);socket.leave(r.code);socket.data.room=null;
  if(!r.players.size){clearTimeout(r.timer);clearTimeout(r.stopTimer);rooms.delete(r.code);}
  else {if(r.hostId===socket.id){r.hostId=r.players.keys().next().value;io.to(r.code).emit("room:host-changed",r.hostId);}emitRoom(r);}
 });
 socket.on("disconnect",()=>{
  const r=roomFor(socket);if(!r)return;r.players.delete(socket.id);r.stopVotes.delete(socket.id);
  if(!r.players.size){clearTimeout(r.timer);clearTimeout(r.stopTimer);rooms.delete(r.code);}
  else {if(r.hostId===socket.id){r.hostId=r.players.keys().next().value;io.to(r.code).emit("room:host-changed",r.hostId);}emitRoom(r);}
 });
});
const PORT=process.env.PORT||3000;
server.listen(PORT,()=>console.log(`NameFamile running on http://localhost:${PORT}`));
