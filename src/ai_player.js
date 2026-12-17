(function (root) {
  "use strict";

  const G = (typeof module !== "undefined" && module.exports && !root.BreakerGame)
    ? require("./constants.js")
    : (root.BreakerGame || {});

  const {
    RIGHT = 1,
    LEFT = 2,
    DOWN = 4,
    UP = 8,
    HAMMER = 16,
    COLLAPSE_HIT_FRAMES = 25,
    TILE,
    isBreakableTile,
    isClearTargetTile,
    isLadderTile,
    isCrumblingLadderTile,
    isPillarCrumblingTile,
    isDoorOpeningTile,
    isSameLadderType,
    isHoleTile,
    isFallHoleTile,
    isSolidDrum,
    isEdgeSafeCol
  } = G;

  const MAX_ROWS = 10;
  const MAX_COLS = 24;
  const CENTER_COL = 12;
  const GRID_CHANNELS = 26;
  const SCALAR_DIM = 42;
  const NUM_ACTIONS = 6; // 0:NOOP, 1:RIGHT, 2:LEFT, 3:DOWN, 4:UP, 5:HAMMER
  const MAX_FRAME_SKIP = 4;
  const HARD_MAX_SUBFRAMES = 96;

  const ACTION_TO_BITS = [0, RIGHT, LEFT, DOWN, UP, HAMMER];
  const ACTION_NAMES = ["NOOP", "RIGHT", "LEFT", "DOWN", "UP", "HAMMER"];

  // State 0(待機), 1(歩行), 2(はしご昇降), 3(はしご進入/離脱), 4(ハンマー振り),
  // 5(落下), 6(連続はしご切替), 8(横飛び穴落ち遷移), 9(横飛びハシゴ移り遷移),
  // 10(被弾跳ね落下), 11(着地スタン), 12(空飛ぶシューズ飛行・滞空), 15/16(ドラム缶捕獲・閉じ込め)
  const STATE_SLOTS = [0, 1, 2, 3, 4, 5, 6, 8, 9, 10, 11, 12];

  function isUncontrollableState(st) {
    return st === 3 || st === 4 || st === 5 || st === 8 || st === 9 || st === 10 || st === 11;
  }

  class VisitTracker {
    constructor(rows = 8, cols = 16) {
      this.reset(rows, cols);
    }

    reset(rows, cols) {
      this.rows = rows || 8;
      this.cols = cols || 16;
      this.counts = new Uint16Array(this.rows * this.cols);
      this.obsHeat = new Float32Array(this.rows * this.cols);
      this.totalVisited = 0;
    }

    mark(row, col) {
      if (row < 0 || row >= this.rows) return false;
      const wc = ((col % this.cols) + this.cols) % this.cols;
      const idx = row * this.cols + wc;
      const prev = this.counts[idx];
      if (prev < 65535) {
        this.counts[idx] = prev + 1;
      }
      this.obsHeat[idx] = Math.min(1.0, this.obsHeat[idx] + 0.35);
      if (prev === 0) {
        this.totalVisited += 1;
        return true;
      }
      return false;
    }

    // 目標達成（壁破壊完了・鍵・靴・鉄柱落下）時にAIの目用メモリを少し薄めて引き返しやすくする
    decayObs(factor = 0.45) {
      for (let i = 0; i < this.obsHeat.length; i++) {
        this.obsHeat[i] *= factor;
      }
    }

    getNorm(row, col) {
      if (row < 0 || row >= this.rows) return 0;
      const wc = ((col % this.cols) + this.cols) % this.cols;
      return this.obsHeat[row * this.cols + wc];
    }
  }

  function isContinuousLadderSegmentAt(world, row, col) {
    if (row < 0 || row >= world.rows - 1) return false;
    const t = world.getTile(row, col);
    const b = world.getTile(row + 1, col);
    if (isSameLadderType(t, b)) return true;
    if (t === TILE.BREAK_LADDER && isCrumblingLadderTile(b)) return true;
    if (isCrumblingLadderTile(t) && typeof world.hasCrumblingBelowSame === "function" && world.hasCrumblingBelowSame(row, col)) {
      return true;
    }
    return false;
  }

  function canWalkHorizFromPlayerCell(world, p, dirBit) {
    const targetCol = world.wrapCol(p.col + (dirBit === RIGHT ? 1 : -1));
    const t = world.getTile(p.row, targetCol);
    if (p.flag & 2) {
      if (isLadderTile(t)) {
        return p.row < world.rows - 1 && isSameLadderType(t, world.getTile(p.row + 1, targetCol));
      }
      return isHoleTile(t);
    }
    return !isSolidDrum(t);
  }

  function encodeObservation(world, tracker, stepRatio = 0) {
    const grid = new Float32Array(GRID_CHANNELS * MAX_ROWS * MAX_COLS);
    const scalar = new Float32Array(SCALAR_DIM);

    const rows = world.rows;
    const cols = world.cols;
    const p = world.player;
    const pCol = p.col;
    const pRow = p.row;
    const minDc = -Math.floor(cols / 2);
    const maxDc = Math.ceil(cols / 2) - 1;
    const planeSize = MAX_ROWS * MAX_COLS;

    const putGrid = (ch, r, xIdx, val) => {
      if (val === 0) return;
      grid[ch * planeSize + r * MAX_COLS + xIdx] = val;
    };

    const maxGrid = (ch, r, xIdx, val) => {
      if (xIdx < 0 || xIdx >= MAX_COLS || r < 0 || r >= MAX_ROWS) return;
      const idx = ch * planeSize + r * MAX_COLS + xIdx;
      if (val > grid[idx]) grid[idx] = val;
    };

    const colToGridX = (col) => {
      let dc = col - pCol;
      if (dc > maxDc) dc -= cols;
      if (dc < minDc) dc += cols;
      if (dc < minDc || dc > maxDc) return -1;
      return dc + CENTER_COL;
    };

    const timedBombMap = new Map();
    if (world.timedBombs && world.timedBombs.length > 0) {
      for (let i = 0; i < world.timedBombs.length; i++) {
        const tb = world.timedBombs[i];
        if (!tb.falling) {
          timedBombMap.set(tb.row * cols + tb.col, tb);
        }
      }
    }

    const hazardMap = new Float32Array(rows * cols);
    if (world.explosions && world.explosions.length > 0) {
      for (let i = 0; i < world.explosions.length; i++) {
        const ex = world.explosions[i];
        if (ex.row < 0 || ex.row >= rows) continue;
        const c = world.wrapCol(ex.col);
        let danger = 0;
        if (ex.kind === "bomb") {
          if (ex.indiscriminate || !ex.byPlayer || ex.age >= 17) {
            danger = 1.0;
          } else {
            danger = 0.35;
          }
        } else if (ex.kind === "wall" && !ex.byPlayer && ex.age < COLLAPSE_HIT_FRAMES) {
          danger = 0.9;
        }
        const idx = ex.row * cols + c;
        if (danger > hazardMap[idx]) hazardMap[idx] = danger;
      }
    }

    if (world.pillarBreaks && world.pillarBreaks.size > 0) {
      world.pillarBreaks.forEach((info) => {
        if (!info.byPlayer && info.stage >= 2 && info.row >= 0 && info.row < rows) {
          const idx = info.row * cols + world.wrapCol(info.col);
          if (0.9 > hazardMap[idx]) hazardMap[idx] = 0.9;
        }
      });
    }

    let remainTargets = 0;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if (isClearTargetTile(world.getTile(r, c))) remainTargets += 1;
      }
    }
    if (world.fallingPillars && world.fallingPillars.length > 0) {
      for (let i = 0; i < world.fallingPillars.length; i++) {
        if (isClearTargetTile(world.fallingPillars[i].payloadTile)) remainTargets += 1;
      }
    }

    // グリッド層 0..16, 22 のエンコード
    for (let r = 0; r < rows; r++) {
      const isBottom = r === rows - 1;
      for (let xIdx = 0; xIdx < MAX_COLS; xIdx++) {
        const dc = xIdx - CENTER_COL;
        if (dc < minDc || dc > maxDc) continue;

        const c = world.wrapCol(pCol + dc);
        const t = world.getTile(r, c);

        putGrid(0, r, xIdx, 1.0);
        if (isEdgeSafeCol(c, cols)) putGrid(1, r, xIdx, 1.0);
        if (isBottom) putGrid(2, r, xIdx, 1.0);
        if (t === TILE.DRUM || t === TILE.DRUM_FALLING) putGrid(3, r, xIdx, 1.0);

        const isSandHole = t === TILE.SAND_LADDER && r < rows - 1 && world.getTile(r + 1, c) === TILE.SAND_LADDER;
        if (isFallHoleTile(t) || isSandHole) putGrid(4, r, xIdx, 1.0);

        if (t === TILE.LADDER) putGrid(5, r, xIdx, 1.0);
        if (t === TILE.SAND_LADDER) putGrid(6, r, xIdx, 1.0);

        if (t === TILE.BREAK_LADDER) {
          putGrid(7, r, xIdx, 1.0);
        } else if (isCrumblingLadderTile(t)) {
          putGrid(7, r, xIdx, (t & 0x07) * 0.2);
        }

        if (isClearTargetTile(t)) putGrid(8, r, xIdx, 1.0);

        if (t === TILE.WALL_3) putGrid(9, r, xIdx, 1.0);
        else if (t === TILE.WALL_2 || t === 0xa2) putGrid(9, r, xIdx, 2 / 3);
        else if (t === TILE.WALL_1 || t === 0x91 || t === 0xa1 || t === TILE.BREAK_LADDER) putGrid(9, r, xIdx, 1 / 3);

        if (t === TILE.BOMB) putGrid(10, r, xIdx, 1.0);

        if (t === TILE.TIMED_BOMB) {
          const tb = timedBombMap.get(r * cols + c);
          const urgency = tb ? (0.3 + 0.7 * (1.0 - tb.remainFrames / Math.max(1, tb.totalFrames))) : 0.5;
          putGrid(11, r, xIdx, urgency);
        }

        if (t === TILE.PILLAR) {
          putGrid(12, r, xIdx, 1.0);
        } else if (isPillarCrumblingTile(t) || t === TILE.HOLE_FALLING) {
          putGrid(12, r, xIdx, 0.5);
        }

        if (t === TILE.DOOR) {
          putGrid(13, r, xIdx, 1.0);
        } else if (isDoorOpeningTile(t)) {
          putGrid(13, r, xIdx, 0.8);
          if ((t & 0x08) !== 0) putGrid(16, r, xIdx, 0.85);
        } else if (t === TILE.DOOR_OPEN || t === TILE.DOOR_CLOSING_1 || t === TILE.DOOR_CLOSING_2) {
          putGrid(13, r, xIdx, 0.4);
        }

        if (t === TILE.KEY) putGrid(14, r, xIdx, 1.0);

        if (t === TILE.SHOE_POD) {
          const podVal = world.shoePodState === "open" ? 1.0 : (world.shoePodState === "opening" ? 0.6 : 0.3);
          putGrid(15, r, xIdx, podVal);
        }

        const hz = hazardMap[r * cols + c];
        if (hz > 0) maxGrid(16, r, xIdx, hz);

        if (isCrumblingLadderTile(t)) {
          const info = world.getCrumblingInfo(r, c);
          const stage = info ? info.stage : (t & 0x07);
          const byPl = info ? !!info.byPlayer : true;
          if (!byPl && stage >= 2) maxGrid(16, r, xIdx, 0.85);
          else if (stage <= 2 && r < rows - 1 && isCrumblingLadderTile(world.getTile(r + 1, c))) maxGrid(16, r, xIdx, 0.9);
        }

        if (tracker) putGrid(22, r, xIdx, tracker.getNorm(r, c));
      }
    }

    // ch17: プレイヤー位置
    if (pRow >= 0 && pRow < rows) {
      putGrid(17, pRow, CENTER_COL, 1.0);
    }

    // ch18: ハンター位置
    let hunterDisabled = 0.0;
    if (world.hunter) {
      const h = world.hunter;
      const hx = colToGridX(h.col);
      const isDisabled = h.state === 10 || h.state === 11 || h.state === 15 || h.state === 16;
      hunterDisabled = isDisabled ? 1.0 : 0.0;
      if (hx >= 0 && h.row >= 0 && h.row < rows) {
        putGrid(18, h.row, hx, isDisabled ? 0.35 : 1.0);
      }
    }

    // ch19: 表ザコ敵, ch20: 裏ザコ敵, ch23: 右向き表敵軌道, ch24: 左向き表敵軌道
    let enemyDangerImmediate = 0.0;
    if (world.enemies && world.enemies.length > 0) {
      const halfCols = cols / 2;
      for (let i = 0; i < world.enemies.length; i++) {
        const e = world.enemies[i];
        const ex = colToGridX(e.col);
        const er = Math.max(0, Math.min(rows - 1, e.row));
        const inactive = e.state === 4 || e.state === 10 || e.state === 13 || e.state === 15 || e.state === 16;

        if (e.isBack) {
          if (ex >= 0) maxGrid(20, er, ex, inactive ? 0.4 : 1.0);
          continue;
        }

        if (ex >= 0) maxGrid(19, er, ex, inactive ? 0.25 : 1.0);

        if (!inactive && !world.allBackStop) {
          const eFacing = (e.facing || e.dir) & (LEFT | RIGHT);
          const isRight = eFacing === RIGHT;
          const stepCol = isRight ? 1 : -1;
          const trailCh = isRight ? 23 : 24;

          let mask = e.speedMask != null ? e.speedMask : 0x25;
          let ones = 0;
          for (let b = 0; b < 8; b++) { ones += (mask & 1); mask >>>= 1; }
          const spdWeight = 0.5 + 0.5 * (ones / 8.0); // 0.68..1.0

          if (ex >= 0) maxGrid(trailCh, er, ex, spdWeight);
          for (let ahead = 1; ahead <= 2; ahead++) {
            const ac = world.wrapCol(e.col + stepCol * ahead);
            if (isSolidDrum(world.getTile(er, ac))) break;
            const ax = colToGridX(ac);
            if (ax >= 0) {
              maxGrid(trailCh, er, ax, spdWeight * (ahead === 1 ? 0.65 : 0.35));
            }
          }

          // 同段3マス以内でプレイヤーに向かって近づいてきているか
          if (er === pRow) {
            let dx = e.col - pCol;
            if (dx > halfCols) dx -= cols;
            if (dx < -halfCols) dx += cols;
            const approaching = (dx > 0 && !isRight) || (dx < 0 && isRight) || dx === 0;
            if (approaching && Math.abs(dx) <= 3) {
              enemyDangerImmediate = Math.max(enemyDangerImmediate, 1.0 - Math.abs(dx) * 0.25);
            }
          }
        }
      }
    }

    // ch21: 電磁球位置, ch25: 電磁球進行軌道
    let orbSameRow = 0.0;
    let orbRelX = 0.0;
    if (world.orb && (world.orb.state === 1 || world.orb.state === 2)) {
      const ob = world.orb;
      const obCol = world.wrapCol(Math.floor(world.wrapX(ob.x + 8) / 16));
      const obRow = Math.max(0, Math.min(rows - 1, Math.floor((ob.baseY - 32) / 32)));
      const ox = colToGridX(obCol);
      if (ox >= 0) {
        putGrid(21, obRow, ox, ob.state === 2 ? 1.0 : 0.5);
      }

      const obStep = ob.dir === LEFT ? -1 : 1;
      for (let ahead = 0; ahead <= 5; ahead++) {
        const ac = obCol + obStep * ahead;
        if (ac < 0 || ac >= cols) break;
        const ax = colToGridX(ac);
        if (ax >= 0) {
          const w = ob.state === 2 ? Math.max(0.25, 1.0 - ahead * 0.14) : Math.max(0.15, 0.5 - ahead * 0.06);
          maxGrid(25, obRow, ax, w);
        }
      }

      if (obRow === pRow) {
        orbSameRow = ob.state === 2 ? 1.0 : 0.5;
        if (ob.state === 2) {
          const dist = Math.abs(obCol - pCol);
          if ((obCol < pCol && obStep > 0 || obCol > pCol && obStep < 0 || obCol === pCol) && dist <= 4) {
            enemyDangerImmediate = 1.0;
          }
        }
      }
      const halfCols = cols / 2;
      let dx = obCol - pCol;
      if (dx > halfCols) dx -= cols;
      if (dx < -halfCols) dx += cols;
      orbRelX = Math.max(-1.0, Math.min(1.0, dx / 12.0));
    }

    // スカラー特徴ベクトル (SCALAR_DIM = 42, 目標方角チートは完全撤廃)
    scalar[0] = (p.x & 0x0f) / 15.0;
    scalar[1] = (p.y & 0x1f) / 31.0;
    scalar[2] = p.facing === RIGHT ? 1.0 : -1.0;
    scalar[3] = pRow / Math.max(1, rows - 1);
    scalar[4] = rows / 10.0;
    scalar[5] = cols / 24.0;

    for (let i = 0; i < STATE_SLOTS.length; i++) {
      if (p.state === STATE_SLOTS[i]) {
        scalar[6 + i] = 1.0;
        break;
      }
    }
    scalar[18] = (p.state === 15 || p.state === 16) ? 1.0 : 0.0;

    scalar[19] = (p.flag & 2) ? 1.0 : 0.0;
    scalar[20] = p.hasFlyingShoes ? 1.0 : 0.0;
    scalar[21] = (p.shoeHoverTimer || 0) / 18.0;
    scalar[22] = (p.prom || 0) / 32.0;

    const canExitLadderHoriz =
      (p.state === 6 && p.prom < 10) ||
      (p.state === 2 && (p.prom < 10 || (p.prom >= 31 && isContinuousLadderSegmentAt(world, pRow, pCol))));
    scalar[23] = canExitLadderHoriz ? 1.0 : 0.0;

    const curTile = world.getTile(pRow, pCol);
    const inAlign = ((p.x + 6) & 0x0f) < 12 && !(p.flag & 2) && !isHoleTile(curTile);
    const canUp = inAlign && pRow > 0 && isLadderTile(curTile) && curTile !== TILE.SAND_LADDER;
    const belowTile = pRow < rows - 1 ? world.getTile(pRow + 1, pCol) : TILE.EMPTY;
    const canDown = inAlign && pRow < rows - 1 && isLadderTile(belowTile) && belowTile !== TILE.SAND_LADDER;
    scalar[24] = canUp ? 1.0 : 0.0;
    scalar[25] = canDown ? 1.0 : 0.0;

    const canHammerBase = p.state !== 4 && p.state !== 10 && p.state !== 11 && p.state !== 15 && p.state !== 16 && p.state !== 12;
    const onContLadder = isLadderTile(curTile) && curTile !== TILE.SAND_LADDER && pRow < rows - 1 && isSameLadderType(curTile, belowTile);
    scalar[26] = (canHammerBase && !onContLadder && isBreakableTile(curTile)) ? 1.0 : 0.0;
    scalar[27] = isClearTargetTile(curTile) ? 1.0 : 0.0;
    scalar[28] = curTile === TILE.PILLAR ? 1.0 : 0.0;
    scalar[29] = curTile === TILE.BOMB ? 1.0 : 0.0;

    scalar[30] = Math.min(1.0, remainTargets / 30.0);
    scalar[31] = world.totalKeys > 0 ? Math.max(0.0, (world.totalKeys - world.collectedKeys) / world.totalKeys) : 0.0;
    scalar[32] = world.shoePodState === "open" ? 1.0 : (world.shoePodState === "opening" ? 0.5 : (world.shoePodState === "closed" ? 0.2 : 0.0));
    scalar[33] = world.allBackStop ? 1.0 : 0.0;
    scalar[34] = world.hunter ? 1.0 : 0.0;
    scalar[35] = hunterDisabled;
    scalar[36] = canWalkHorizFromPlayerCell(world, p, RIGHT) ? 1.0 : 0.0;
    scalar[37] = canWalkHorizFromPlayerCell(world, p, LEFT) ? 1.0 : 0.0;
    scalar[38] = enemyDangerImmediate;
    scalar[39] = orbSameRow;
    scalar[40] = orbRelX;
    scalar[41] = Math.max(0.0, Math.min(1.0, stepRatio));

    return { grid, scalar };
  }

  // Semi-MDP ステップ実行：ハンマー硬直(21F)やスタン(19F)・落下等の操作不能状態中は行動を聞かず完了まで進める
  function stepWorldActionBatch(world, actionIdx, tracker, maxSkip = MAX_FRAME_SKIP) {
    const act = Math.max(0, Math.min(NUM_ACTIONS - 1, actionIdx | 0));
    const p = world.player;

    let wastedHammer = false;
    if (act === 5) {
      const curTile = world.getTile(p.row, p.col);
      const belowTile = p.row < world.rows - 1 ? world.getTile(p.row + 1, p.col) : TILE.EMPTY;
      const onContLadder = isLadderTile(curTile) && curTile !== TILE.SAND_LADDER &&
        p.row < world.rows - 1 && isSameLadderType(curTile, belowTile);
      const canHitHere = !isUncontrollableState(p.state) && p.state !== 12 && !onContLadder && isBreakableTile(curTile);
      if (!canHitHere) {
        wastedHammer = true;
      }
    }

    let frames = 0;
    let newlyVisited = 0;
    let knockedDownCount = 0;
    let enteredUncontrollable = isUncontrollableState(p.state);
    let sawHammerReset = false;
    let hammerFired = false;

    for (let i = 0; i < HARD_MAX_SUBFRAMES; i++) {
      let bits = 0;
      if (!isUncontrollableState(p.state)) {
        if (act === 5) {
          if (!hammerFired) {
            if (p.prevHammer && !sawHammerReset) {
              bits = 0;
              sawHammerReset = true;
            } else {
              bits = HAMMER;
              hammerFired = true;
            }
          }
        } else if (i < maxSkip) {
          bits = ACTION_TO_BITS[act];
        }
      }

      const prevState = p.state;
      world.step(bits);
      frames += 1;

      if (prevState !== 10 && p.state === 10) {
        knockedDownCount += 1;
      }
      if (tracker && p.state !== 15 && p.state !== 16) {
        if (tracker.mark(p.row, p.col)) {
          newlyVisited += 1;
        }
      }

      if (world.stageCleared || world.playerDead || world.tryAgainActive || p.state === 16) {
        break;
      }

      if (isUncontrollableState(p.state)) {
        enteredUncontrollable = true;
        continue;
      }

      // 操作可能状態にいる/戻った
      if (enteredUncontrollable) {
        break; // ハンマー硬直・スタン・落下が終わった瞬間
      }
      if (prevState === 6 && p.state === 2 && p.prom >= 31) {
        break; // 連続ハシゴ下り途中の床降り 1F 窓
      }
      if (act === 5 && hammerFired) {
        break; // 連続ハシゴ上などでハンマー不発時は長居せず次へ
      }
      if (i + 1 >= maxSkip) {
        break;
      }
    }

    return {
      frames,
      newlyVisited,
      knockedDownCount,
      wastedHammer,
      done: !!(world.stageCleared || world.playerDead || world.tryAgainActive || p.state === 16)
    };
  }

  function toF32(arr) {
    if (!arr) return null;
    return arr instanceof Float32Array ? arr : new Float32Array(arr);
  }

  function conv2dRelu(input, inC, inH, inW, weight, bias, outC, kSize, stride, pad) {
    const outH = Math.floor((inH + 2 * pad - kSize) / stride) + 1;
    const outW = Math.floor((inW + 2 * pad - kSize) / stride) + 1;
    const out = new Float32Array(outC * outH * outW);
    const inPlane = inH * inW;
    const outPlane = outH * outW;
    const wPerOut = inC * kSize * kSize;

    for (let oc = 0; oc < outC; oc++) {
      const bVal = bias[oc];
      const wBaseOc = oc * wPerOut;
      const outBaseOc = oc * outPlane;
      for (let oy = 0; oy < outH; oy++) {
        const iyBase = oy * stride - pad;
        for (let ox = 0; ox < outW; ox++) {
          const ixBase = ox * stride - pad;
          let sum = bVal;
          for (let ic = 0; ic < inC; ic++) {
            const inBaseIc = ic * inPlane;
            const wBaseIc = wBaseOc + ic * kSize * kSize;
            for (let ky = 0; ky < kSize; ky++) {
              const iy = iyBase + ky;
              if (iy < 0 || iy >= inH) continue;
              const inRowBase = inBaseIc + iy * inW;
              const wRowBase = wBaseIc + ky * kSize;
              for (let kx = 0; kx < kSize; kx++) {
                const ix = ixBase + kx;
                if (ix < 0 || ix >= inW) continue;
                sum += input[inRowBase + ix] * weight[wRowBase + kx];
              }
            }
          }
          out[outBaseOc + oy * outW + ox] = sum > 0 ? sum : 0;
        }
      }
    }
    return { data: out, c: outC, h: outH, w: outW };
  }

  function linear(input, inDim, weight, bias, outDim, useRelu) {
    const out = new Float32Array(outDim);
    for (let o = 0; o < outDim; o++) {
      let sum = bias[o];
      const wBase = o * inDim;
      for (let i = 0; i < inDim; i++) {
        sum += input[i] * weight[wBase + i];
      }
      out[o] = useRelu ? (sum > 0 ? sum : 0) : sum;
    }
    return out;
  }

  function sigmoid(x) {
    if (x >= 0) {
      const z = Math.exp(-x);
      return 1 / (1 + z);
    }
    const z = Math.exp(x);
    return z / (1 + z);
  }

  function gruCellStep(x, h, inDim, hidDim, wIh, wHh, bIh, bHh) {
    const gi = new Float32Array(3 * hidDim);
    const gh = new Float32Array(3 * hidDim);

    for (let row = 0; row < 3 * hidDim; row++) {
      let sumI = bIh[row];
      const wIBase = row * inDim;
      for (let i = 0; i < inDim; i++) sumI += x[i] * wIh[wIBase + i];
      gi[row] = sumI;

      let sumH = bHh[row];
      const wHBase = row * hidDim;
      for (let j = 0; j < hidDim; j++) sumH += h[j] * wHh[wHBase + j];
      gh[row] = sumH;
    }

    const nextH = new Float32Array(hidDim);
    const twoH = 2 * hidDim;
    for (let j = 0; j < hidDim; j++) {
      const r = sigmoid(gi[j] + gh[j]);
      const z = sigmoid(gi[hidDim + j] + gh[hidDim + j]);
      const n = Math.tanh(gi[twoH + j] + r * gh[twoH + j]);
      nextH[j] = (1 - z) * n + z * h[j];
    }
    return nextH;
  }

  class ActorGRUNet {
    constructor(weightsJson) {
      this.loaded = false;
      this.hidDim = 192;
      this.h = new Float32Array(this.hidDim);
      this.w = null;
      if (weightsJson) this.load(weightsJson);
    }

    load(json) {
      const obj = typeof json === "string" ? JSON.parse(json) : json;
      if (!obj || !obj.weights) {
        throw new Error("重みJSONの形式が正しくありません");
      }
      const src = obj.weights;
      const arch = obj.arch || {};
      this.hidDim = arch.gru_hidden || 192;
      this.w = {
        conv1_w: toF32(src.conv1_w), conv1_b: toF32(src.conv1_b),
        conv2_w: toF32(src.conv2_w), conv2_b: toF32(src.conv2_b),
        conv3_w: toF32(src.conv3_w), conv3_b: toF32(src.conv3_b),
        fc_grid_w: toF32(src.fc_grid_w), fc_grid_b: toF32(src.fc_grid_b),
        fc_scalar_w: toF32(src.fc_scalar_w), fc_scalar_b: toF32(src.fc_scalar_b),
        fc_fuse_w: toF32(src.fc_fuse_w), fc_fuse_b: toF32(src.fc_fuse_b),
        gru_w_ih: toF32(src.gru_w_ih), gru_w_hh: toF32(src.gru_w_hh),
        gru_b_ih: toF32(src.gru_b_ih), gru_b_hh: toF32(src.gru_b_hh),
        actor_w: toF32(src.actor_w), actor_b: toF32(src.actor_b)
      };
      this.resetHidden();
      this.loaded = true;
    }

    resetHidden() {
      this.h = new Float32Array(this.hidDim);
    }

    forward(grid, scalar, options = {}) {
      if (!this.loaded || !this.w) {
        return { action: 0, logits: new Float32Array(NUM_ACTIONS), probs: new Float32Array(NUM_ACTIONS) };
      }
      const w = this.w;
      const c1 = conv2dRelu(grid, GRID_CHANNELS, MAX_ROWS, MAX_COLS, w.conv1_w, w.conv1_b, 32, 3, 1, 1);
      const c2 = conv2dRelu(c1.data, 32, c1.h, c1.w, w.conv2_w, w.conv2_b, 48, 3, 2, 1);
      const c3 = conv2dRelu(c2.data, 48, c2.h, c2.w, w.conv3_w, w.conv3_b, 64, 3, 2, 1);

      const gridFeat = linear(c3.data, 64 * c3.h * c3.w, w.fc_grid_w, w.fc_grid_b, 128, true);
      const scalarFeat = linear(scalar, SCALAR_DIM, w.fc_scalar_w, w.fc_scalar_b, 64, true);

      const cat = new Float32Array(192);
      cat.set(gridFeat, 0);
      cat.set(scalarFeat, 128);

      const fused = linear(cat, 192, w.fc_fuse_w, w.fc_fuse_b, 192, true);
      this.h = gruCellStep(fused, this.h, 192, this.hidDim, w.gru_w_ih, w.gru_w_hh, w.gru_b_ih, w.gru_b_hh);
      const logits = linear(this.h, this.hidDim, w.actor_w, w.actor_b, NUM_ACTIONS, false);

      const temp = options.temperature != null ? Math.max(0.05, options.temperature) : 1.0;
      let maxL = -Infinity;
      for (let i = 0; i < NUM_ACTIONS; i++) if (logits[i] > maxL) maxL = logits[i];
      const probs = new Float32Array(NUM_ACTIONS);
      let sumExp = 0;
      for (let i = 0; i < NUM_ACTIONS; i++) {
        const e = Math.exp((logits[i] - maxL) / temp);
        probs[i] = e;
        sumExp += e;
      }
      for (let i = 0; i < NUM_ACTIONS; i++) probs[i] /= sumExp;

      let action = 0;
      if (options.greedy) {
        let best = -Infinity;
        for (let i = 0; i < NUM_ACTIONS; i++) {
          if (logits[i] > best) { best = logits[i]; action = i; }
        }
      } else {
        const r = Math.random();
        let acc = 0;
        for (let i = 0; i < NUM_ACTIONS; i++) {
          acc += probs[i];
          if (r <= acc || i === NUM_ACTIONS - 1) { action = i; break; }
        }
      }
      return { action, logits, probs };
    }
  }

  class AIPlayerController {
    constructor(options = {}) {
      this.net = new ActorGRUNet(options.weights || null);
      this.tracker = new VisitTracker(8, 16);
      this.enabled = false;
      this.greedy = options.greedy !== false;
      this.temperature = options.temperature != null ? options.temperature : 0.4;
      this.maxEpisodeSteps = options.maxEpisodeSteps || 1500;
      this._boundWorld = null;
      this._lastWorldF = -1;
      this._pendingAction = 0;
      this._subFrame = 0;
      this._prevState = 0;
      this._sawHammerReset = false;
      this._hammerFired = false;
      this._prevBreakables = 0;
      this._stepCount = 0;
      this.lastAction = 0;
    }

    loadWeights(json) {
      this.net.load(json);
      this.resetEpisode(this._boundWorld);
    }

    hasWeights() {
      return this.net.loaded;
    }

    resetEpisode(world) {
      this._boundWorld = world || null;
      this._lastWorldF = world ? world.f : -1;
      if (world) {
        this.tracker.reset(world.rows, world.cols);
        this.tracker.mark(world.player.row, world.player.col);
        this._prevBreakables = typeof world.countBreakables === "function" ? world.countBreakables() : 0;
      } else {
        this._prevBreakables = 0;
      }
      this.net.resetHidden();
      this._pendingAction = 0;
      this._subFrame = 0;
      this._prevState = world ? world.player.state : 0;
      this._sawHammerReset = false;
      this._hammerFired = false;
      this._stepCount = 0;
      this.lastAction = 0;
    }

    getBitsForFrame(world) {
      if (!this.enabled || !this.net.loaded || !world) return 0;

      if (world !== this._boundWorld || world.f < this._lastWorldF) {
        this.resetEpisode(world);
      }
      if (world.introActive || world.playerDead || world.tryAgainActive ||
          world.stageCleared || (world.battleManager && world.battleManager.ended)) {
        this._lastWorldF = world.f;
        return 0;
      }

      const p = world.player;
      const curBreak = typeof world.countBreakables === "function" ? world.countBreakables() : 0;
      if (curBreak < this._prevBreakables) {
        this.tracker.decayObs(0.45);
        this._prevBreakables = curBreak;
      }

      // 操作不能硬直中は一切入力せず、復帰した瞬間に推論する（学習時 Semi-MDP と完全同期）
      if (isUncontrollableState(p.state)) {
        if (p.state !== 15 && p.state !== 16) {
          this.tracker.mark(p.row, p.col);
        }
        this._prevState = p.state;
        this._subFrame = MAX_FRAME_SKIP; // 復帰フレームで即推論させる
        this._lastWorldF = world.f;
        return 0;
      }

      const needDecision = this._subFrame === 0 ||
        this._subFrame >= MAX_FRAME_SKIP ||
        (this._prevState === 6 && p.state === 2 && p.prom >= 31) ||
        (this._pendingAction === 5 && this._hammerFired);

      if (needDecision) {
        if (p.state !== 15 && p.state !== 16) {
          this.tracker.mark(p.row, p.col);
        }
        const obs = encodeObservation(world, this.tracker, this._stepCount / this.maxEpisodeSteps);
        const res = this.net.forward(obs.grid, obs.scalar, {
          greedy: this.greedy,
          temperature: this.temperature
        });
        this._pendingAction = res.action;
        this.lastAction = res.action;
        this._subFrame = 0;
        this._sawHammerReset = false;
        this._hammerFired = false;
        this._stepCount += 1;
      }

      let bits = 0;
      if (this._pendingAction === 5) {
        if (!this._hammerFired) {
          if (p.prevHammer && !this._sawHammerReset) {
            bits = 0;
            this._sawHammerReset = true;
          } else {
            bits = HAMMER;
            this._hammerFired = true;
          }
        }
      } else {
        bits = ACTION_TO_BITS[this._pendingAction] || 0;
      }

      this._prevState = p.state;
      this._subFrame += 1;
      this._lastWorldF = world.f;
      return bits;
    }
  }

  const api = {
    MAX_ROWS,
    MAX_COLS,
    CENTER_COL,
    GRID_CHANNELS,
    SCALAR_DIM,
    NUM_ACTIONS,
    MAX_FRAME_SKIP,
    ACTION_TO_BITS,
    ACTION_NAMES,
    isUncontrollableState,
    VisitTracker,
    encodeObservation,
    stepWorldActionBatch,
    ActorGRUNet,
    AIPlayerController
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    root.BreakerAI = Object.assign(root.BreakerAI || {}, api);
  }
})(typeof globalThis !== "undefined" ? globalThis : window);
