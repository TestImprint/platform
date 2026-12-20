import assert from 'node:assert/strict';
import {createCaptureApp,captureGuide} from './capture-support.mjs';

// Only the shared helper's disposable database is seeded. No provider verification,
// connector diagnostics, Appium sessions, uploads or hardware commands are invoked.
const session=await createCaptureApp({key:'devices'});
try{
  const{prisma,page,origin,user,workspace}=session;
  const{encryptSecret}=await import('../../src/server/secret-crypto.ts');
  const provider=await prisma.labRecord.create({data:{workspaceId:workspace.id,createdById:user.id,kind:'browser-cloud.provider',name:'Demo BrowserStack account',status:'unverified',data:JSON.stringify({provider:'browserstack',hasCredentials:true,encryptedConfig:encryptSecret(JSON.stringify({username:'demo-placeholder-user',accessKey:'demo-not-a-valid-access-key'}))})}});
  const location=await prisma.privateLocation.create({data:{workspaceId:workspace.id,userId:user.id,name:'Demo Mac runner',enrollmentTokenHash:'docs-devices-unused-enrollment',status:'offline',capabilities:JSON.stringify({mobileEnabled:false})}});
  const appium=await prisma.mobileProvider.create({data:{workspaceId:workspace.id,privateLocationId:location.id,name:'Demo Appium configuration',provider:'appium',enabled:false,config:JSON.stringify({serverUrl:'http://127.0.0.1:4723'})}});
  const device=await prisma.mobileDevice.create({data:{workspaceId:workspace.id,privateLocationId:location.id,providerId:appium.id,name:'Demo iPhone · not connected',platform:'ios',kind:'physical',driver:'appium',browserName:'Safari',capabilities:JSON.stringify({web:true,native:true,browsers:['Safari']}),status:'offline',enabled:true}});
  await page.setViewportSize({width:1440,height:1180});
  await page.goto(origin+'/dashboard/platform?tab=cloud');
  const cloudHeading=page.getByRole('heading',{name:'BrowserStack cloud',exact:true});await cloudHeading.waitFor();
  const cloud=cloudHeading.locator('xpath=ancestor::section[1]');
  const account=cloud.getByRole('article').filter({has:page.getByRole('heading',{name:provider.name,exact:true})});
  await account.getByText('unverified',{exact:true}).waitFor();
  assert.equal(await page.getByLabel('BrowserStack username',{exact:true}).inputValue(),'');
  assert.equal(await page.getByLabel('BrowserStack access key',{exact:true}).inputValue(),'');
  await cloud.scrollIntoViewIfNeeded();
  await captureGuide(page,{file:'browserstack-setup.png',target:cloud,callouts:[
    {number:1,position:'top-right',offset:[4,-6],locator:cloud.getByRole('tab',{name:/^providers$/i})},
    {number:2,position:'top-right',offset:[30,-10],locator:account.getByText('unverified',{exact:true})},
    {number:3,position:'top-right',offset:[6,-6],locator:cloud.getByRole('heading',{name:'Connect an account',exact:true})},
    {number:4,position:'top-right',offset:[6,-6],locator:account.getByRole('button',{name:'Verify BrowserStack',exact:true})},
   ]});
  await page.goto(origin+'/dashboard/device-lab');
  await page.getByRole('navigation',{name:'Device Lab sections',exact:true}).getByRole('button',{name:'Setup wizard',exact:true}).click();
  const setupHeading=page.getByRole('heading',{name:'Connect a device with evidence',exact:true});await setupHeading.waitFor();
  await page.getByLabel('Setup platform',{exact:true}).selectOption('ios');
  await page.getByLabel('Diagnostic private runner',{exact:true}).selectOption(location.id);
  await page.getByLabel('Diagnostic Appium provider',{exact:true}).selectOption(appium.id);
  const setup=setupHeading.locator('xpath=ancestor::section[1]');
  const deviceCard=setup.locator('div').filter({has:page.getByText(device.name,{exact:true})}).filter({has:page.getByRole('button',{name:'Open Live Studio →',exact:true})}).last();
  const studio=deviceCard.getByRole('button',{name:'Open Live Studio →',exact:true});
  assert.equal(await studio.isDisabled(),true);
  await setup.getByText("No device session has been verified yet.",{exact:false}).waitFor();
  await setup.scrollIntoViewIfNeeded();
  await captureGuide(page,{file:'device-setup.png',target:setup,callouts:[
    {number:1,position:'top-right',offset:[4,-6],locator:setup.getByLabel('Setup platform',{exact:true})},
    {number:2,position:'top-right',offset:[8,-6],locator:setup.getByLabel('Diagnostic private runner',{exact:true})},
    {number:3,position:'top-right',offset:[6,-6],locator:setup.getByRole('button',{name:'App builds',exact:true})},
    {number:4,position:'top-right',offset:[6,-6],locator:setup.getByRole('heading',{name:'Connector diagnosis',exact:true})},
    {number:5,position:'top-right',offset:[6,-6],locator:studio},
   ]});
  assert.equal(await prisma.deviceSession.count({where:{workspaceId:workspace.id}}),0);
  assert.equal(await prisma.deviceSetupReport.count({where:{workspaceId:workspace.id}}),0);
  assert.equal(await prisma.run.count({where:{workspaceId:workspace.id}}),0);
  console.log('Captured honest demo setup screens: browserstack-setup.png, device-setup.png; no external provider/hardware calls.');
}finally{await session.cleanup();}
