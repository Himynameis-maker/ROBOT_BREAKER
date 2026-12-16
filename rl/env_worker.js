"use strict";

const path = require("path");
const readline = require("readline");

const C = require(path.join(__dirname, "../src/constants.js"));
const { GameWorld } = require(path.join(__dirname, "../src/game_world.js"));
const AI = require(path.join(__dirname, "../src/ai_player.js"));
const { CurriculumStageSampler } = require(path.join(__dirname, "./stage_generator.js"));

const { TILE, isClearTargetTile } = C;

function calcTargetHP(world) {
  let hpSum = 0;
  let targetCount = 0;

  const addTile = (t) => {
    if (!isClearTargetTile(t)) return;
    targetCount += 1;
    if (t === TILE.BREAK_LADDER) {
      hpSum += 1;
    } else {
      hpSum += (t & 0x07);
    }
  };

  for (let i = 0; i < world.tiles.length; i++) {
    addTile(world.tiles[i]);
  }
  for (let i = 0; i < world.fallingPillars.length; i++) {
    addTile(world.fallingPillars[i].payloadTile);
  }
  return { hpSum, targetCount };
}

class EnvSlot {
  constructor(sampler, maxSteps) {
    this.sampler = sampler;
    this.maxSteps = maxSteps;
    this.tracker = new AI.VisitTracker(8, 16);
    this.world = null;
    this.stageName = "";
    this.stepCount = 0;
    this.epReturn = 0;
    this.prevHP = 0;
    this.prevTargets = 0;
    this.prevKeys = 0;
    this.prevShoes = false;
    this.prevUsefulPillarCount = 0;
    this.enemyKnockdownRewards = 0;
    this.reset();
  }

  countUsefulPillars(world) {
    let cnt = 0;
    for (let r = 1; r < world.rows; r++) {
      for (let c = 0; c < world.cols; c++) {
        if (world.getTile(r, c) === TILE.PILLAR) {
          const above = world.getTile(r - 1, c);
          if (above !== TILE.EMPTY) cnt += 1;
        }
      }
    }
    return cnt;
  }

  reset() {
    const sampled = this.sampler.sample();
    const cfg = sampled.cfg;
    this.stageName = sampled.name;
    this.world = new GameWorld({
      stageNumber: cfg.stageNumber || 1,
      cols: cfg.cols,
      rows: cfg.rows,
      tiles: cfg.tiles,
      timedBombs: cfg.timedBombs,
      timedBombSec: cfg.timedBombSec,
      player: cfg.player,
      hunter: cfg.hunter,
      enemies: cfg.enemies,
      orb: cfg.orb,
      orbFast: cfg.orbFast,
      skipIntro: true,
      soundEngine: null
    });

    this.tracker.reset(this.world.rows, this.world.cols);
    this.tracker.mark(this.world.player.row, this.world.player.col);
    this.stepCount = 0;
    this.epReturn = 0;

    const initStat = calcTargetHP(this.world);
    this.prevHP = initStat.hpSum;
    this.prevTargets = initStat.targetCount;
    this.prevKeys = this.world.collectedKeys;
    this.prevShoes = !!this.world.player.hasFlyingShoes;
    this.prevUsefulPillarCount = this.countUsefulPillars(this.world);
    this.enemyKnockdownRewards = 0;

    return AI.encodeObservation(this.world, this.tracker, 0);
  }

  step(actionIdx) {
    const w = this.world;
    const prevEnemyInactive = (w.enemies || []).map(e =>
      e.state === 4 || e.state === 10 || e.isBack
    );

    const res = AI.stepWorldActionBatch(w, actionIdx, this.tracker, AI.MAX_FRAME_SKIP);
    this.stepCount += 1;

    let reward = -0.005; // 停滞を防ぐ微小時間コスト

    // 1. 壁・壊せるハシゴの進捗報酬（単調減少ベースで稼ぎループ防止）
    const curStat = calcTargetHP(w);
    const hpDrop = Math.max(0, this.prevHP - curStat.hpSum);
    const tgtDrop = Math.max(0, this.prevTargets - curStat.targetCount);
    reward += hpDrop * 1.0 + tgtDrop * 0.8;
    this.prevHP = curStat.hpSum;
    this.prevTargets = curStat.targetCount;

    // 2. 鍵・空飛ぶシューズ取得報酬
    if (w.collectedKeys > this.prevKeys) {
      reward += (w.collectedKeys - this.prevKeys) * 1.2;
      this.prevKeys = w.collectedKeys;
    }
    if (!this.prevShoes && w.player.hasFlyingShoes) {
      reward += 2.0;
      this.prevShoes = true;
    }

    // 3. 上に何か載っていた鉄柱を落とした時の単発報酬
    const curUsefulPillars = this.countUsefulPillars(w);
    if (curUsefulPillars < this.prevUsefulPillarCount) {
      reward += Math.min(2, this.prevUsefulPillarCount - curUsefulPillars) * 0.35;
      this.prevUsefulPillarCount = curUsefulPillars;
    }

    // 4. 敵をダウン／裏送りしたときの小報酬（1エピソード最大4回分まででハック防止）
    if (w.enemies && this.enemyKnockdownRewards < 4) {
      for (let i = 0; i < w.enemies.length; i++) {
        const nowIn = w.enemies[i].state === 4 || w.enemies[i].state === 10 || w.enemies[i].isBack;
        if (!prevEnemyInactive[i] && nowIn) {
          reward += 0.25;
          this.enemyKnockdownRewards += 1;
          break;
        }
      }
    }

    // 5. 未踏破マス開拓ボーナス（State 10 被弾跳ね落下での移動にもペナルティ無しで促す）
    if (res.newlyVisited > 0) {
      reward += res.newlyVisited * 0.04;
    }

    const cleared = !!w.stageCleared;
    const failed = !!(w.playerDead || w.tryAgainActive || w.player.state === 16);
    const truncated = !cleared && !failed && (this.stepCount >= this.maxSteps);
    const done = cleared || failed || truncated;

    if (cleared) {
      const speedBonus = 5.0 * Math.max(0, 1.0 - this.stepCount / this.maxSteps);
      reward += 20.0 + speedBonus;
    } else if (failed) {
      reward -= 12.0;
    } else if (truncated) {
      reward -= 2.0;
    }

    this.epReturn += reward;

    let info = null;
    let nextObs = null;
    if (done) {
      info = {
        stageName: this.stageName,
        cleared,
        failed,
        truncated,
        steps: this.stepCount,
        epReturn: Number(this.epReturn.toFixed(3)),
        remainTargets: curStat.targetCount
      };
      nextObs = this.reset();
    } else {
      nextObs = AI.encodeObservation(w, this.tracker, this.stepCount / this.maxSteps);
    }

    return {
      obs: nextObs,
      reward,
      terminated: cleared || failed,
      truncated,
      done,
      info
    };
  }
}

function packBatchObservations(obsList) {
  const n = obsList.length;
  const gridLen = AI.GRID_CHANNELS * AI.MAX_ROWS * AI.MAX_COLS;
  const scalarLen = AI.SCALAR_DIM;
  const gridAll = new Float32Array(n * gridLen);
  const scalarAll = new Float32Array(n * scalarLen);

  for (let i = 0; i < n; i++) {
    gridAll.set(obsList[i].grid, i * gridLen);
    scalarAll.set(obsList[i].scalar, i * scalarLen);
  }
  return {
    grid_b64: Buffer.from(gridAll.buffer).toString("base64"),
    scalar_b64: Buffer.from(scalarAll.buffer).toString("base64")
  };
}

let envs = [];
let sampler = null;

const rl = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity
});

rl.on("line", (line) => {
  if (!line || !line.trim()) return;
  let msg;
  try {
    msg = JSON.parse(line);
  } catch (err) {
    process.stdout.write(JSON.stringify({ error: "invalid_json", detail: String(err) }) + "\n");
    return;
  }

  if (msg.cmd === "init") {
    const numEnvs = Math.max(1, msg.numEnvs | 0);
    const maxSteps = Math.max(100, msg.maxSteps | 0 || 1500);
    sampler = new CurriculumStageSampler(msg.seed || 42);
    sampler.setCurriculumLevel(msg.curriculum || 0.0);
    envs = [];
    const obsList = [];
    for (let i = 0; i < numEnvs; i++) {
      const slot = new EnvSlot(sampler, maxSteps);
      envs.push(slot);
      obsList.push(AI.encodeObservation(slot.world, slot.tracker, 0));
    }
    const packed = packBatchObservations(obsList);
    process.stdout.write(JSON.stringify({
      ok: true,
      grid_shape: [AI.GRID_CHANNELS, AI.MAX_ROWS, AI.MAX_COLS],
      scalar_dim: AI.SCALAR_DIM,
      num_actions: AI.NUM_ACTIONS,
      grid_b64: packed.grid_b64,
      scalar_b64: packed.scalar_b64
    }) + "\n");
    return;
  }

  if (msg.cmd === "set_curriculum") {
    if (sampler) {
      sampler.setCurriculumLevel(msg.curriculum || 0.0);
    }
    if (msg.maxSteps && envs.length > 0) {
      const ms = Math.max(100, msg.maxSteps | 0);
      for (let i = 0; i < envs.length; i++) {
        envs[i].maxSteps = ms;
      }
    }
    process.stdout.write(JSON.stringify({ ok: true }) + "\n");
    return;
  }

  if (msg.cmd === "step") {
    const actions = msg.actions || [];
    const obsList = [];
    const rewards = new Array(envs.length);
    const terminated = new Array(envs.length);
    const truncated = new Array(envs.length);
    const infos = [];

    for (let i = 0; i < envs.length; i++) {
      const out = envs[i].step(actions[i] | 0);
      obsList.push(out.obs);
      rewards[i] = out.reward;
      terminated[i] = out.terminated;
      truncated[i] = out.truncated;
      if (out.info) infos.push(out.info);
    }

    const packed = packBatchObservations(obsList);
    process.stdout.write(JSON.stringify({
      grid_b64: packed.grid_b64,
      scalar_b64: packed.scalar_b64,
      rewards,
      terminated,
      truncated,
      infos
    }) + "\n");
    return;
  }

  if (msg.cmd === "close") {
    process.stdout.write(JSON.stringify({ ok: true }) + "\n");
    process.exit(0);
  }
});
