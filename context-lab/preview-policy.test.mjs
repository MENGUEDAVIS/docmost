import test from 'node:test';
import assert from 'node:assert/strict';
import {suggestDescription} from './preview-policy.mjs';

const url = 'https://docmost.com/';
const title = 'Enterprise-ready Wiki for Teams | Docmost';
const base = {url, title};
const action = {kind:'request-description', confirmedUrl:url};
const policy = {enabled:true, previewsDisabled:false, hasServerKey:true,
  authenticated:true, editable:true, approvedPages:new Set([url])};
const result = {url, title, description:'  A wiki for teams.  ', image:'unused'};
const deps = {isAllowedPublicPage:async () => true, stillSelected:() => true,
  readMetadata:async () => result};
async function noSend(card=base, request=action, flags={}, overrides={}) {
  let calls = 0;
  const suggestion = await suggestDescription(card, request, {...policy,...flags},
    {...deps,...overrides,readMetadata:async () => { calls++; return result; }});
  assert.equal(calls, 0);
  assert.equal(suggestion, undefined);
}
test('suggest only the missing field, without modifying the original card', async () => {
  const card = Object.freeze({...base,icon:'native'});
  const calls = [];
  const value = await suggestDescription(card,action,policy,{...deps,
    readMetadata:async (...args) => {calls.push(args); return result;}});
  assert.deepEqual(calls,[[url]]);
  assert.deepEqual(value,{description:'A wiki for teams.'});
});
test('ordinary actions and stale confirmation send nothing', async () => {
  for (const kind of ['paste','refresh','open','edit','restore','save','sync']) {
    await noSend(base,{...action, kind});
  }
  await noSend(base,{...action,confirmedUrl:'https://docmost.com/docs'});
  await noSend({...base,description:'Existing text'});
  await noSend({...base,title:''});
  await noSend(null);
});
test('configuration, session, edit rights and outbound decision fail closed', async () => {
  for (const flag of ['enabled','hasServerKey','authenticated','editable']) {
    await noSend(base,action,{[flag]:false});
  }
  for (const previewsDisabled of [true,undefined]) await noSend(base,action,{previewsDisabled});
  await noSend(base,action,{approvedPages:new Set()});
  for (const verdict of [false,undefined]) await noSend(base,action,{},
    {isAllowedPublicPage:async () => verdict});
  await noSend(base,action,{},{isAllowedPublicPage:async () => {throw Error('unavailable')}});
  await noSend(base,action,{},{stillSelected:() => false});
});
test('avoid disclosing sensitive, noncanonical or local URLs',async () => {
  for (const candidate of ['http://docmost.com/',url+'?channel=docs',url+'#docs',
    'https://localhost/','https://127.0.0.1/','https://[::1]/','https://team.internal/',
    'https://user@docmost.com/','https://docmost.com:8443/',url+'%20',url+' ','invalid']) {
    await noSend({...base,url:candidate},{...action,confirmedUrl:candidate},
      {approvedPages:new Set([candidate])});
  }
});
test('ignore redirects, mismatches, oversized text, markup and malformed responses',async () => {
  for (const data of [null,{}, {...result,url:url+'redirect'}, {...result,title:'Sign in'},
    ...[null,3,'  ','x'.repeat(501),'<span>text</span>','a\u202eb'].map(description =>
      ({...result,description}))]) {
    assert.equal(await suggestDescription(base,action,policy,{...deps,
      readMetadata:async () => data}),undefined);
  }
});
test('a provider failure never changes the card or throws externally',async () => {
  assert.equal(await suggestDescription(base,action,policy,{...deps,
    readMetadata:async () => {throw Error('provider timeout')}}),undefined);
});
test('ignore stale replies after a concurrent change to selection or description',async () => {
  let selected = true;
  assert.equal(await suggestDescription(base,action,policy,{...deps,
    stillSelected:() => selected,readMetadata:async () => {selected=false;return result}}),undefined);
  const card = {...base};
  assert.equal(await suggestDescription(card,action,policy,{...deps,readMetadata:async () => {
    card.description='Written by a collaborator'; return result;
  }}),undefined);
  assert.equal(card.description,'Written by a collaborator');
});
test('accept a bare origin returned for an approved root page only',async () => {
  assert.deepEqual(await suggestDescription(base,action,policy,{...deps,
    readMetadata:async () => ({...result,url:'https://docmost.com'})}),
    {description:'A wiki for teams.'});
});
test('do not send a stale page if it changed during the public-page check', async () => {
  const card = {...base};
  await noSend(card,action,{},{isAllowedPublicPage:async () => {
    card.url += 'different'; return true;
  }});
});
