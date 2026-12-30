import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, symlink, access, copyFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { parseMutationReport } from '../src/lib/quality-lab/reports.ts';

const vendor=process.env.QUALITY_LAB_PEST_VENDOR,extension=process.env.QUALITY_LAB_XDEBUG_EXTENSION;
if(!vendor||!extension){if(process.env.QUALITY_LAB_REQUIRE_PEST==='1')throw Error('QUALITY_LAB_PEST_VENDOR and QUALITY_LAB_XDEBUG_EXTENSION are required');console.log('Real Pest mutation regression skipped: configure installed Pest vendor + coverage extension to execute it.');process.exit(0);}
await access(join(vendor,'bin/pest'));await access(extension);const directory=await mkdtemp(join(tmpdir(),'testimprint-quality-pest-'));
try{await mkdir(join(directory,'src'));await mkdir(join(directory,'tests'));await mkdir(join(directory,'ini'));await mkdir(join(directory,'vendor','pestphp','pest','bin'),{recursive:true});await mkdir(join(directory,'vendor','bin'));await copyFile(join(vendor,'pest-plugins.json'),join(directory,'vendor','pest-plugins.json'));await symlink(join(resolve(vendor),'autoload.php'),join(directory,'vendor','autoload.php'));await copyFile(join(vendor,'pestphp','pest','bin','pest'),join(directory,'vendor','pestphp','pest','bin','pest'));const report=join(directory,'mutation.json');
await writeFile(join(directory,'composer.json'),JSON.stringify({name:'testimprint/mutation-fixture',autoload:{'psr-4':{'QualityFixture\\':'src/'}}}));
await writeFile(join(directory,'ini','coverage.ini'),'zend_extension="'+extension+'"\nxdebug.mode=coverage\n');
await writeFile(join(directory,'src','Price.php'),'<?php\nnamespace QualityFixture;\nfinal class Price {\n public static function discount(float $price, float $percentage): float {\n return $price * (1 - $percentage / 100);\n }\n}\n');
await writeFile(join(directory,'tests','Pest.php'),'<?php\nspl_autoload_register(static function ($class) { if ($class === "QualityFixture\\\\Price") require_once realpath(__DIR__."/../src/Price.php"); });\nrequire_once '+JSON.stringify(resolve('src/lib/quality-lab/pest-reporter.php'))+';\n');
await writeFile(join(directory,'tests','PriceTest.php'),'<?php\ncovers(\\QualityFixture\\Price::class);\nit("applies discounts", function () { expect(\\QualityFixture\\Price::discount(100,20))->toBe(80.0); expect(\\QualityFixture\\Price::discount(50,0))->toBe(50.0); });\n');
await writeFile(join(directory,'phpunit.xml'),'<phpunit bootstrap="vendor/autoload.php"><testsuites><testsuite name="fixture"><directory>tests</directory></testsuite></testsuites><source><include><directory>src</directory></include></source></phpunit>');
// Add to PHP's scan path instead of replacing it: an empty entry is the built-in
// directory, where distributions load required extensions such as DOM.
const iniScan=(process.env.PHP_INI_SCAN_DIR??'')+delimiter+join(directory,'ini');
const result=spawnSync(process.env.QUALITY_LAB_PHP||'php',['-d','zend_extension='+extension,'-d','xdebug.mode=coverage','vendor/pestphp/pest/bin/pest','--mutate','--no-cache','--min=0'],{cwd:directory,env:{...process.env,PHP_INI_SCAN_DIR:iniScan,XDEBUG_MODE:'coverage',TESTIMPRINT_MUTATION_REPORT:report},encoding:'utf8',timeout:120000,maxBuffer:2*1024*1024});assert.equal(result.status,0,result.stderr+'\n'+result.stdout);const json=JSON.parse(await readFile(report,'utf8'));const parsed=parseMutationReport('pest',json,0);assert(parsed.mutants.length>0);assert(parsed.counts.Killed>0,JSON.stringify(parsed.counts)+'\n'+result.stdout);assert.equal(parsed.counts.Pending,0);assert(parsed.gate.passed);console.log('Real Pest mutation adapter passed: '+parsed.mutants.length+' actual source mutants, '+parsed.counts.Killed+' killed, completed event report parsed; temporary Xdebug configuration only.');
}finally{await rm(directory,{recursive:true,force:true});}
