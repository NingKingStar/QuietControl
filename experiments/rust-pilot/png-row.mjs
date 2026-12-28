import assert from 'node:assert/strict';
import {inflateSync} from 'node:zlib';

// Only for test fixtures of known size. Undo the PNG filters through the
// requested row, keeping the previous row's upper-left pixel for Paeth.
export function pngRow(png,width,height,line) {
  assert(Buffer.isBuffer(png) && line>=0 && line<height);
  assert.equal(png.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
  assert.equal(png.toString('ascii',12,16),'IHDR');
  assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20)],[width,height]);
  const channels=png[25]===2?3:png[25]===6?4:0;
  assert(channels && png[24]===8 && png[28]===0,'Expected RGB or RGBA 8-bit PNG');
  const pieces=[];
  for(let i=8;i+12<=png.length;){
    const size=png.readUInt32BE(i);
    assert(i+12+size<=png.length);
    if(png.toString('ascii',i+4,i+8)==='IDAT') pieces.push(png.subarray(i+8,i+8+size));
    i+=12+size;
  }
  const stride=width*channels;
  const raw=inflateSync(Buffer.concat(pieces),{maxOutputLength:height*(stride+1)});
  assert.equal(raw.length,height*(stride+1));
  const row=Buffer.alloc(stride);
  for(let y=0;y<=line;y++){
    let i=y*(stride+1),upperLeft=Buffer.alloc(channels);
    const f=raw[i++];
    assert(f<=4);
    for(let x=0;x<stride;x++){
      const a=x<channels?0:row[x-channels],b=row[x],c=upperLeft[x%channels];
      upperLeft[x%channels]=b;
      const pa=Math.abs(b-c),pb=Math.abs(a-c),pc=Math.abs(a+b-2*c);
      const p=pa<=pb && pa<=pc?a:pb<=pc?b:c;
      row[x]=raw[i++]+[0,a,b,(a+b)>>1,p][f];
    }
  }
  return (x,rgb)=>rgb.every((v,k)=>Math.abs(row[x*channels+k]-v)<15);
}
