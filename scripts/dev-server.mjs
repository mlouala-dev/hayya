import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { resolve, extname, sep } from 'node:path';
const args=process.argv.slice(2), port=Number(args.find(a=>a.startsWith('--port='))?.split('=')[1] || 5173);
const host=args.includes('--lan')?'0.0.0.0':'127.0.0.1', root=resolve(import.meta.dirname,'../web');
const mime={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.ico':'image/x-icon','.webmanifest':'application/manifest+json'};
createServer(async(req,res)=>{try{const url=new URL(req.url,'http://localhost');const path=resolve(root,'.'+decodeURIComponent(url.pathname==='/'?'/index.html':url.pathname));if(!path.startsWith(root+sep)){res.writeHead(403);res.end();return;}if(!(await stat(path)).isFile())throw Error();res.writeHead(200,{'Content-Type':mime[extname(path)]||'application/octet-stream','Cache-Control':'no-store','Service-Worker-Allowed':'/'});res.end(await readFile(path));}catch{res.writeHead(404);res.end('Not found');}}).listen(port,host,()=>{console.log(`Hayya: http://localhost:${port}/${args.includes('--debug')?'?debug=1':''}\nCtrl+C to stop. Production native apps need no server.`);});
