import assert from 'node:assert/strict';
import {crc32,inflateSync} from 'node:zlib';

// Only for known-size test fixtures. Validate the whole PNG, including IEND,
// before trusting pixels; a truncated file can still contain decodable rows.
export function pixels(png,width,height){
  assert(Buffer.isBuffer(png));
  assert(Number.isInteger(width)&&Number.isInteger(height)&&width>0&&height>0&&width*height<=4_000_000);
  assert.equal(png.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
  assert.equal(png.readUInt32BE(8),13);
  assert.equal(png.toString('latin1',12,16),'IHDR');
  assert.deepEqual([png.readUInt32BE(16),png.readUInt32BE(20)],[width,height]);
  const channels=png[25]===2?3:png[25]===6?4:0;
  assert(channels && png[24]===8 && !png[26] && !png[27] && !png[28],'Expected RGB or RGBA 8-bit PNG');
  const pieces=[];
  let end=false;
  for(let i=8;i+12<=png.length;){
    const size=png.readUInt32BE(i);
    assert(i+12+size<=png.length,'truncated PNG chunk');
    const kind=png.toString('latin1',i+4,i+8);
    assert.equal(crc32(png.subarray(i+4,i+8+size)),png.readUInt32BE(i+8+size),'invalid PNG CRC');
    if(kind==='IHDR')assert.equal(i,8);
    if(kind==='IDAT')pieces.push(png.subarray(i+8,i+8+size));
    i+=12+size;
    if(kind==='IEND'){
      assert(size===0 && i===png.length);
      end=true;
      break;
    }
  }
  assert(end&&pieces.length,'missing PNG data or IEND');
  const stride=width*channels;
  const raw=inflateSync(Buffer.concat(pieces),{maxOutputLength:height*(stride+1)});
  assert.equal(raw.length,height*(stride+1));
  for(let y=0;y<height;y++){
    const row=y*(stride+1)+1,f=raw[row-1];
    assert(f<=4);
    if(f===0)continue;
    for(let x=0;x<stride;x++){
      const i=row+x;
      const a=x<channels?0:raw[i-channels],b=y?raw[i-stride-1]:0;
      const c=(x<channels||!y)?0:raw[i-stride-1-channels];
      const pa=Math.abs(b-c),pb=Math.abs(a-c),pc=Math.abs(a+b-2*c);
      const p=pa<=pb && pa<=pc?a:pb<=pc?b:c;
      raw[i]+=f===1?a:f===2?b:f===3?(a+b)>>1:p;
    }
  }
  return (x,y)=>{
    assert(Number.isInteger(x)&&x>=0&&x<width&&Number.isInteger(y)&&y>=0&&y<height);
    const pos=y*(stride+1)+1+x*channels;
    return raw.subarray(pos,pos+channels);
  };
}
export function pngRow(png,width,height,line){
  const pixel=pixels(png,width,height);
  return (x,rgb)=>{
    const at=pixel(x,line);
    return (at.length===3||at[3]===255) && rgb.every((v,k)=>Math.abs(at[k]-v)<15);
  };
}
