const core=require('./core.js');
const http=require('node:http'),crypto=require('node:crypto'),{spawn,execFileSync}=require('node:child_process');
const ff=core.findTool('ffmpeg');
const log=(...a)=>console.log(new Date().toLocaleTimeString('ko-KR'),...a);
const hwnd=execFileSync('powershell.exe',['-NoProfile','-Command',"(Get-Process chrome | ? MainWindowTitle -match '^포트폴리오 관리' | select -First 1).MainWindowHandle.ToInt64()"]).toString().trim();
if(!/^\d+$/.test(hwnd)||hwnd==='0'){log('창 없음');process.exit(1);}
const args=t=>['-hide_banner','-loglevel','error','-nostdin','-filter_complex',
 `gfxcapture=hwnd=${hwnd}:crop_top=290:max_framerate=30,hwdownload,format=bgra,fps=30,scale=2560:1440:force_original_aspect_ratio=decrease:flags=lanczos,pad=2560:1440:(ow-iw)/2:(oh-ih)/2:color=white,format=yuv420p[v];anullsrc=r=48000:cl=stereo[a]`,
 '-map','[v]','-map','[a]','-c:v','h264_nvenc','-preset','p4','-tune','ll','-b:v','14M','-maxrate','18M','-bufsize','9M','-bf','0','-g','30','-c:a','aac','-b:a','128k',...(t?['-t',String(t)]:[]),'-flush_packets','1','-f','mpegts'];
if(process.argv[2]==='test'){const s=Date.now();const c=spawn(ff,[...args(5),'-y',process.argv[3]],{stdio:'inherit'});c.on('close',x=>{log('시험 종료',x,(Date.now()-s)/1000+'초');process.exit(x)});}
else (async()=>{
 const {devices}=await core.discover(); const tv=devices.find(d=>/LG/i.test(d.name)); if(!tv){log('TV 없음');process.exit(1);}
 const state=async()=>(/<CurrentTransportState>([^<]*)/.exec(await core.soap(tv,'GetTransportInfo',{InstanceID:0}))||[])[1];
 log('TV',tv.name,'보내기 전 상태',await state());
 const route='/'+crypto.randomBytes(18).toString('hex')+'/screen.ts',feat='DLNA.ORG_OP=00;DLNA.ORG_CI=0;DLNA.ORG_FLAGS=01700000000000000000000000000000';
 const kids=new Set(); let bytes=0;
 const srv=http.createServer((q,r)=>{ if(q.url!==route||!['GET','HEAD'].includes(q.method)){r.writeHead(404);return r.end();}
  log('TV 요청',q.method); r.writeHead(200,{'Content-Type':'video/mpeg','transferMode.dlna.org':'Streaming','contentFeatures.dlna.org':feat,'Cache-Control':'no-store'}); if(q.method==='HEAD')return r.end();
  const c=spawn(ff,[...args(),'pipe:1'],{windowsHide:true});kids.add(c);c.stdout.on('data',b=>bytes+=b.length);c.stdout.pipe(r);c.stderr.on('data',b=>log('변환',String(b).trim()));c.on('close',()=>{kids.delete(c);r.end();});r.on('close',()=>c.kill());});
 await new Promise(f=>srv.listen(0,tv.localAddress,f));
 const awake=spawn('powershell.exe',['-NoProfile','-NonInteractive','-Command',"Add-Type -Name P -Namespace W -MemberDefinition '[DllImport(\"kernel32.dll\")] public static extern uint SetThreadExecutionState(uint f);'; [void][W.P]::SetThreadExecutionState([uint32]2147483651); while ($true) {Start-Sleep 60}"],{windowsHide:true,stdio:'ignore'});
 process.on('exit',()=>{awake.kill();for(const c of kids)c.kill();});
 try{await core.play(tv,`http://${tv.localAddress}:${srv.address().port}${route}`,undefined,'video/mpeg',0,feat);}catch(e){ if(!kids.size)throw e; log('답신은 늦지만 TV가 받는 중이라 계속 보냄:',e.message); }
 log('재생 명령 받음'); let off=0,n=0;
 setInterval(async()=>{let s,p='';try{s=await state();p=(/<RelTime>([^<]*)/.exec(await core.soap(tv,'GetPositionInfo',{InstanceID:0}))||[])[1];}catch(e){s='응답 없음';}
  if(n++<8||n%60===0)log(s,p,(bytes/1e6).toFixed(1)+'MB'); off=/PLAYING|TRANSITIONING|PAUSED/.test(s)?0:off+1; if(off>=12){log('TV 재생이 끝나 종료');process.exit(0);}},5000);
})().catch(e=>{log('실패',e.message);process.exit(1);});
