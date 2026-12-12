const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const crypto = require("crypto");
const path = require("path");
const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: "*" }, maxHttpBufferSize: 25 * 1024 * 1024 });
app.use(express.static(path.join(__dirname, "public")));
app.get("/health", (_, res) => res.json({ ok: true, app: "猜歌派对" }));

const rooms = new Map();
const uploadedAudio = new Map();
app.get("/audio/:id", (req, res) => {
 const audio = uploadedAudio.get(req.params.id);
 if (!audio) return res.status(404).send("Audio not found");
 res.setHeader("Content-Type", "audio/mpeg");
 res.setHeader("Content-Length", audio.length);
 res.setHeader("Cache-Control", "public, max-age=3600");
 res.send(audio);
});
const players = new Map();
const MAX_PLAYERS = 10;
const clipMs = 10000;
const answerMs = 6000;
function code(){ return Math.floor(100000 + Math.random()*900000).toString(); }
function publicRoom(r){
 return { code:r.code, hostId:r.hostId, status:r.status, round:r.round, players:[...r.players.values()].map(p=>({id:p.id,nick:p.nick,score:p.score})), song:r.currentSong ? {title:r.currentSong.title,artist:r.currentSong.artist} : null };
}
function emitRoom(r){ io.to(r.code).emit("room:update", publicRoom(r)); }
function endRound(r){
 if(!r || r.status!=="answer") return;
 clearTimeout(r.timer);
 r.status="result";
 io.to(r.code).emit("round:result",{title:r.currentSong.title,artist:r.currentSong.artist,winner:r.winner ? r.players.get(r.winner)?.nick : null, answer:r.winner ? "答对了！" : "本题无人答对"});
 emitRoom(r);
}
function nextRound(r){
 if(r.status==="playing" || r.status==="answer") return;
 if(!r.songs.length){ io.to(r.code).emit("notice","房主还没有添加歌曲。请先添加歌曲音频链接。"); return; }
 r.round++; r.currentSong=r.songs[Math.floor(Math.random()*r.songs.length)]; r.winner=null; r.status="playing";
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
  const r={code:c,hostId:p.id,players:new Map(),songs:[],status:"waiting",round:0,currentSong:null,winner:null,timer:null};
  r.players.set(p.id,p); rooms.set(c,r); socket.join(c); socket.data.room=c;
  cb?.({ok:true,room:publicRoom(r)}); emitRoom(r);
 });
 socket.on("room:join",(data,cb)=>{
  const p=players.get(socket.data.playerId); const c=String(data?.code||"").trim(); const r=rooms.get(c);
  if(!p) return cb?.({ok:false,error:"请先输入昵称"});
  if(!r) return cb?.({ok:false,error:"找不到这个房间"});
  if(r.players.size>=MAX_PLAYERS) return cb?.({ok:false,error:"房间已满，最多10人"});
  r.players.set(p.id,p); socket.join(c); socket.data.room=c;
  cb?.({ok:true,room:publicRoom(r)}); emitRoom(r);
 });
 socket.on("song:upload",(data,cb)=>{
  const r=rooms.get(socket.data.room); const p=players.get(socket.data.playerId);
  if(!r || r.hostId!==p?.id) return cb?.({ok:false,error:"只有房主可以上传歌曲"});
  const title=String(data?.title||"").trim().slice(0,80);
  const name=String(data?.fileName||"song.mp3");
  const file=data?.file;
  if(!title) return cb?.({ok:false,error:"请先填写歌曲名称"});
  if(!name.toLowerCase().endsWith(".mp3")) return cb?.({ok:false,error:"目前只支持 MP3 文件"});
  if(!file) return cb?.({ok:false,error:"没有收到文件"});
  const buffer=Buffer.from(file);
  if(buffer.length>20*1024*1024) return cb?.({ok:false,error:"MP3 文件不能超过20MB"});
  if(buffer.length<4 || !(buffer.subarray(0,3).toString()==="ID3" || (buffer[0]===0xFF && (buffer[1]&0xE0)===0xE0))) return cb?.({ok:false,error:"文件格式不像有效的 MP3"});
  const id=crypto.randomUUID();
  uploadedAudio.set(id,buffer);
  const url="/audio/"+id;
  r.songs.push({title,url,artist:""});
  cb?.({ok:true,count:r.songs.length});
  io.to(r.code).emit("notice","房主上传了一首 MP3 歌曲");
 });
 socket.on("song:add",(data,cb)=>{
  const r=rooms.get(socket.data.room); const p=players.get(socket.data.playerId);
  if(!r || r.hostId!==p?.id) return cb?.({ok:false,error:"只有房主可以添加歌曲"});
  const title=String(data?.title||"").trim().slice(0,80), url=String(data?.url||"").trim();
  if(!title || !/^https?:\/\//i.test(url)) return cb?.({ok:false,error:"请填写歌名和可直接播放的音频网址"});
  r.songs.push({title,url,artist:String(data?.artist||"").slice(0,80)});
  cb?.({ok:true,count:r.songs.length}); io.to(r.code).emit("notice","房主添加了一首歌曲"); 
 });
 socket.on("round:start",cb=>{
  const r=rooms.get(socket.data.room); if(!r || r.hostId!==socket.data.playerId) return cb?.({ok:false,error:"只有房主可以开始"});
  if(r.status==="playing"||r.status==="answer") return cb?.({ok:false,error:"本题尚未结束"});
  nextRound(r); cb?.({ok:true});
 });
 socket.on("answer:submit",(data,cb)=>{
  const r=rooms.get(socket.data.room); const p=r?.players.get(socket.data.playerId);
  if(!r || !p || r.status!=="answer") return cb?.({ok:false,error:"现在还不能答题"});
  if(r.winner) return cb?.({ok:false,error:"本题已经有人答对"});
  const guess=String(data?.guess||"").trim().toLowerCase();
  const answer=r.currentSong.title.trim().toLowerCase();
  if(guess && guess===answer){ r.winner=p.id; p.score+=10; cb?.({ok:true,correct:true}); endRound(r); }
  else cb?.({ok:true,correct:false});
  emitRoom(r);
 });
 socket.on("disconnect",()=>{
  const c=socket.data.room, r=rooms.get(c), id=socket.data.playerId;
  if(r && id){ r.players.delete(id); if(!r.players.size){clearTimeout(r.timer);rooms.delete(c);} else {if(r.hostId===id) r.hostId=r.players.keys().next().value; emitRoom(r);} }
  if(id) players.delete(id);
 });
});
const port=process.env.PORT||3000;
server.listen(port,"0.0.0.0",()=>console.log("Guess Song Party listening on "+port));