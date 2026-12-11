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
          candidates.push(d[1]+"-"+d[2]+"-"+d[3]+" (UTC)");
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
        for(const oldDate of result.matches)hits.push({pageNo,oldDate});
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

  // Export a derivative report, preserving original page content, not replacing
  // the recorded calibration field or making a new signed test report.
  function wrapAuditLine(text,font,size,maxWidth){
    const clean=String(text).replace(/\s+/g," ").trim();
    const lines=[];
    let line="";
    for(const word of clean.split(" ")){
      let next=line?line+" "+word:word;
      if(font.widthOfTextAtSize(next,size)<=maxWidth){line=next;continue;}
      if(line){lines.push(line);line="";}
      for(const char of word){
        if(line&&font.widthOfTextAtSize(line+char,size)>maxWidth){lines.push(line);line="";}
        line+=char;
      }
    }
    if(line)lines.push(line);
    return lines;
  }

  async function buildAnnotatedReport(sourceBytes,record,proposed,details,lib){
    const {PDFDocument,StandardFonts,rgb}=lib;
    const sourceDoc=await PDFDocument.load(sourceBytes);
    const result=await PDFDocument.create();
    result.setTitle("OTDR report - proposed calibration correction");
    result.setSubject("Derived QA review copy. Original recorded calibration date retained.");
    result.setCreator("ProfileForge");
    const regular=await result.embedFont(StandardFonts.Helvetica);
    const bold=await result.embedFont(StandardFonts.HelveticaBold);
    const pages=sourceDoc.getPages();
    if(pages.length>100||record.hits.some(h=>h.pageNo<1||h.pageNo>pages.length))throw Error("Unexpected report page count.");
    for(let index=0;index<pages.length;index++){
      const src=pages[index], media=src.getMediaBox(), crop=src.getCropBox();
      if(src.getRotation().angle%360!==0||Math.abs(media.x-crop.x)>.01||Math.abs(media.y-crop.y)>.01||Math.abs(media.width-crop.width)>.01||Math.abs(media.height-crop.height)>.01){
        throw Error("Rotated or cropped pages require manual QA review. Use the separate correction record instead.");
      }
      if(media.width<250||media.width>2500||media.height<250||media.height>2500)throw Error("Unsupported page size.");
      const hits=record.hits.filter(h=>h.pageNo===index+1);
      const heading="PROPOSED CALIBRATION AMENDMENT - QA APPROVAL REQUIRED";
      const values=hits.length?hits.map(h=>"Calibration date corrected (proposed): "+h.oldDate+" -> "+proposed+" | Serial: "+record.id):["No calibration change proposed on this source page."];
      const raw=[...values,"Certificate reference: "+details.reference,"Prepared by: "+details.reviewer+" | Generated (UTC): "+details.created,"Reason: "+details.reason,
        ...record.coverageNotes,"Source SHA-256: "+record.hash,
        "Original recorded date and signature image retained as source evidence only; re-approval and re-signing required."];
      const maxWidth=media.width-24;
      const lines=[...wrapAuditLine(heading,bold,10,maxWidth).map(t=>({t,font:bold,size:10})),...raw.flatMap(t=>wrapAuditLine(t,regular,9,maxWidth).map(t=>({t,font:regular,size:9})))];
      const band=20+lines.length*13;
      if(band>media.height*.6)throw Error("Correction note is too long for this report. Use the separate correction record.");
      const embedded=await result.embedPage(src,{left:media.x,bottom:media.y,right:media.x+media.width,top:media.y+media.height});
      const page=result.addPage([media.width,media.height+band]);
      page.drawPage(embedded,{x:0,y:band,width:media.width,height:media.height});
      page.drawLine({start:{x:12,y:band-5},end:{x:media.width-12,y:band-5},thickness:.8,color:rgb(.36,.52,.62)});
      let y=band-17;
      for(const {t,font,size} of lines){
        page.drawText(t,{x:12,y,size,font,color:rgb(.09,.15,.22)});
        y-=13;
      }
    }
    return result.save();
  }

  download.addEventListener("click",async()=>{
    validate();if(download.disabled)return;
    const proposed=formatDate(date.value);
    if(verified.hits.every(h=>h.oldDate===proposed)){status.textContent="The proposed date is already recorded. No correction is needed.";return;}
    if(!window.PDFLib){status.textContent="PDF export library unavailable. Reload the page or use the separate correction record.";return;}
    const record=verified;
    const details={reference:reference.value.trim(),reason:reason.value.trim(),reviewer:reviewer.value.trim(),created:new Date().toISOString()};
    busy=true;validate();scan.disabled=true;file.disabled=true;serial.disabled=true;
    status.textContent="Preparing the annotated report locally...";
    try{
      const bytes=await record.source.arrayBuffer();
      const digest=await crypto.subtle.digest("SHA-256",bytes);
      const hash=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,"0")).join("");
      if(hash!==record.hash)throw Error("The source file changed. Scan again.");
      const pdf=await buildAnnotatedReport(bytes,record,proposed,details,window.PDFLib);
      const url=URL.createObjectURL(new Blob([pdf],{type:"application/pdf"}));
      const link=document.createElement("a");
      link.href=url;link.download=record.sourceName.replace(/\.pdf$/i,"")+"-QA-review.pdf";
      document.body.append(link);link.click();link.remove();
      setTimeout(()=>URL.revokeObjectURL(url),30000);
      status.textContent="Annotated QA review PDF prepared. The original recorded calibration field is unchanged.";
    }catch(e){status.textContent="Unable to export annotated PDF: "+(e.message||"Unknown error");}
    finally{busy=false;scan.disabled=false;file.disabled=false;serial.disabled=false;validate();}
  });

  reset();
})();
