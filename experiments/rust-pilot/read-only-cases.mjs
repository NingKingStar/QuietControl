import assert from 'node:assert/strict';
import {setTimeout as wait} from 'node:timers/promises';

// A new observation precedes every request. Explicit refusals must occur
// before dispatch, and the independent fixture must see no input afterwards.
export async function checkReadOnly({call,inspect,capture,check,window,x,y,reason,noInput}){
    for(const [action,options] of [['click',{}],['type',{text:'probe'}],['drag',{endX:x+10,endY:y+10}]]){
        for(const before of ['inspect','capture','plan']){
            let view;
            if(before==='capture')await capture();
            else{
                const observed=await inspect();
                assert.equal(observed.interaction.next,'observeOnly');
                view=observed.view;
            }
            noInput();
            await check();
            const step={x,y,action,...options,...(action==='type'?{}:{expectName:'changed'})};
            const result=before==='plan'?
                await call('desktop_plan',{window,view,steps:[step]},true):
                await call('desktop_'+action,{window,x,y,...options},true);
            assert(result.uncertain,'unexpected dispatch '+action+' after '+before);
            const detail=JSON.parse(result.error);
            assert.equal(detail.dispatched,false);
            assert.equal(detail.phase,'preflight');
            assert.match(detail.readbackError,reason);
            await wait(100);
            noInput();
        }
    }
}
