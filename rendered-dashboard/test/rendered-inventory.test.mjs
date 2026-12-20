import assert from 'node:assert/strict';
import test from 'node:test';
import {parseRenderedInventory} from '../rendered-inventory.mjs';
const now=new Date(2026,11,19,20,31,3).getTime();
const I={editable:true,open:false,selected:3,slots:Array(46).fill(null)};I.slots[39]={id:'minecraft:netherite_axe',name:'Fixture Axe',count:1,private:'discard'};
const record=(at,head='STDOUT',connected=true)=>`[${at}] [Render thread/INFO]: [${head}]: HMC_RADAR_V1 ${JSON.stringify({connected,inventory:I})}`;
test('only current companion inventory is shown and it can never be edited',()=>{
 const x=parseRenderedInventory(record('20:31:00'),now);
 assert.equal(x.editable,false);assert.equal(x.slots.length,46);assert.deepEqual(x.slots[39],{id:'minecraft:netherite_axe',name:'Fixture Axe',count:1});
 assert.equal(parseRenderedInventory(record('20:30:50'),now),null);
 assert.equal(parseRenderedInventory(record('20:31:00','CHAT'),now),null);
 assert.equal(parseRenderedInventory(record('20:31:00')+'\n'+record('20:31:02','STDOUT',false),now),null);
});
