import {test} from 'node:test';import assert from 'node:assert/strict';import fs from 'node:fs/promises';import path from 'node:path';import {pathToFileURL} from 'node:url';import http from 'node:http';import {generateKeyPairSync,sign,createHash} from 'node:crypto';
process.env.JEF_DISTRIBUTION_TEST='1';
await fs.mkdir('tests/.tmp',{recursive:true});
const {canonical,validManifest,newer}=await import('../distribution-runtime.mjs');
test('update signatures pin origin, fields and executable hashes',async()=>{
 const {privateKey,publicKey}=generateKeyPairSync('ed25519');const key=publicKey.export({type:'spki',format:'pem'});
 const m={version:'1.22.0',platform:'win32-x64',downloadUrl:'http://127.0.0.1:14981/download/'+('a'.repeat(32))+'.exe',sha256:createHash('sha256').update('MZ testing').digest('hex'),size:10};m.signature=sign(null,Buffer.from(canonical(m)),privateKey).toString('base64');
 assert.equal(validManifest(m,key,'http://127.0.0.1:14981'),true);
 for(const change of [{version:'9.9.9'},{size:99},{downloadUrl:'https://untrusted.invalid/download/'+('a'.repeat(32))+'.exe'},{platform:'win32-arm64'},{sha256:'a'.repeat(64)}])assert.equal(validManifest({...m,...change},key,'http://127.0.0.1:14981'),false);
 assert.equal(newer('1.21.0','1.20.99'),true);assert.equal(newer('1.21.0','1.21.0'),false);assert.equal(newer('1.9.0','1.21.0'),false);
 const directory=await fs.mkdtemp(path.resolve('tests/.tmp/update-'));let corrupt=false,downloads=0;
 const server=http.createServer((req,res)=>{if(req.url==='/api/update'){res.setHeader('Content-Type','application/json');res.end(JSON.stringify(m));}else{downloads++;res.end(corrupt?'bad bytes!':'MZ testing');}});
 await new Promise(r=>server.listen(14981,'127.0.0.1',r));
 const before=process.env.PULSE_DATA_DIR;
 try{
  await fs.copyFile('distribution-runtime.mjs',path.join(directory,'distribution-runtime.mjs'));await fs.writeFile(path.join(directory,'distribution-config.json'),JSON.stringify({origin:'http://127.0.0.1:14981',version:'1.21.0',publicKey:key}));process.env.PULSE_DATA_DIR=path.join(directory,'data');
  const runtime=await import(pathToFileURL(path.join(directory,'distribution-runtime.mjs')));
  await Promise.all([runtime.check({platform:'win32'}),runtime.check({platform:'win32'})]);assert.equal(downloads,1);
  const pending=path.join(directory,'data/updates/pending.json');assert.equal(JSON.parse(await fs.readFile(pending)).version,'1.22.0');
  await fs.unlink(pending);corrupt=true;await runtime.check({platform:'win32'});await assert.rejects(fs.access(pending));
 }finally{if(before===undefined)delete process.env.PULSE_DATA_DIR;else process.env.PULSE_DATA_DIR=before;await new Promise(r=>server.close(r));await fs.rm(directory,{recursive:true,force:true});}
});

