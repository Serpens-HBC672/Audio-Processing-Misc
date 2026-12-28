// Shared by drag-and-drop and both native pickers; read only the first 16 bytes.
window.pianoFileKind = async function(file) {
  if (!file) return 'unknown';
  const ext=(String(file.name||'').toLowerCase().match(/\.([a-z0-9]+)$/)||[])[1];
  const byExt={mp3:'mp3',wav:'wav',flac:'flac',ogg:'ogg',oga:'ogg',opus:'ogg',mp4:'mp4',m4a:'mp4',webm:'webm',mid:'midi',midi:'midi'};
  const mime=String(file.type||'').toLowerCase().split(';')[0].trim();
  const byMime={'audio/midi':'midi','audio/x-midi':'midi','audio/mpeg':'mp3','audio/mp3':'mp3','audio/wav':'wav','audio/x-wav':'wav','audio/wave':'wav','audio/flac':'flac','audio/x-flac':'flac','audio/ogg':'ogg','audio/opus':'ogg','video/mp4':'mp4','audio/mp4':'mp4','audio/x-m4a':'mp4','video/webm':'webm','audio/webm':'webm'};
  try {
    const u=new Uint8Array(await file.slice(0,16).arrayBuffer());
    const txt=(start,n)=>String.fromCharCode(...u.subarray(start,start+n));
    if(txt(0,4)==='MThd')return 'midi';
    if(['RIFF','RF64'].includes(txt(0,4))&&txt(8,4)==='WAVE')return 'wav';
    if(txt(0,4)==='fLaC')return 'flac';
    if(txt(0,4)==='OggS')return 'ogg';
    if(txt(4,4)==='ftyp')return 'mp4';
    if(u[0]===0x1a&&u[1]===0x45&&u[2]===0xdf&&u[3]===0xa3 && (ext==='webm'||byMime[mime]==='webm'))return 'webm';
    if(txt(0,3)==='ID3'||(u[0]===0xff&&(u[1]&0xe0)===0xe0&&(u[1]&6)!==0))return 'mp3';
  } catch { /* native decode will report damaged or unreadable media */ }
  return byExt[ext] || byMime[mime] || 'unknown';
};
