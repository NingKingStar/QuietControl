// Test-only. Encode the iteration as ten equal-width text glyphs. The prefix
// on the same row is the reference, so no font, DPI or theme is hardcoded.
import assert from 'node:assert/strict';
import {pixels} from './png-row.mjs';

const prefix='18181188', suffix='8811';
const bits=n=>n.toString(2).padStart(10,'0').replaceAll('1','8').replaceAll('0','1');
export function roundText(n){
    assert(Number.isInteger(n)&&n>=1&&n<=1023);
    return prefix+bits(n)+suffix+' 隔离轮次 '+n;
}
function distance(a,b){
    let score=0;
    for(let i=0;i<a.length;i++)score+=Math.abs(a[i]-b[i]);
    return score;
}
export function verifyFormSize(size){
    assert(Array.isArray(size)&&size.length===2&&size.every(Number.isSafeInteger)
        &&Math.abs(size[0]-600)<=1&&Math.abs(size[1]-240)<=1,'unexpected project form client size');
}
export function verifyProjectImage(png,round,size=[600,240]){
    // Only the independent UIA read may report a rounded client edge. Never
    // infer the expected size from the image being checked.
    verifyFormSize(size);
    const read=pixels(png,...size);
    const pixel=(x,y)=>{
        const color=read(x,y);
        assert(color.length===3 || color[3]===255,'transparent marker');
        return color;
    };
    // A standalone capture has no write phase. Check the button/text area
    // against its surroundings without claiming it identifies a round.
    if(round===null){
        const colors=new Set();
        for(let x=15;x<144;x+=2)for(let y=104;y<138;y+=2)
            colors.add(pixel(x,y).subarray(0,3).toString('hex'));
        assert(colors.size>=2,'blank button region');
        return;
    }
    const columns=[];
    for(let x=0;x<565;x++){
        const column=[];
        for(let y=67;y<88;y++){
            const p=pixel(x,y);
            column.push(Math.round((p[0]+p[1]+p[2])/3));
        }
        columns.push(column);
    }
    // Find a complete marker independently of the expected sequence number.
    const decoded=new Set();
    for(let width=4;width<=24;width++)for(let left=11;left<=22;left++){
        const cell=i=>columns.slice(left+width*i,left+width*(i+1)).flat();
        const one=cell(0),eight=cell(1),gap=distance(one,eight);
        if(gap<1200)continue;
        let glyphs='';
        for(let i=0;i<prefix.length+10+suffix.length;i++){
            const current=cell(i),a=distance(current,one),b=distance(current,eight);
            if(Math.min(a,b)>gap*0.32 || Math.abs(a-b)<gap*0.5)break;
            glyphs+=a<b?'1':'8';
            if(i<prefix.length && glyphs[i]!==prefix[i])break;
        }
        if(glyphs.length===prefix.length+10+suffix.length && glyphs.endsWith(suffix))
            decoded.add(glyphs.slice(prefix.length,-suffix.length));
    }
    assert.deepEqual([...decoded],[bits(round)],'missing, ambiguous or stale round marker');
}
