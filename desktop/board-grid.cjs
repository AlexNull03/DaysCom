// Estimate a regular intersection grid in the visible canvas only. Reject
// irregular spacing, ambiguous stones and inconsistent colour counts.
const SIZE=15;
const name=(x,y)=>String.fromCharCode(65+x)+(SIZE-y);

function findLines(score) {
  const peaks=[];
  for (let i=3;i<score.length-3;i++) {
    if (score[i]<.18 || score[i]<Math.max(...score.slice(i-2,i+3))) continue;
    if (peaks.length && i-peaks.at(-1)<4) continue;
    peaks.push(i);
  }
  let best=null;
  for (const a of peaks) {
    if (a>score.length*.19) break;
    for (const b of peaks) {
      if (b<score.length*.81) continue;
      const step=(b-a)/(SIZE-1);
      if (step<12) continue;
      const lines=[];
      for (let i=0;i<SIZE;i++) {
        const expected=a+step*i;
        const pos=peaks.find(k=>Math.abs(k-expected)<=Math.max(2,step*.055));
        if (pos===undefined) break;
        lines.push(pos);
      }
      if (lines.length!==SIZE) continue;
      const confidence=lines.reduce((sum,i)=>sum+score[i],0);
      if (!best || confidence>best.confidence) best={lines,step,confidence};
    }
  }
  return best;
}

function readGrid(bitmap,width,height,rect) {
  const {left,top,size}=rect;
  if (size<220 || size>3200 || left<0 || top<0 || left+size>width || top+size>height ||
      bitmap.length!==width*height*4) return null;
  const luminance=(x,y)=>{
    const k=((top+y)*width+left+x)*4;
    return (bitmap[k]*3+bitmap[k+1]*6+bitmap[k+2])/10;
  };
  const sampleStep=Math.max(1,Math.floor(size/320));
  const radius=Math.max(3,Math.round(size/150));
  function axis(vertical) {
    const scores=new Float32Array(size);
    const sample=vertical?luminance:(i,j)=>luminance(j,i);
    for (let i=radius;i<size-radius;i++) {
      let hits=0;
      for (let j=0;j<size;j+=sampleStep) {
        const v=sample(i,j);
        if (Math.min(sample(i-radius,j),sample(i+radius,j))-v>20) hits++;
      }
      scores[i]=hits*sampleStep/size;
    }
    return findLines(scores);
  }
  const cols=axis(true),rows=axis(false);
  if (!cols || !rows || Math.abs(cols.step-rows.step)>cols.step*.04) return null;
  const backgrounds=[];
  for (const x of cols.lines.slice(0,-1)) {
    for (const y of rows.lines.slice(0,-1)) {
      backgrounds.push(luminance(x+Math.round(cols.step/2),y+Math.round(rows.step/2)));
    }
  }
  backgrounds.sort((a,b)=>a-b);
  const background=backgrounds[Math.floor(backgrounds.length/2)];
  if (background<85 || background>222 || backgrounds[160]-backgrounds[30]>45) return null;
  const black=[],white=[],points={};
  const stoneRadius=cols.step*.255;
  for (let i=0;i<SIZE;i++) {
    for (let j=0;j<SIZE;j++) {
      const x=cols.lines[i],y=rows.lines[j];
      const values=[];
      for (let k=0;k<12;k++) {
        const angle=(k+.5)*Math.PI/6;
        const xx=Math.round(x+Math.cos(angle)*stoneRadius);
        const yy=Math.round(y+Math.sin(angle)*stoneRadius);
        if (xx<0 || yy<0 || xx>=size || yy>=size) return null;
        values.push(luminance(xx,yy));
      }
      values.sort((a,b)=>a-b);
      const cell=name(i,j);
      if (values[8]<background-52) black.push(cell);
      else if (values[3]>background+23) white.push(cell);
      else if (Math.abs(values[6]-background)>25) return null;
      points[cell]={x:left+x,y:top+y};
    }
  }
  if (black.length<white.length || black.length>white.length+1) return null;
  return {black,white,points,next:black.length===white.length?'black':'white'};
}

module.exports={readGrid};
