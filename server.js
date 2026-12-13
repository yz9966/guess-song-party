const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const crypto = require("crypto");
const path = require("path");
const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" }, maxHttpBufferSize: 25 * 1024 * 1024 });
app.use(express.json({limit:"25mb"}));
app.use(express.static(path.join(__dirname, "public")));
app.get("/health", (_, res) => res.json({ ok: true, app: "猜歌派对" }));

const rooms = new Map();
const globalSongs = [];
const SUPABASE_URL = (process.env.SUPABASE_URL || "").replace(/\/$/, "");
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const AUDIO_BUCKET = "game-audio";
function storageReady(){ return !!(SUPABASE_URL && SUPABASE_SERVICE_ROLE_KEY); }
async function supabase(pathname, options={}) {
 if(!storageReady()) throw new Error("尚未配置歌曲云端存储，请先完成 Supabase 设置");
 const response=await fetch(SUPABASE_URL+pathname,{...options,headers:{apikey:SUPABASE_SERVICE_ROLE_KEY,Authorization:"Bearer "+SUPABASE_SERVICE_ROLE_KEY,...(options.headers||{})}});
 if(!response.ok){const detail=await response.text();throw new Error("云端存储请求失败："+detail.slice(0,300));}
 if(response.status===204) return null;
 const type=response.headers.get("content-type")||"";
 return type.includes("application/json")?response.json():response.text();
}
async function loadSongsFromCloud(){
 if(!storageReady()){console.log("Song storage not configured yet");return;}
 const rows=await supabase("/rest/v1/songs?select=id,title,artist,url,storage_path&order=created_at.asc");
 globalSongs.splice(0,globalSongs.length,...rows.map(x=>({id:x.id,title:x.title,artist:x.artist||"",url:x.url,storagePath:x.storage_path||null})));
 console.log("Loaded "+globalSongs.length+" songs from cloud storage");
}
async function saveSongToCloud(song){
 await supabase("/rest/v1/songs",{method:"POST",headers:{"Content-Type":"application/json",Prefer:"return=minimal"},body:JSON.stringify({id:song.id,title:song.title,artist:song.artist||"",url:song.url,storage_path:song.storagePath||null})});
}
async function deleteSongFromCloud(song){
 await supabase("/rest/v1/songs?id=eq."+encodeURIComponent(song.id),{method:"DELETE",headers:{Prefer:"return=minimal"}});
 if(song.storagePath) await supabase("/storage/v1/object/"+AUDIO_BUCKET+"/"+song.storagePath,{method:"DELETE"});
}

const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || "";
const ADMIN_SIGNING_KEY = process.env.ADMIN_SESSION_SECRET || ADMIN_PASSWORD;
function safeEqual(a,b){const x=Buffer.from(String(a)),y=Buffer.from(String(b));return x.length===y.length&&crypto.timingSafeEqual(x,y);}
function signAdmin(v){return crypto.createHmac("sha256",ADMIN_SIGNING_KEY).update(v).digest("hex");}
function isAdmin(req){const c=(req.headers.cookie||"").split(";").map(v=>v.trim()).find(v=>v.startsWith("l9_admin="));if(!c)return false;const [p,s]=c.slice(9).split(".");if(!p||!s||!safeEqual(s,signAdmin(p)))return false;try{return JSON.parse(Buffer.from(p,"base64url").toString()).exp>Date.now();}catch{return false;}}
function needAdmin(req,res,next){if(!ADMIN_PASSWORD||!isAdmin(req))return res.status(401).json({ok:false,error:"请先登录开发者后台"});next();}
app.get("/admin",(_,res)=>res.sendFile(path.join(__dirname,"public","admin.html")));
app.post("/api/admin/login",(req,res)=>{if(!ADMIN_PASSWORD)return res.status(503).json({ok:false,error:"请先在 Render 环境变量设置 ADMIN_PASSWORD"});if(!safeEqual(req.body?.password||"",ADMIN_PASSWORD))return res.status(401).json({ok:false,error:"密码不正确"});const p=Buffer.from(JSON.stringify({exp:Date.now()+43200000})).toString("base64url");res.setHeader("Set-Cookie","l9_admin="+p+"."+signAdmin(p)+"; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=43200");res.json({ok:true});});
app.post("/api/admin/logout",needAdmin,(req,res)=>{res.setHeader("Set-Cookie","l9_admin=; HttpOnly; Secure; SameSite=Strict; Path=/; Max-Age=0");res.json({ok:true});});
app.get("/api/admin/songs",needAdmin,async(_,res)=>{try{if(!storageReady())return res.status(503).json({ok:false,error:"请先完成歌曲云端存储设置"});res.json({ok:true,songs:globalSongs.map(({id,title,artist,url})=>({id,title,artist,url}))});}catch(e){res.status(500).json({ok:false,error:e.message});}});
app.post("/api/admin/songs",needAdmin,async(req,res)=>{try{const title=String(req.body?.title||"").trim().slice(0,100),artist=String(req.body?.artist||"").trim().slice(0,100),url=String(req.body?.url||"").trim();if(!title||!/^https?:\/\//i.test(url))return res.status(400).json({ok:false,error:"请填写歌名和有效音频直链"});const song={id:crypto.randomUUID(),title,artist,url,storagePath:null};await saveSongToCloud(song);globalSongs.push(song);res.json({ok:true,count:globalSongs.length});}catch(e){res.status(500).json({ok:false,error:e.message});}});
app.post("/api/admin/upload",needAdmin,async(req,res)=>{try{const title=String(req.body?.title||"").trim().slice(0,100),artist=String(req.body?.artist||"").trim().slice(0,100),name=String(req.body?.fileName||"song.mp3");if(!title||!name.toLowerCase().endsWith(".mp3")||typeof req.body?.data!=="string")return res.status(400).json({ok:false,error:"请填写歌名并选择 MP3"});const b=Buffer.from(req.body.data,"base64");if(!b.length||b.length>20*1024*1024)return res.status(400).json({ok:false,error:"文件为空或超过20MB"});if(!(b.subarray(0,3).toString()==="ID3"||(b[0]===255&&(b[1]&224)===224)))return res.status(400).json({ok:false,error:"文件格式不像有效 MP3"});const id=crypto.randomUUID(),storagePath=id+".mp3";await supabase("/storage/v1/object/"+AUDIO_BUCKET+"/"+storagePath,{method:"POST",headers:{"Content-Type":"audio/mpeg","x-upsert":"true"},body:b});const url=SUPABASE_URL+"/storage/v1/object/public/"+AUDIO_BUCKET+"/"+storagePath;const song={id:crypto.randomUUID(),title,artist,url,storagePath};try{await saveSongToCloud(song);}catch(e){await supabase("/storage/v1/object/"+AUDIO_BUCKET+"/"+storagePath,{method:"DELETE"});throw e;}globalSongs.push(song);res.json({ok:true,count:globalSongs.length});}catch(e){res.status(500).json({ok:false,error:e.message});}});
app.delete("/api/admin/songs/:id",needAdmin,async(req,res)=>{try{const i=globalSongs.findIndex(x=>x.id===req.params.id);if(i<0)return res.status(404).json({ok:false,error:"歌曲不存在"});const x=globalSongs[i];await deleteSongFromCloud(x);globalSongs.splice(i,1);res.json({ok:true});}catch(e){res.status(500).json({ok:false,error:e.message});}});

const players = new Map();
const MAX_PLAYERS = 10;
const clipMs = 10000;
const answerMs = 6000;
function code(){ return Math.floor(100000 + Math.random()*900000).toString(); }
function publicRoom(r){
 return { code:r.code, hostId:r.hostId, status:r.status, round:r.round, startedOnce:!!r.startedOnce, players:[...r.players.values()].map(p=>({id:p.id,nick:p.nick,score:p.score,ready:!!p.ready})),countdown:r.countdown||0 };
}
function emitRoom(r){ io.to(r.code).emit("room:update", publicRoom(r)); }
function endRound(r){
 if(!r || r.status!=="answer") return;
 clearTimeout(r.timer);
 r.status="result";
 io.to(r.code).emit("round:result",{title:r.currentSong.title,artist:r.currentSong.artist,winner:r.winner ? r.winnerNick : null, answer:r.winner ? "答对了！" : "本题无人答对"});
 emitRoom(r);
 clearTimeout(r.nextTimer);
 r.nextTimer=setTimeout(()=>{if(rooms.has(r.code)&&r.players.size>0&&r.status==="result") nextRound(r);},4000);
}
function nextRound(r){
 if(r.status==="playing" || r.status==="answer") return;
 if(!r.songs.length){ io.to(r.code).emit("notice","房主还没有添加歌曲。请先添加歌曲音频链接。"); return; }
 clearTimeout(r.nextTimer); r.nextTimer=null; r.startedOnce=true; r.round++; r.currentSong=r.songs[Math.floor(Math.random()*r.songs.length)]; r.winner=null; r.winnerNick=null; r.status="playing";
 io.to(r.code).emit("round:start",{round:r.round,audioUrl:r.currentSong.url,clipSeconds:10});
 emitRoom(r);
 r.timer=setTimeout(()=>{
   if(r.status!=="playing") return;
   r.status="answer";
   io.to(r.code).emit("round:answer-open",{seconds:6});
   r.timer=setTimeout(()=>endRound(r),answerMs);
 },clipMs);
}
io.on("connection", socket=>{
 socket.on("player:join",(data,cb)=>{
  const nick=String(data?.nick||"").trim().slice(0,16);
  if(!nick) return cb?.({ok:false,error:"请输入昵称"});
  const id=crypto.randomUUID();
  players.set(id,{id,nick,score:0,socketId:socket.id});
  socket.data.playerId=id;
  cb?.({ok:true,player:{id,nick,score:0}});
 });
 socket.on("room:create",(data,cb)=>{
  const p=players.get(socket.data.playerId); if(!p) return cb?.({ok:false,error:"请先输入昵称"});
  let c=code(); while(rooms.has(c)) c=code();
  const r={code:c,hostId:p.id,players:new Map(),songs:globalSongs,status:"waiting",round:0,currentSong:null,winner:null,timer:null,countdownTimer:null,countdown:0,startedOnce:false,nextTimer:null};
  r.players.set(p.id,p); rooms.set(c,r); socket.join(c); socket.data.room=c;
  cb?.({ok:true,room:publicRoom(r)}); emitRoom(r);
 });
 socket.on("room:join",(data,cb)=>{
  const p=players.get(socket.data.playerId); const c=String(data?.code||"").trim(); const r=rooms.get(c);
  if(!p) return cb?.({ok:false,error:"请先输入昵称"});
  if(!r) return cb?.({ok:false,error:"找不到这个房间"});
  if(r.players.size>=MAX_PLAYERS) return cb?.({ok:false,error:"房间已满，最多10人"});
  r.players.set(p.id,{...p,ready:false}); socket.join(c); socket.data.room=c;
  cb?.({ok:true,room:publicRoom(r)}); emitRoom(r);
 });
 socket.on("player:ready",(data,cb)=>{
  const r=rooms.get(socket.data.room),p=r?.players.get(socket.data.playerId);
  if(!r||!p) return cb?.({ok:false,error:"请先加入房间"});
  if(r.startedOnce||r.status==="playing"||r.status==="answer"||r.status==="result") return cb?.({ok:false,error:"游戏已经开始，无需再次准备"});
  p.ready=!!data?.ready;
  const allReady=r.players.size>0&&[...r.players.values()].every(x=>x.ready);
  if(!allReady&&r.countdownTimer){clearInterval(r.countdownTimer);r.countdownTimer=null;r.countdown=0;io.to(r.code).emit("room:countdown-cancel");}
  if(allReady&&!r.countdownTimer){
    r.countdown=3;
    io.to(r.code).emit("room:countdown",{seconds:3});
    r.countdownTimer=setInterval(()=>{
      if(!rooms.has(r.code)) return clearInterval(r.countdownTimer);
      const ready=[...r.players.values()].length>0&&[...r.players.values()].every(x=>x.ready);
      if(!ready){clearInterval(r.countdownTimer);r.countdownTimer=null;r.countdown=0;io.to(r.code).emit("room:countdown-cancel");emitRoom(r);return;}
      r.countdown--;
      if(r.countdown>0) io.to(r.code).emit("room:countdown",{seconds:r.countdown});
      else {clearInterval(r.countdownTimer);r.countdownTimer=null;r.countdown=0;nextRound(r);}
      emitRoom(r);
    },1000);
  }
  cb?.({ok:true});emitRoom(r);
 });
 socket.on("answer:submit",(data,cb)=>{
  const r=rooms.get(socket.data.room); const p=r?.players.get(socket.data.playerId);
  if(!r || !p || r.status!=="answer") return cb?.({ok:false,error:"现在还不能答题"});
  if(r.winner) return cb?.({ok:false,error:"本题已经有人答对"});
  const guess=String(data?.guess||"").trim().toLowerCase();
  const answer=r.currentSong.title.trim().toLowerCase();
  if(guess && guess===answer){ r.winner=p.id; r.winnerNick=p.nick; p.score+=10; cb?.({ok:true,correct:true}); endRound(r); }
  else cb?.({ok:true,correct:false});
  emitRoom(r);
 });
 function removePlayerFromRoom(socket){
  const c=socket.data.room, r=rooms.get(c), id=socket.data.playerId;
  if(!r||!id||!r.players.has(id)) return;
  r.players.delete(id); socket.leave(c); socket.data.room=null;
  if(!r.players.size){clearTimeout(r.timer);clearTimeout(r.nextTimer);if(r.countdownTimer)clearInterval(r.countdownTimer);rooms.delete(c);return;}
  if(r.hostId===id) r.hostId=r.players.keys().next().value;
  if(r.countdownTimer){clearInterval(r.countdownTimer);r.countdownTimer=null;r.countdown=0;io.to(r.code).emit("room:countdown-cancel");}
  if(!r.startedOnce && r.status==="waiting" && [...r.players.values()].every(x=>x.ready)){
   r.countdown=3;io.to(r.code).emit("room:countdown",{seconds:3});
   r.countdownTimer=setInterval(()=>{if(![...r.players.values()].length||![...r.players.values()].every(x=>x.ready)){clearInterval(r.countdownTimer);r.countdownTimer=null;r.countdown=0;io.to(r.code).emit("room:countdown-cancel");emitRoom(r);return;}r.countdown--;if(r.countdown>0)io.to(r.code).emit("room:countdown",{seconds:r.countdown});else{clearInterval(r.countdownTimer);r.countdownTimer=null;r.countdown=0;nextRound(r);}emitRoom(r);},1000);
  }
  emitRoom(r);
 }
 socket.on("player:leave",cb=>{removePlayerFromRoom(socket);cb?.({ok:true});});
 socket.on("disconnect",()=>{removePlayerFromRoom(socket);const id=socket.data.playerId;if(id)players.delete(id);});
});
const port=process.env.PORT||3000;
loadSongsFromCloud().catch(e=>console.error("Unable to load cloud songs:",e.message)).finally(()=>server.listen(port,"0.0.0.0",()=>console.log("Guess Song Party listening on "+port)));