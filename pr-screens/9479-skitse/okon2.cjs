const {chromium}=require('C:/Dev/CyclingZone-worktrees/claude-lucid-keller-ltnxob/frontend/node_modules/@playwright/test');
(async()=>{const b=await chromium.launch();const p=await b.newPage({viewport:{width:1720,height:1180},deviceScaleFactor:1.6});
await p.goto('file:///C:/Users/ndmh3/OneDrive/CyclingZone-context/plan-tavle/taste/index.html');
await p.addStyleTag({url:'https://fonts.googleapis.com/css2?family=IBM+Plex+Sans:wght@400;500;600;700&display=block'});
const fs=require('fs');const old='data:image/png;base64,'+fs.readFileSync('../fin/foer-efter-telefon-390.png').toString('base64');
await p.addStyleTag({content:`body{margin:0;padding:24px;background:#fff!important;font-family:'IBM Plex Sans'!important;color:#14141c}
h2{font:700 18px 'IBM Plex Sans';color:#111;margin:0 0 4px}.zn{font:400 14px/1.4 'IBM Plex Sans';color:#444;height:46px}.zg{display:flex;gap:30px;align-items:flex-start}
.tlx{width:360px;height:985px;border:1px solid #889;border-radius:6px;background:#f3f1eb;position:relative;overflow:hidden;box-sizing:border-box}
.pgg{padding:16px 14px}.zt{display:flex;align-items:center;margin:0 0 4px;height:30px}.zt b{font:700 22px/30px 'IBM Plex Sans';flex:1}.zt svg{width:20px;height:20px;stroke:#5b5b6b;fill:none;stroke-width:2}
.zf{display:flex;gap:22px;border-bottom:1px solid #ddd8ca;margin-bottom:10px;font-size:14px;color:#5b5b6b}.zf span{padding:12px 0}.zf .on{color:#14141c;border-bottom:2px solid #e8c547;font-weight:600}
.zk{background:#fdfcf8;border:1px solid #e3dfd3;border-radius:5px;padding:14px 14px 4px;margin-bottom:10px}.zh{font:600 15px/22px 'IBM Plex Sans';display:flex;align-items:center}
.zs{font:700 28px/36px 'IBM Plex Sans';font-variant-numeric:tabular-nums}.zm{font-size:13px;line-height:18px;color:#5b5b6b}
.zr{display:flex;align-items:center;min-height:44px;border-top:1px solid #ece8dd;font-size:14px;gap:8px}.zr>b{font-weight:500;margin-left:auto;font-variant-numeric:tabular-nums}.zr svg{width:16px;height:16px;stroke:#77778a;fill:none;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.zr.ia,.zr.ia>b{font-weight:700}.zu{display:flex;font-size:13px;color:#5b5b6b;min-height:28px;align-items:center;padding:0 24px 0 12px}.zu b{margin-left:auto;font-weight:400;font-variant-numeric:tabular-nums}.zu.lo{color:#14141c;font-weight:500}.zu.lo b{font-weight:500}.zu.in{padding-left:24px}
.zb{border:1px solid #cfcabb;border-radius:5px;min-height:44px;padding:0 14px;display:inline-flex;align-items:center;font-size:14px;font-weight:500}.po{color:#14713a}
.zv{display:flex;border:1px solid #cfcabb;border-radius:5px;overflow:hidden;font-size:14px;margin:0 0 10px}.zv span{flex:1;text-align:center;padding:12px 0}.zv .on{background:#ebe7db;font-weight:600}
.zst{margin-left:auto;font:500 13px 'IBM Plex Sans';color:#8a5200}
.zbb{position:absolute;left:0;right:0;bottom:0;height:60px;background:#1a1f38;display:flex;color:rgb(255 255 255/.8);font-size:11px}.zbb span{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:4px}.zbb svg{width:20px;height:20px;stroke:currentColor;fill:none;stroke-width:2;stroke-linecap:round;stroke-linejoin:round}
.zl{width:400px;font-size:14px;line-height:1.5}.zl h3{font:600 15px 'IBM Plex Sans';margin:14px 0 4px;padding-top:10px;border-top:1px solid #ddd}.zl h3:first-child{margin-top:0}.zl p{margin:0}.zl .ny{color:#14713a;font-weight:600}`});
await p.evaluate(async()=>{for(const w of [400,500,600,700])await document.fonts.load(w+' 14px "IBM Plex Sans"','aø1')});
const h=await p.evaluate((old)=>{const I=H.I;
const bb='<div class=zbb>'+[['hjem','Dashboard'],['ind','Indbakke'],['stj','Mit Hold'],['kal','Planlægning'],['menu','Menu']].map(x=>`<span>${I(x[0])}${x[1]}</span>`).join('')+'</div>';
const rk=(a,n,op)=>`<div class=zr>${a}<b>${n}</b>${I(op?'op':'ned')}</div>`;
const u=(a,n,c)=>`<div class="zu ${c||''}">${a}<b>${n}</b></div>`;
const kurve='<svg viewBox="0 0 302 58" style="width:302px;height:58px;display:block;margin:8px 0 6px;fill:none;stroke:#5b5b6b;stroke-width:1.75"><path d="M0 57.5H302" stroke="#e3dfd3"/><path d="M0 44 L18 43 L36 39 L54 40 L72 33 L90 48 L108 46 L126 41 L144 35 L162 36 L180 28 L198 24 L216 31 L234 22 L252 18 L270 19 L288 13 L299 8"/><circle cx="299" cy="8" r="3" fill="#14141c" stroke="none"/></svg>';
const top='<div class=zt><b>Økonomi</b><svg viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M9.5 9.2a2.6 2.6 0 1 1 3.6 2.4c-.8.4-1.1.9-1.1 1.8M12 16.6v.2"/></svg></div><div class=zf><span class=on>Overblik</span><span>Lån</span><span>Sponsor</span><span>Historik</span></div>';
const bal=(op)=>`<div class=zk><div class=zh>Balance</div><div class=zs>500.000 CZ$</div><div class=zm>450.000 til rådighed, 50.000 låst i bud</div>${kurve}${rk('Seneste døgn','+84.000',op)}${op?u('Præmie, Giro Demo','+62.000')+u('Etapepenge fra sponsor','+22.000')+'<div style="height:6px"></div>':''}<div class=zr>Efter sæsonskiftet 26. december<b>ca. 515.890</b></div></div>`;
const ny=`<div class=tlx><div class=pgg>${top}${bal(0)}
<div class=zk><div class=zv><span>Denne sæson</span><span class=on>Næste sæson</span></div>
${rk('Sponsorer','+220.800')}${rk('Præmiepenge, skøn','+210.000')}${rk('Løn til ryttere','−180.000')}${rk('Løn til stab','−24.910')}
<div class="zr ia">I alt<b class=po style="margin-right:24px">+225.890</b></div><div class=zm style="display:flex;margin:-6px 24px 12px 0">Mellem 183.890 og 267.890<span class=zst>Stram</span></div>${rk('Flere sæsoner','')}</div>
<div class=zk style="display:flex;align-items:center;padding-bottom:14px"><div class=zh style="flex:1">Ingen lån</div><span class=zb>Se lån</span></div></div>${bb}</div>`;
const aab=`<div class=tlx><div class=pgg>${top}${bal(1)}
<div class=zk><div class=zv><span class=on>Denne sæson</span><span>Næste sæson</span></div>
${rk('Sponsorer','+220.800')}${rk('Præmiepenge','+115.000',1)}
${u('Giro Demo','+62.000','lo')}${u('Jens Testesen, vandt 4. etape','+38.000','in')}${u('Bo Prøvdahl, nr. 3 samlet','+24.000','in')}${u('Demo Classic','+33.000','lo')}${u('Løb i Prøveby','+20.000','lo')}<div style="height:8px"></div>
${rk('Løn til ryttere','−180.000')}${rk('Løn til stab','−24.910')}<div class="zr ia">I alt til i dag<b class=po style="margin-right:24px">+130.890</b></div></div></div>${bb}</div>`;
document.body.innerHTML=`<div class=zg><div style="width:300px"><h2>I dag</h2><div class=zn>Kun toppen. Siden fylder over to skærme.</div><div style="width:270px;height:985px;overflow:hidden;border:1px solid #889;border-radius:6px"><img src="${old}" style="width:548px;margin-top:-30px"></div></div>
<div><h2>Nyt forslag</h2><div class=zn style="width:360px">Hvad har jeg, hvad får jeg, hvad skylder jeg.</div>${ny}</div><div><h2>Når du trykker på linjerne</h2><div class=zn style="width:360px">«Seneste døgn» og «Præmiepenge» er foldet ud.</div>${aab}</div>
<div class=zl><h2>Hvor er det hele blevet af?</h2><div class=zn>Alt fra i dag er talt op og har en plads.</div>
<h3 class=ny>Nyt for spillerne</h3><p>Saldoen som kurve over sæsonen<br>Hvad der er sket det seneste døgn<br>Hvad du har efter sæsonskiftet<br>Præmien pr. rytter og etape</p>
<h3>Står stadig fremme</h3><p>Balance, til rådighed, låst i bud<br>Sponsorer, præmier, løn til ryttere og stab<br>Resultat, spænd og vurderingen «Stram»<br>Lån, gæld og advarsler, når de findes</p>
<h3>Ét tryk væk</h3><p>Garanti, bestyrelsens tillæg og etapepenge<br>Op til fem sæsoner frem<br>Låste salg og hvornår pengene kommer<br>Hvad tallene bygger på<br>Rundvisningen, under spørgsmålstegnet</p>
<h3>Flytter</h3><p>Lånets loft og rente: fanen Lån<br>Løbspræmier og alle sæsoner: Historik</p>
<h3>Fjernes</h3><p>Undertitlen<br>Division, som står på Mit Hold<br>Den tomme boks om sponsorkurven</p></div></div>`;
return [...document.querySelectorAll(".pgg")].map(x=>x.scrollHeight)},old);
console.log(JSON.stringify(h));await p.waitForTimeout(300);await p.screenshot({path:'okon2.png',clip:{x:0,y:0,width:1560,height:1100}});await b.close()})()
