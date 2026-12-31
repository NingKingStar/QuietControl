// The offline demo renders its receipt in #087053. Verify this part of the
// image independently from the text returned by web_inspect.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {pixels} from './png-row.mjs';

export function demoFrame(png){
    const pixel=pixels(png,1024,768);
    const near=(p,color,tolerance)=> (p.length===3||p[3]===255)&&
        color.every((value,k)=>Math.abs(p[k]-value)<tolerance);
    assert(near(pixel(20,165),[237,243,250],15)&&near(pixel(100,165),[255,255,255],15));
    const positions=[];
    let right=0;
    for(let y=180;y<490;y++)for(let x=96;x<700;x++){
        if(near(pixel(x,y),[8,112,83],25)){
            positions.push(y*1024+x);
            right=Math.max(right,x);
        }
    }
    assert(positions.length>10,'offline receipt absent from the image');
    const key=createHash('sha256').update(JSON.stringify(positions)).digest('hex');
    return {right,key};
}
export function verifyReceipt(before,after,seen){
    assert(after.right>before.right+30,'offline receipt was not updated in the image');
    assert(!seen.has(after.key),'a prior receipt image was reused');
    seen.add(after.key);
}
