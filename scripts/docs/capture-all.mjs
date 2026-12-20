import {spawn} from 'node:child_process';
import {resolve} from 'node:path';
const root=resolve(import.meta.dirname,'../..');
for(const name of ['core','devices','reporting']){
 const child=spawn(process.execPath,['--import','tsx',`scripts/docs/capture-${name}.mjs`],{cwd:root,env:process.env,stdio:'inherit'});
 const status=await new Promise((done,reject)=>{child.once('exit',done);child.once('error',reject);});
 if(status!==0)throw Error(`Documentation ${name} capture failed (${status}).`);
}
console.log('All eight documentation screenshots refreshed. Build again to publish the latest image dimensions and provenance.');
