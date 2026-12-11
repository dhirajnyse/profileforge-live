"use strict";
(function(){
function findCalibration(items,serial){
  const rows=[];
  for(const item of items){
    if(!item.str || !item.transform || !item.str.trim()) continue;
    const x=item.transform[4],y=item.transform[5];
    if(!Number.isFinite(x)||!Number.isFinite(y))continue;
    let row=rows.find(r=>Math.abs(r.y-y)<=2.5);
    if(!row){row={y,items:[]};rows.push(row)}
    row.items.push({x,width:item.width||0,text:item.str});
  }
  for(const row of rows){
    row.text="";row.pos=[];
    for(const i of row.items.sort((a,b)=>a.x-b.x)){
      if(row.text){row.text+=" ";row.pos.push(i.x)}
      for(let n=0;n<i.text.length;n++){row.text+=i.text[n];row.pos.push(i.x+i.width*n/Math.max(1,i.text.length))}
    }
  }
  const matches=[],warnings=[];
  for(const row of rows){
    const label=/\bserial\s+number\s*:?\s*/i.exec(row.text);
    if(!label)continue;
    const values=[...row.text.matchAll(/[A-Za-z0-9]+(?:[-_][A-Za-z0-9]+)*/g)].filter(m=>m.index>=label.index+label[0].length && m[0]===serial);
    for(const v of values){
      const x=row.pos[v.index];
      const candidates=[];
      for(const dateRow of rows){
        if(row.y-dateRow.y<=0||row.y-dateRow.y>55)continue;
        const dl=/\bcalibration\s+date\s*:?\s*/i.exec(dateRow.text);
        if(!dl||Math.abs(row.pos[label.index]-dateRow.pos[dl.index])>12)continue;
        for(const d of dateRow.text.matchAll(/\b(\d{2})\s*-\s*(\d{2})\s*-\s*(\d{4})\s*\(\s*UTC\s*\)/gi)){
          if(d.index<dl.index+dl[0].length||Math.abs(dateRow.pos[d.index]-x)>14)continue;
          candidates.push({oldDate:d[1]+"-"+d[2]+"-"+d[3]+" (UTC)",x:dateRow.pos[d.index],y:dateRow.y});
        }
      }
      if(candidates.length===1)matches.push(candidates[0]);
      else warnings.push("Serial found, but the calibration-date cell could not be uniquely matched.");
    }
  }
  return {matches,warnings};
}
function formatDate(value){
 const m=/^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
 if(!m)return "";
 const d=new Date(value+"T00:00:00Z");
 if(!Number.isFinite(d.getTime())||d.toISOString().slice(0,10)!==value||m[1]==="0000")return "";
 return m[3]+"-"+m[2]+"-"+m[1]+" (UTC)";
}

  const dialog=document.getElementById("otdrCorrectionDialog");
  const trigger=document.getElementById("openOtdrCorrection");
  if(!dialog||!trigger)return;
  const get=id=>document.getElementById(id);
  const form=get("otdrCorrectionForm"), file=get("otdrFile"), serial=get("otdrSerial"), date=get("otdrDate");
  const reference=get("otdrReference"), reason=get("otdrReason"), reviewer=get("otdrReviewer");
  const status=get("otdrStatus"), output=get("otdrOutput"), scan=get("otdrScan"), print=get("otdrPrint"), download=get("otdrDownloadReport");
  let verified=null, busy=false;
  function reset(){
    verified=null;output.textContent="";print.disabled=true;download.disabled=true;get("otdrConfirm").checked=false;
    status.textContent="Select the original PDF and enter the instrument serial number.";
  }
  function validate(){
    print.disabled=busy||!verified||!formatDate(date.value)||!reference.value.trim()||!reason.value.trim()||!reviewer.value.trim()||!get("otdrConfirm").checked;
    download.disabled=print.disabled;
  }
  trigger.addEventListener("click",()=>{if(!dialog.open)dialog.showModal()});
  get("closeOtdrCorrection").addEventListener("click",()=>dialog.close());
  function isBackdrop(event){
    if(event.target!==dialog)return false;
    const {left,right,top,bottom}=dialog.getBoundingClientRect();
    return event.clientX<left||event.clientX>=right||event.clientY<top||event.clientY>=bottom;
  }
  let pressedBackdrop=false;
  dialog.addEventListener("pointerdown",event=>{pressedBackdrop=isBackdrop(event)});
  dialog.addEventListener("click",event=>{
    if(pressedBackdrop&&isBackdrop(event))dialog.close();
    pressedBackdrop=false;
  });
  file.addEventListener("change",reset);serial.addEventListener("input",reset);
  form.addEventListener("input",e=>{if(e.target!==get("otdrConfirm"))get("otdrConfirm").checked=false;validate()});form.addEventListener("submit",e=>e.preventDefault());
  scan.addEventListener("click",async()=>{
    if(busy)return;
    reset();
    const source=file.files[0], id=serial.value.trim();
    if(!source||!id||! /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/.test(id)){
      status.textContent="Choose a PDF and enter the exact serial number (letters, digits, hyphens or underscores).";return;
    }
    if(source.size>30*1024*1024){status.textContent="PDF is larger than 30 MB.";return}
    if(!window.pdfjsLib||!window.crypto?.subtle){status.textContent="PDF reader or secure hashing is unavailable. Reload over HTTPS.";return}
    busy=true;scan.disabled=true;file.disabled=true;serial.disabled=true;let pdf;
    status.textContent="Inspecting the report locally...";
    try{
      const bytes=await source.arrayBuffer();
      const digest=await crypto.subtle.digest("SHA-256",bytes);
      const hash=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,"0")).join("");
      pdf=await pdfjsLib.getDocument({data:bytes,isEvalSupported:false}).promise;
      if(pdf.numPages>100)throw Error("Reports above 100 pages are not supported.");
      const hits=[],warnings=[],coverageNotes=[];let textPages=0;
      for(let pageNo=1;pageNo<=pdf.numPages;pageNo++){
        const page=await pdf.getPage(pageNo);
        const content=await page.getTextContent();
        if(content.items.some(i=>i.str?.trim()))textPages++;
        const pageText=content.items.map(i=>i.str||"").join(" ");
        for(const marker of pageText.matchAll(/\bPage\s+(\d+)\s+of\s+(\d+)\b/gi)){
          if(Number(marker[2])>pdf.numPages){
            coverageNotes.push("PDF page "+pageNo+" is labelled Page "+marker[1]+" of "+marker[2]+", but the uploaded file contains "+pdf.numPages+" page(s). Check the complete original report.");
          }
        }
        const result=findCalibration(content.items,id);
        const signature=content.items.find(item=>/^Signature\s*:/i.test(item.str||""));
        for(const match of result.matches)hits.push({...match,pageNo,signature:signature?.transform?.[5]});
        for(const warning of result.warnings)warnings.push("Page "+pageNo+": "+warning);
        page.cleanup();
      }
      if(!hits.length||warnings.length||textPages!==pdf.numPages){
        status.textContent=warnings.length?warnings.join(" "):textPages!==pdf.numPages?"One or more pages have no searchable text. Scanned reports require manual review.":"No unambiguous serial/calibration pair was found in this layout.";
        return;
      }
      verified={source,sourceName:source.name,id,hash,hits,coverageNotes};
      status.textContent="Matched "+hits.length+" calibration record(s). Verify the source pages and certificate before recording a correction."+(coverageNotes.length?" "+coverageNotes.join(" "):"");
      output.textContent=hits.map(h=>"Page "+h.pageNo+" | Serial number "+id+" | Calibration date "+h.oldDate).join("\n");
    }catch(e){status.textContent="Unable to inspect PDF: "+(e.message||"Unknown error")}
    finally{try{if(pdf)await pdf.destroy()}catch{}busy=false;scan.disabled=false;file.disabled=false;serial.disabled=false;validate()}
  });
  print.addEventListener("click",()=>{
    validate();if(print.disabled)return;
    const newDate=formatDate(date.value);
    if(verified.hits.every(h=>h.oldDate===newDate)){status.textContent="The proposed date is already recorded. No correction is needed.";return}
    const w=window.open("","_blank");
    if(!w){status.textContent="Allow pop-ups to open the printable correction record.";return}
    w.opener=null;
    const d=w.document;d.title="OTDR calibration correction record";
    const style=d.createElement("style");style.textContent="@page{size:A4 portrait;margin:18mm}body{font:14px Arial,sans-serif;color:#172735;margin:24px auto;max-width:760px;padding:12px}h1{font-size:23px;border-bottom:2px solid #a9d2e2;padding-bottom:10px}h2{font-size:16px}dt{font-weight:bold;margin-top:12px}dd{margin:4px 0 10px;overflow-wrap:anywhere;white-space:pre-wrap}table{width:100%;border-collapse:collapse}td,th{border:1px solid #a9d2e2;padding:8px;text-align:left}tr{break-inside:avoid}button{padding:10px}@media print{button{display:none}body{margin:0;padding:0}}";d.head.append(style);
    const add=(tag,value,parent=d.body)=>{const e=d.createElement(tag);e.textContent=value;parent.append(e);return e};
    add("h1","OTDR Report - Calibration Date Correction Record");
    add("p","PROPOSED AMENDMENT | Original report remains unchanged. This record is not a calibration certificate or a new test result.");
    const dl=d.createElement("dl");d.body.append(dl);
    function field(k,v){add("dt",k,dl);add("dd",v,dl)}
    field("Original report",verified.sourceName);
    field("Serial number",verified.id);
    field("Original PDF SHA-256",verified.hash);
    if(verified.coverageNotes.length)field("Report coverage warning",verified.coverageNotes.join("\n"));
    field("Supporting calibration certificate / reference",reference.value.trim());
    field("Reason for correction",reason.value.trim());
    field("Prepared by (user-entered, not authenticated)",reviewer.value.trim());
    field("Record generated (UTC)",new Date().toISOString());
    add("h2","Calibration date amendment");
    const table=d.createElement("table");d.body.append(table);
    const head=d.createElement("tr");table.append(head);
    ["Report page","Recorded date","Proposed corrected date"].forEach(v=>add("th",v,head));
    verified.hits.forEach(h=>{const row=d.createElement("tr");table.append(row);[String(h.pageNo),h.oldDate,newDate].forEach(v=>add("td",v,row))});
    add("p","Approval required from the responsible calibration / QA authority. Attach the original report and verified certificate. The entered date is not independently validated by ProfileForge.");
    add("p","QA approval / signature: __________________________");
    const button=add("button","Print / Save as PDF");button.addEventListener("click",()=>w.print());
    status.textContent="Correction record opened in a new tab. Use Print / Save as PDF.";
  });

  function readGlyphMap(font,lib){
    const {PDFName,PDFRawStream,decodePDFRawStream}=lib;
    const cmap=font?.lookup(PDFName.of("ToUnicode"));
    if(!(cmap instanceof PDFRawStream)||font.get(PDFName.of("Encoding"))!==PDFName.of("Identity-H"))return null;
    const source=new TextDecoder().decode(decodePDFRawStream(cmap).decode());
    const glyphs=new Map();
    for(const [,block] of source.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)){
      for(const [,code,value] of block.matchAll(/<([\da-f]{4})>\s*<([\da-f]{4})>/gi)){
        glyphs.set(parseInt(code,16),String.fromCharCode(parseInt(value,16)));
      }
    }
    for(const [,block] of source.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)){
      for(const [,start,end,value] of block.matchAll(/<([\da-f]{4})>\s*<([\da-f]{4})>\s*<([\da-f]{4})>/gi)){
        const first=parseInt(start,16),last=parseInt(end,16),base=parseInt(value,16);
        for(let code=first;code<=last;code++)glyphs.set(code,String.fromCharCode(base+code-first));
      }
    }
    return glyphs;
  }

  async function buildCorrectedReport(sourceBytes,record,corrected,lib){
    const {PDFDocument,PDFName,PDFArray,PDFRawStream,StandardFonts,decodePDFRawStream}=lib;
    const doc=await PDFDocument.load(sourceBytes,{updateMetadata:false});
    const pages=doc.getPages();
    const note="Calibration date corrected", noteSize=6;
    const noteFont=await doc.embedFont(StandardFonts.Helvetica);
    for(const pageNo of new Set(record.hits.map(hit=>hit.pageNo))){
      const hits=record.hits.filter(hit=>hit.pageNo===pageNo&&hit.oldDate!==corrected);
      if(!hits.length)continue;
      const page=pages[pageNo-1],crop=page.getCropBox();
      if(page.getRotation().angle%360!==0)throw Error("Rotated report pages require manual correction.");
      const contents=page.node.Contents();
      const streams=contents instanceof PDFArray?contents.asArray().map(ref=>doc.context.lookup(ref)):[contents];
      const fonts=page.node.Resources()?.lookup(PDFName.of("Font"));
      const maps=new Map();
      const counts=new Map(hits.map(hit=>[hit,0]));
      let activeFont;
      const updated=streams.map(stream=>{
        if(!(stream instanceof PDFRawStream))throw Error("Unsupported PDF page content.");
        // Latin-1 round trip keeps every byte outside the edited text operator intact.
        const source=Array.from(decodePDFRawStream(stream).decode(),byte=>String.fromCharCode(byte)).join("");
        const operators=/\/([^\s/]+)\s+[\d.]+\s+Tf\b|1\s+0\s+0\s+1\s+(-?[\d.]+)\s+(-?[\d.]+)\s+Tm\s*(\[(?:\s*<[\da-f]+>\s*|\s*-?[\d.]+\s*)+\]\s*TJ|<[\da-f]+>\s*Tj)\b/gi;
        const replacement=source.replace(operators,(operator,fontName,x,y,operand)=>{
          if(fontName){activeFont=fontName;return operator;}
          const hit=hits.find(item=>Math.abs(item.x-Number(x))<0.5&&Math.abs(item.y-Number(y))<0.5);
          if(!hit||!activeFont)return operator;
          if(!maps.has(activeFont))maps.set(activeFont,readGlyphMap(fonts?.lookup(PDFName.of(activeFont)),lib));
          const glyphs=maps.get(activeFont);
          if(!glyphs)return operator;
          const codes=Array.from(operand.matchAll(/<([\da-f]+)>/gi)).flatMap(([,hex])=>hex.match(/.{4}/g)||[]);
          if(codes.map(code=>glyphs.get(parseInt(code,16))||"\0").join("").replace(/\s+/g,"").toUpperCase()!==hit.oldDate.replace(/\s+/g,"").toUpperCase())return operator;
          const encoded=new Map(Array.from(glyphs,([code,char])=>[char,code.toString(16).padStart(4,"0")]));
          let index=0;
          const changed=operand.replace(/<([\da-f]+)>/gi,(_,hex)=>"<"+hex.match(/.{4}/g).map(code=>{
            const previous=glyphs.get(parseInt(code,16));
            if(/\s/.test(previous))return code;
            const digitIndex=index++;
            const next=corrected[digitIndex];
            if(digitIndex>=10||previous===next)return code;
            if(!encoded.has(next))throw Error("The report font lacks a digit needed for the corrected date.");
            return encoded.get(next);
          }).join("")+">");
          counts.set(hit,counts.get(hit)+1);
          return operator.slice(0,-operand.length)+changed;
        });
        return replacement===source?doc.context.getObjectRef(stream):doc.context.register(doc.context.flateStream(Uint8Array.from(replacement,char=>char.charCodeAt(0))));
      });
      if(hits.some(hit=>counts.get(hit)!==1))throw Error("The exact calibration-date text could not be replaced on page "+pageNo+". Use the separate correction record.");
      const signature=hits[0].signature;
      const y=signature+12;
      if(!Number.isFinite(signature)||y+noteSize>crop.y+crop.height)throw Error("The signature area could not be identified on page "+pageNo+".");
      page.node.set(PDFName.of("Contents"),doc.context.obj(updated));
      page.drawText(note,{x:crop.x+(crop.width-noteFont.widthOfTextAtSize(note,noteSize))/2,y,size:noteSize,font:noteFont});
    }
    return doc.save({updateFieldAppearances:false});
  }

  download.addEventListener("click",async()=>{
    validate();if(download.disabled)return;
    const proposed=formatDate(date.value);
    if(verified.hits.every(h=>h.oldDate===proposed)){status.textContent="The proposed date is already recorded. No correction is needed.";return;}
    if(!window.PDFLib){status.textContent="PDF export library unavailable. Reload the page or use the separate correction record.";return;}
    const record=verified;
    busy=true;validate();scan.disabled=true;file.disabled=true;serial.disabled=true;
    status.textContent="Correcting the report locally...";
    try{
      const bytes=await record.source.arrayBuffer();
      const digest=await crypto.subtle.digest("SHA-256",bytes);
      const hash=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,"0")).join("");
      if(hash!==record.hash)throw Error("The source file changed. Scan again.");
      const pdf=await buildCorrectedReport(bytes,record,proposed,window.PDFLib);
      const url=URL.createObjectURL(new Blob([pdf],{type:"application/pdf"}));
      const link=document.createElement("a");
      link.href=url;link.download=record.sourceName.replace(/\.pdf$/i,"")+"-calibration-corrected.pdf";
      document.body.append(link);link.click();link.remove();
      setTimeout(()=>URL.revokeObjectURL(url),30000);
      status.textContent="Corrected report PDF prepared.";
    }catch(e){status.textContent="Unable to export corrected PDF: "+(e.message||"Unknown error");}
    finally{busy=false;scan.disabled=false;file.disabled=false;serial.disabled=false;validate();}
  });

  reset();
})();
