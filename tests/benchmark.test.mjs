import test from 'node:test';
import assert from 'node:assert/strict';
import { MetricHistogram, benchmarkScenarios, createBenchmarkController } from '../web/benchmark.js';

test('frame histograms remain bounded and report uncapped stalls', () => {
  const metric=new MetricHistogram(.1,1000);
  for(let index=0;index<100000;index++)metric.add(index%100===0?1700:16.6667);
  assert.equal(metric.bins.length,10001);
  assert.equal(metric.count,100000);
  assert.equal(metric.summary().max,1700);
  assert.ok(metric.summary().mean>30);
  assert.ok(Math.abs(metric.summary().p50-16.6667)<.1);
  assert.ok(Math.abs(metric.summary().p95-16.6667)<.1);
  const overloaded=new MetricHistogram(.1,1000);
  for(let index=0;index<10;index++)overloaded.add(1700);
  assert.equal(overloaded.summary().p95,1700,'overflow stalls are never reported as the histogram ceiling');
});

test('full benchmark suite covers populations, histories, memory, crowding, churn and acceleration', () => {
  const suite=benchmarkScenarios('full');
  for(const count of [30,150,300])assert.ok(suite.some(s=>s.count===count));
  assert.ok(suite.some(s=>s.tailPoints===180));
  assert.ok(suite.some(s=>s.mindmap));
  assert.ok(suite.some(s=>s.scenario==='crowded'));
  assert.ok(suite.some(s=>s.scenario==='churn'));
  for(const speed of [1,5,20])assert.ok(suite.some(s=>s.speed===speed));
  assert.ok(suite.some(s=>s.physics===false));
});

test('benchmark samples primary-loop timings and restores ephemeral settings and controls', async () => {
  const original={tailLength:28,maxTailLength:180,tailPerMeal:12,maxMemory:240,birthChance:.8,reproductionCooldown:5,qualityMode:'high'};
  let settings={...original},state={speed:5,paused:true,physicsEnabled:true};
  const sim={cells:[],corpses:[],contacts:new Set(),time:0,random:Math.random,settings,diagnostics:{solverPasses:0},reset(){this.cells=[];this.corpses=[];this.time=0;},addCell(spec){const cell={...spec,id:this.cells.length+1,eaten:0,tail:[],memory:[]};this.cells.push(cell);return cell;}};
  const adapter={simulation:sim,renderer:{diagnostics:{drawCalls:30}},getSettings:()=>settings,setSettings:value=>{settings={...value};sim.settings=settings;},getState:()=>state,setState:value=>{state={...value};},invalidate(){},getViewport:()=>({width:1000,height:700,dpr:1}),getQuality:()=>({mode:settings.qualityMode,profile:'high',changes:[]})};
  const controller=createBenchmarkController(adapter);
  const originalRandom=sim.random;
  const interval=setInterval(()=>{sim.time+=5/60;controller.recordFrame({timestamp:performance.now(),simulationMs:.5,renderSubmissionMs:1.5});},16);
  try{
    const result=await controller.run({scenario:{count:30,speed:1,mindmap:true},warmupMs:0,sampleMs:150});
    assert.equal(result.ok,true);
    assert.equal(result.schemaVersion,2);
    assert.equal(result.playbackMapping.normalSceneSecondsPerWallSecond,5);
    assert.deepEqual(result.playbackMapping.slowSceneRates,[1,2,3,4]);
    assert.match(result.playbackMapping.achievedSceneRateUnits,/Scene seconds per wall second/);
    assert.equal(result.results[0].actualCells,30);
    assert.equal(result.results[0].requestedSceneRate,5);
    assert.ok(result.results[0].achievedSceneRate>result.results[0].achievedSpeed,'the normalized label is distinct from the raw scene clock');
    assert.ok(result.results[0].frames>3);
    assert.ok(result.results[0].simulationMs.mean>=.5-1e-6);
    assert.ok(result.results[0].renderSubmissionMs.mean>=1.5-1e-6);
    assert.equal(result.results[0].fps,result.results[0].frames*1000/result.results[0].elapsedMs,'FPS counts the whole sample including time without callbacks');
    assert.deepEqual(settings,original);
    assert.deepEqual(state,{speed:5,paused:true,physicsEnabled:true});
    assert.equal(sim.random,originalRandom);
    assert.equal(controller.active,false);
    assert.equal(controller.forceFrames,false);
  }finally{clearInterval(interval);}
});

test('a fast drawing loop cannot falsely pass with missing cells, paused physics or stopped scene time', async () => {
  let settings={tailLength:28,maxTailLength:180,tailPerMeal:12,maxMemory:240,birthChance:.8,reproductionCooldown:5,qualityMode:'auto'};
  let state={speed:1,paused:false,physicsEnabled:true},advance=true,advanceSeconds=1/60;
  const sim={cells:[],corpses:[],contacts:new Set(),time:0,random:Math.random,settings,diagnostics:{lastSolverPasses:3},reset(){this.cells=[];this.corpses=[];this.time=0;},addCell(spec){if(this.cells.length>=29)return null;const cell={...spec,id:this.cells.length+1,eaten:0,tail:[],memory:[]};this.cells.push(cell);return cell;}};
  const controller=createBenchmarkController({simulation:sim,renderer:{diagnostics:{}},getSettings:()=>settings,setSettings:value=>{settings={...value};sim.settings=settings;},getState:()=>state,setState:value=>{state={...value};},invalidate(){},getViewport:()=>({width:1000,height:700,dpr:1}),getQuality:()=>({mode:'auto',profile:'high',changes:[]})});
  const interval=setInterval(()=>{if(advance)sim.time+=advanceSeconds;controller.recordFrame({timestamp:performance.now(),simulationMs:.1,renderSubmissionMs:.2,sceneAdvance:advance?advanceSeconds:0,wallMs:16});},16);
  try{
    const missing=await controller.run({scenario:{count:30},warmupMs:0,sampleMs:150});
    assert.equal(missing.results[0].actualCells,29);
    assert.equal(missing.results[0].fixedPopulationMaintained,false);
    assert.equal(missing.results[0].passed60FpsTarget,false);
    const legacyRate=await controller.run({scenario:{count:1,speed:1},warmupMs:0,sampleMs:150});
    assert.equal(legacyRate.results[0].requestedSceneRate,5);
    assert.ok(legacyRate.results[0].achievedSceneRate<2);
    assert.equal(legacyRate.results[0].physicsSpeedMaintained,false,'the old 1x clock cannot pass as the new default pace');
    const slow=await controller.run({scenario:{count:1,speed:0.1},warmupMs:0,sampleMs:150});
    assert.equal(slow.results[0].options.speed,0.1);
    assert.equal(slow.results[0].requestedSceneRate,1);
    assert.equal(slow.results[0].acceptanceKind,'slow-playback diagnostic');
    assert.equal(slow.results[0].acceptanceEligible,false);
    const pause=setTimeout(()=>{state.paused=true;},25);
    const paused=await controller.run({scenario:{count:1},warmupMs:0,sampleMs:150});
    clearTimeout(pause);
    assert.ok(paused.results[0].interruptions.some(reason=>reason.includes('paused')));
    assert.equal(paused.results[0].passed60FpsTarget,false);
    advance=false;
    const stopped=await controller.run({scenario:{count:1},warmupMs:0,sampleMs:150});
    assert.equal(stopped.results[0].achievedSpeed,0);
    assert.equal(stopped.results[0].physicsSpeedMaintained,false);
    assert.equal(stopped.results[0].passed60FpsTarget,false);
    assert.equal(stopped.results[0].diagnostics.lastSolverPasses,3,'gauges retain their final value');
    advance=true;advanceSeconds=1;
    const accelerated=await controller.run({scenario:{count:1},warmupMs:0,sampleMs:150});
    assert.ok(accelerated.results[0].achievedSpeed>3);
    assert.equal(accelerated.results[0].physicsSpeedMaintained,false,'too-fast scene time cannot pass the 1x target');
    assert.equal(accelerated.results[0].passed60FpsTarget,false);
    assert.ok(Math.abs(accelerated.results[0].frameSceneAdvanceSeconds-accelerated.results[0].simulationSeconds)<1e-9);
    assert.equal(accelerated.results[0].sampledWallMs,accelerated.results[0].frames*16);
    const renderOnlyRun=controller.run({scenario:{count:1,physics:false},warmupMs:0,sampleMs:150});
    assert.ok(sim.time-sim.cells[0].bornAt>=1,'a frozen render-only fixture must not stay in the first birth-animation frame');
    const renderOnly=await renderOnlyRun;
    assert.equal(renderOnly.results[0].acceptanceEligible,false);
    assert.equal(renderOnly.results[0].acceptanceKind,'render-only diagnostic');
    const begin=performance.now();
    const cancel=setTimeout(()=>controller.cancel(),30);
    const cancelled=await controller.run({scenario:{count:1},warmupMs:0,sampleMs:10000});
    clearTimeout(cancel);
    assert.equal(cancelled.cancelled,true);
    assert.ok(performance.now()-begin<1000,'cancelling a long run resolves promptly');
  }finally{clearInterval(interval);}
});
