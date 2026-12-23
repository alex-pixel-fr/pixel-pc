// Synchronise portail compte + Pixel Messages dans app/.
// Sources locales si présentes, sinon copies commitées conservées (CI).
'use strict';
const fs=require('fs');const path=require('path');
const GROUPS=[
 {name:'portail',src:path.join(__dirname,'..','pixel-compte-site'),dst:path.join(__dirname,'app','portal'),
  files:['index.html','style.css','app.js','crypto.js','office.js','devices.js','passkey.js','logo.png']},
 {name:'Messages',src:path.join(__dirname,'..','pixel-messages-iphone'),dst:path.join(__dirname,'app','messages'),
  files:['index.html','style.css','app.js','crypto.js','icon-192.png','icon-512.png','apple-touch-icon.png','manifest.webmanifest']}
];
let total=0;
for(const g of GROUPS){
 if(!fs.existsSync(path.join(g.src,'index.html'))){
  const missing=g.files.filter(f=>!fs.existsSync(path.join(g.dst,f)));
  if(missing.length){console.error(g.name+' introuvable, manque: '+missing.join(', '));process.exit(1);}
  console.log('Source '+g.name+' absente: copies commitées conservées.');continue;
 }
 fs.mkdirSync(g.dst,{recursive:true});
 for(const f of g.files){
  const data=fs.readFileSync(path.join(g.src,f));const dst=path.join(g.dst,f);
  if(!fs.existsSync(dst)||!fs.readFileSync(dst).equals(data)){fs.writeFileSync(dst,data);total++;console.log('copié '+g.name+'/'+f);}
 }
}
console.log(total?total+' fichier(s) synchronisé(s).':'Déjà à jour.');
