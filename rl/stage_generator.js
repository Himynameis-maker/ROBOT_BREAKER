(function (root) {
  "use strict";

  const path = require("path");
  const C = require(path.join(__dirname, "../src/constants.js"));
  const {
    RIGHT,
    LEFT,
    EDGE_SAFE_COLS = 2,
    TILE,
    isClearTargetTile,
    isLadderTile,
    isHoleTile
  } = C;

  let TEST_STAGES = {};
  try {
    const stMod = require(path.join(__dirname, "../data/stages.js"));
    if (stMod && stMod.STAGES) TEST_STAGES = stMod.STAGES;
  } catch (_) {}

  const NORMAL_STAGE_FILES = [
    "stages_01_10.js",
    "stages_11_20.js",
    "stages_21_30.js",
    "stages_31_40.js",
    "stages_41_50.js"
  ];
  for (const fname of NORMAL_STAGE_FILES) {
    try {
      require(path.join(__dirname, "../data", fname));
    } catch (_) {}
  }
  const NORMAL_STAGES = root.BreakerNormalStages || {};

  function countClearTargetsInConfig(cfg) {
    if (!cfg || !Array.isArray(cfg.tiles)) return 0;
    let cnt = 0;
    for (let i = 0; i < cfg.tiles.length; i++) {
      if (isClearTargetTile(cfg.tiles[i][2])) cnt += 1;
    }
    return cnt;
  }

  function buildRealStagePool() {
    const easy = [];
    const hard = [];

    for (const key of Object.keys(TEST_STAGES)) {
      const cfg = TEST_STAGES[key];
      const cnt = countClearTargetsInConfig(cfg);
      if (cnt <= 0) continue;
      const item = { name: "test:" + key, cfg, targetCount: cnt };
      if (cnt <= 6 && (!cfg.enemies || cfg.enemies.length <= 2)) easy.push(item);
      else hard.push(item);
    }

    for (const key of Object.keys(NORMAL_STAGES)) {
      const cfg = NORMAL_STAGES[key];
      const cnt = countClearTargetsInConfig(cfg);
      if (cnt <= 0) continue;
      const item = { name: "normal:" + key, cfg, targetCount: cnt };
      if (cnt <= 8 && (!cfg.enemies || cfg.enemies.length <= 2) && !cfg.hunter) easy.push(item);
      else hard.push(item);
    }

    return { easy, hard, all: easy.concat(hard) };
  }

  const REAL_POOL = buildRealStagePool();

  function makeRng(seed) {
    let s = (seed >>> 0) || 123456789;
    return function rand() {
      s ^= s << 13;
      s >>>= 0;
      s ^= s >>> 17;
      s ^= s << 5;
      s >>>= 0;
      return (s >>> 0) / 4294967296;
    };
  }

  function randInt(min, max, rand) {
    return min + Math.floor(rand() * (max - min + 1));
  }

  function pick(arr, rand) {
    return arr[Math.floor(rand() * arr.length)];
  }

  function shuffle(arr, rand) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(rand() * (i + 1));
      const tmp = arr[i];
      arr[i] = arr[j];
      arr[j] = tmp;
    }
    return arr;
  }

  function createGrid(rows, cols) {
    const g = [];
    for (let r = 0; r < rows; r++) {
      g.push(new Uint8Array(cols));
    }
    return g;
  }

  function checkClearable(grid, rows, cols, startRow, startCol, options = {}) {
    const minC = EDGE_SAFE_COLS;
    const maxC = cols - EDGE_SAFE_COLS - 1;
    const allowShoes = !!options.hasShoesAccess;

    const work = grid.map(r => new Uint8Array(r));
    const visited = new Set();
    const keyOf = (r, c) => r * cols + c;
    const queue = [[startRow, startCol]];
    visited.add(keyOf(startRow, startCol));

    const canStand = (r, c) => {
      const t = work[r][c];
      if (t === TILE.DRUM) return false;
      if (r === rows - 1) return true;
      const b = work[r + 1][c];
      if (isHoleTile(t)) return false;
      if (t === TILE.LADDER && b === TILE.LADDER) return false;
      if (t === TILE.BREAK_LADDER && b === TILE.BREAK_LADDER) return false;
      if (t === TILE.SAND_LADDER && b === TILE.SAND_LADDER) return false;
      return true;
    };

    while (queue.length > 0) {
      const [r, c] = queue.shift();
      const t = work[r][c];
      const below = r < rows - 1 ? work[r + 1][c] : TILE.EMPTY;

      const onPlayerLadder = (t === TILE.LADDER || t === TILE.BREAK_LADDER);
      if (canStand(r, c) || onPlayerLadder || allowShoes) {
        for (const dc of [-1, 1]) {
          const nc = (c + dc + cols) % cols;
          const nt = work[r][nc];
          if (nt === TILE.DRUM) continue;
          const nk = keyOf(r, nc);
          if (!visited.has(nk)) {
            if (canStand(r, nc) ||
                (r < rows - 1 && (nt === TILE.LADDER || nt === TILE.BREAK_LADDER) && work[r + 1][nc] === nt) ||
                isHoleTile(nt) ||
                allowShoes) {
              visited.add(nk);
              queue.push([r, nc]);
            }
          }
        }
      }

      const fallsHere = r < rows - 1 && (
        isHoleTile(t) ||
        (t === TILE.SAND_LADDER && below === TILE.SAND_LADDER)
      );
      if (fallsHere && below !== TILE.DRUM) {
        const dk = keyOf(r + 1, c);
        if (!visited.has(dk)) {
          visited.add(dk);
          queue.push([r + 1, c]);
        }
      }

      if (r > 0 && (t === TILE.LADDER || t === TILE.BREAK_LADDER) && work[r - 1][c] !== TILE.DRUM) {
        const uk = keyOf(r - 1, c);
        if (!visited.has(uk)) {
          visited.add(uk);
          queue.push([r - 1, c]);
        }
      }
      if (r < rows - 1 && (below === TILE.LADDER || below === TILE.BREAK_LADDER) && below !== TILE.DRUM) {
        const dk = keyOf(r + 1, c);
        if (!visited.has(dk)) {
          visited.add(dk);
          queue.push([r + 1, c]);
        }
      }

      if (t === TILE.PILLAR && r > 0 && work[r - 1][c] !== TILE.DRUM) {
        const uk = keyOf(r - 1, c);
        if (!visited.has(uk)) {
          visited.add(uk);
        }
      }
    }

    for (let r = 0; r < rows; r++) {
      for (let c = minC; c <= maxC; c++) {
        const t = grid[r][c];
        if (!isClearTargetTile(t)) continue;
        if (t === TILE.BREAK_LADDER) {
          let br = r;
          while (br < rows - 1 && grid[br + 1][c] === TILE.BREAK_LADDER) br += 1;
          if (!visited.has(keyOf(br, c)) && !visited.has(keyOf(r, c))) return false;
        } else {
          const directOk = visited.has(keyOf(r, c));
          const pillarBelowOk = r < rows - 1 && grid[r + 1][c] === TILE.PILLAR && visited.has(keyOf(r + 1, c));
          if (!directOk && !pillarBelowOk) return false;
        }
      }
    }
    return true;
  }

  function gridToTiles(grid, rows, cols) {
    const minC = EDGE_SAFE_COLS;
    const maxC = cols - EDGE_SAFE_COLS - 1;
    const tiles = [];
    for (let r = 0; r < rows; r++) {
      for (let c = minC; c <= maxC; c++) {
        if (grid[r][c] !== TILE.EMPTY) {
          tiles.push([r, c, grid[r][c]]);
        }
      }
    }
    return tiles;
  }

  function addRandomEnemies(grid, rows, cols, playerRow, playerCol, count, rand, includeBack = true) {
    const minC = EDGE_SAFE_COLS;
    const maxC = cols - EDGE_SAFE_COLS - 1;
    const spots = [];
    for (let r = 0; r < rows; r++) {
      for (let c = minC; c <= maxC; c++) {
        if (r === playerRow && Math.abs(c - playerCol) <= 3) continue;
        const t = grid[r][c];
        if (t === TILE.DRUM || isHoleTile(t) || t === TILE.DOOR) continue;
        if (r < rows - 1 && isLadderTile(t) && grid[r + 1][c] === t) continue;
        spots.push({ r, c });
      }
    }
    shuffle(spots, rand);
    const types = ["drone", "droneFast", "crawler"];
    const enemies = [];
    for (let i = 0; i < count && spots.length > 0; i++) {
      const sp = spots.pop();
      enemies.push({
        enemyType: pick(types, rand),
        isBack: includeBack && rand() < 0.3,
        x: sp.c * 16,
        y: (sp.r + 1) * 32,
        dir: rand() < 0.5 ? LEFT : RIGHT
      });
    }
    return enemies;
  }

  // 超初級（lvl < 0.15）：14x6、敵なし、通常ハシゴのみ、壁1を2〜4個
  function generateIntroPuzzle(level, rand) {
    const rows = 6;
    const cols = 14;
    const minC = EDGE_SAFE_COLS;
    const maxC = cols - EDGE_SAFE_COLS - 1;
    const grid = createGrid(rows, cols);

    // 各段に2本ずつ通常ハシゴを置いて必ず上下移動しやすくする
    for (let r = 1; r < rows; r++) {
      const c1 = randInt(minC, minC + 4, rand);
      const c2 = randInt(maxC - 4, maxC, rand);
      grid[r][c1] = TILE.LADDER;
      if (Math.abs(c2 - c1) >= 2) {
        grid[r][c2] = TILE.LADDER;
      }
    }

    const startRow = rand() < 0.5 ? rows - 1 : randInt(2, rows - 1, rand);
    const freeStart = [];
    for (let c = minC; c <= maxC; c++) {
      if (grid[startRow][c] === TILE.EMPTY) freeStart.push(c);
    }
    const pCol = pick(freeStart, rand);

    // 壁数：極序盤は2〜3個、少し慣れたら3〜5個
    const wallCount = level < 0.06 ? randInt(2, 3, rand) : randInt(3, 5, rand);
    const cand = [];
    for (let r = Math.max(0, startRow - 3); r < rows; r++) {
      for (let c = minC; c <= maxC; c++) {
        if (grid[r][c] === TILE.EMPTY && !(r === startRow && c === pCol)) {
          cand.push([r, c]);
        }
      }
    }
    shuffle(cand, rand);

    const limit = Math.min(wallCount, cand.length);
    for (let i = 0; i < limit; i++) {
      const [r, c] = cand[i];
      grid[r][c] = TILE.WALL_1;
    }

    return {
      name: "gen:intro",
      cfg: {
        stageNumber: 1,
        cols,
        rows,
        tiles: gridToTiles(grid, rows, cols),
        player: { x: pCol * 16, y: (startRow + 1) * 32, dir: rand() < 0.5 ? LEFT : RIGHT },
        hunter: null,
        enemies: [],
        orb: false
      }
    };
  }

  // 汎用パズル（lvl >= 0.15）
  function generateBasicPuzzle(level, rand) {
    const rows = level < 0.35 ? 6 : (level < 0.65 ? pick([6, 8], rand) : pick([6, 8, 10], rand));
    const cols = level < 0.35 ? pick([14, 16], rand) : (level < 0.65 ? pick([14, 16, 18], rand) : pick([14, 16, 18, 20, 24], rand));
    const minC = EDGE_SAFE_COLS;
    const maxC = cols - EDGE_SAFE_COLS - 1;

    for (let attempt = 0; attempt < 25; attempt++) {
      const grid = createGrid(rows, cols);

      // 骨格ハシゴは壊れない通常ハシゴで確保し、無意味な自滅詰みを防ぐ
      for (let r = 1; r < rows; r++) {
        const cnt = cols >= 20 ? randInt(2, 3, rand) : 2;
        const colsPool = [];
        for (let c = minC; c <= maxC; c++) colsPool.push(c);
        shuffle(colsPool, rand);
        const chosen = [];
        for (const c of colsPool) {
          if (chosen.some(pc => Math.abs(pc - c) <= 1)) continue;
          grid[r][c] = TILE.LADDER;
          chosen.push(c);
          if (chosen.length >= cnt) break;
        }
      }

      const startRow = rand() < 0.7 ? rows - 1 : randInt(1, rows - 1, rand);
      const freeCols = [];
      for (let c = minC; c <= maxC; c++) {
        if (grid[startRow][c] === TILE.EMPTY) freeCols.push(c);
      }
      if (freeCols.length === 0) continue;
      const pCol = pick(freeCols, rand);

      const targetNum = level < 0.3
        ? randInt(3, 6, rand)
        : (level < 0.6 ? randInt(5, 9, rand) : randInt(6, 13, rand));

      const freeAll = [];
      for (let r = 0; r < rows; r++) {
        for (let c = minC; c <= maxC; c++) {
          if (grid[r][c] === TILE.EMPTY && !(r === startRow && c === pCol)) {
            freeAll.push([r, c]);
          }
        }
      }
      shuffle(freeAll, rand);

      const wallChoices = level < 0.3
        ? [TILE.WALL_1, TILE.WALL_1, TILE.WALL_2]
        : (level < 0.6 ? [TILE.WALL_1, TILE.WALL_2] : [TILE.WALL_1, TILE.WALL_2, TILE.WALL_3]);

      let placedTargets = 0;
      for (let i = 0; i < freeAll.length && placedTargets < targetNum; i++) {
        const [r, c] = freeAll[i];
        if (level >= 0.25 && r >= 1 && rand() < 0.16 && grid[r - 1][c] === TILE.EMPTY) {
          grid[r][c] = TILE.BREAK_LADDER;
        } else {
          grid[r][c] = pick(wallChoices, rand);
        }
        placedTargets += 1;
      }

      const freeRemain = freeAll.slice(placedTargets);
      const drumCnt = level < 0.25 ? randInt(0, 1, rand) : randInt(1, Math.min(4, Math.floor(rows * 0.5)), rand);
      const holeCnt = level < 0.25 ? randInt(0, 1, rand) : randInt(0, 3, rand);
      const bombCnt = randInt(1, level < 0.4 ? 2 : 3, rand);
      const doorCnt = level < 0.35 ? 0 : randInt(0, 2, rand);
      const timedBombs = [];

      let ptr = 0;
      for (let i = 0; i < drumCnt && ptr < freeRemain.length; i++, ptr++) {
        const [r, c] = freeRemain[ptr];
        if (r < rows - 1 && isLadderTile(grid[r + 1][c])) continue;
        grid[r][c] = TILE.DRUM;
      }
      for (let i = 0; i < holeCnt && ptr < freeRemain.length; i++, ptr++) {
        const [r, c] = freeRemain[ptr];
        if (r >= rows - 1 || isLadderTile(grid[r + 1][c])) continue;
        grid[r][c] = TILE.HOLE;
      }
      for (let i = 0; i < bombCnt && ptr < freeRemain.length; i++, ptr++) {
        const [r, c] = freeRemain[ptr];
        if (level > 0.55 && rand() < 0.25 && timedBombs.length === 0) {
          grid[r][c] = TILE.TIMED_BOMB;
          timedBombs.push({ row: r, col: c, sec: pick([15, 30, 45], rand) });
        } else {
          grid[r][c] = TILE.BOMB;
        }
      }
      for (let i = 0; i < doorCnt && ptr < freeRemain.length; i++, ptr++) {
        const [r, c] = freeRemain[ptr];
        grid[r][c] = TILE.DOOR;
      }
      if (level >= 0.5 && ptr < freeRemain.length && rand() < 0.15) {
        const [r, c] = freeRemain[ptr++];
        if (r >= 1 && grid[r - 1][c] === TILE.EMPTY) grid[r][c] = TILE.SAND_LADDER;
      }

      if (!checkClearable(grid, rows, cols, startRow, pCol)) continue;

      let enemyCnt = 0;
      if (level >= 0.18 && level < 0.35) enemyCnt = rand() < 0.7 ? 1 : 0;
      else if (level >= 0.35 && level < 0.65) enemyCnt = randInt(1, 2, rand);
      else if (level >= 0.65) enemyCnt = randInt(1, 4, rand);

      const enemies = addRandomEnemies(grid, rows, cols, startRow, pCol, enemyCnt, rand, level >= 0.45);

      let hunter = null;
      if (level >= 0.45 && rand() < 0.3) {
        const hRow = randInt(0, rows - 1, rand);
        const hCol = randInt(minC, maxC, rand);
        if (!(hRow === startRow && hCol === pCol) && grid[hRow][hCol] !== TILE.DRUM) {
          hunter = { x: hCol * 16, y: (hRow + 1) * 32, dir: rand() < 0.5 ? LEFT : RIGHT };
        }
      }

      const tiles = gridToTiles(grid, rows, cols);
      const cfg = {
        stageNumber: 1,
        cols,
        rows,
        tiles,
        timedBombs,
        player: { x: pCol * 16, y: (startRow + 1) * 32, dir: rand() < 0.5 ? LEFT : RIGHT },
        hunter,
        enemies,
        orb: level >= 0.6 && rand() < 0.3,
        orbFast: level >= 0.8 && rand() < 0.2
      };
      if (countClearTargetsInConfig(cfg) > 0) {
        return { name: "gen:basic", cfg };
      }
    }
    return null;
  }

  // 鉄柱落とし特化パズル（lvl >= 0.25）
  function generatePillarPuzzle(level, rand) {
    const rows = pick([6, 8], rand);
    const cols = pick([14, 16, 18], rand);
    const minC = EDGE_SAFE_COLS;
    const maxC = cols - EDGE_SAFE_COLS - 1;
    const grid = createGrid(rows, cols);

    const pCols = [];
    for (let c = minC + 1; c <= maxC - 1; c++) pCols.push(c);
    shuffle(pCols, rand);

    const ladCol = pCols.pop();
    for (let r = 2; r < rows; r++) {
      grid[r][ladCol] = TILE.LADDER;
    }

    const gadgetCount = randInt(2, 3, rand);
    const baseRow = randInt(2, rows - 1, rand);
    for (let i = 0; i < gadgetCount && pCols.length > 0; i++) {
      const c = pCols.pop();
      const r = Math.max(1, Math.min(rows - 1, baseRow - (i % 2)));
      grid[r][c] = TILE.PILLAR;
      const abovePayload = pick([TILE.WALL_1, TILE.WALL_2, TILE.BOMB, TILE.DRUM], rand);
      grid[r - 1][c] = abovePayload;
      if (abovePayload === TILE.DRUM && c + 1 <= maxC && grid[r][c + 1] === TILE.EMPTY) {
        grid[r][c + 1] = TILE.WALL_1;
      }
    }

    const guCol = pCols.pop() || (minC + 1);
    grid[rows - 1][guCol] = TILE.PILLAR;
    grid[rows - 2][guCol] = level > 0.5 ? TILE.WALL_2 : TILE.WALL_1;

    let pCol = minC;
    for (let c = minC; c <= maxC; c++) {
      if (grid[rows - 1][c] === TILE.EMPTY) {
        pCol = c;
        break;
      }
    }

    const enemyCnt = level > 0.5 ? randInt(1, 2, rand) : 0;
    const enemies = addRandomEnemies(grid, rows, cols, rows - 1, pCol, enemyCnt, rand, false);
    return {
      name: "gen:pillar",
      cfg: {
        stageNumber: 1,
        cols,
        rows,
        tiles: gridToTiles(grid, rows, cols),
        player: { x: pCol * 16, y: rows * 32, dir: RIGHT },
        hunter: null,
        enemies,
        orb: false
      }
    };
  }

  // あえて落とされる（State 10 被弾跳ね落下）特化パズル（lvl >= 0.45）
  // 爆弾の隣に上段の壁を配置し、爆弾を叩いてそのまま爆風を受けると上段の壁を壊しつつ下段へワープできる
  function generateKnockdownWarpPuzzle(level, rand) {
    const rows = pick([6, 8], rand);
    const cols = pick([14, 16], rand);
    const minC = EDGE_SAFE_COLS;
    const maxC = cols - EDGE_SAFE_COLS - 1;
    const grid = createGrid(rows, cols);

    const startRow = randInt(1, Math.min(3, rows - 2), rand);
    const bombCol = randInt(minC + 2, maxC - 2, rand);

    grid[startRow][minC] = TILE.DRUM;
    grid[startRow][maxC] = TILE.DRUM;
    grid[startRow][bombCol] = TILE.BOMB;

    const side = rand() < 0.5 ? -1 : 1;
    const pCol = bombCol - side;
    const wallCol = bombCol + side;
    grid[startRow][wallCol] = TILE.WALL_1; // 爆弾の爆発連鎖で壊れる配置

    const bottomTargets = randInt(1, 3, rand);
    for (let i = 0; i < bottomTargets; i++) {
      const bc = minC + 1 + i * 2;
      if (bc <= maxC) {
        grid[rows - 1][bc] = level > 0.65 ? TILE.WALL_2 : TILE.WALL_1;
      }
    }

    return {
      name: "gen:knockdown_warp",
      cfg: {
        stageNumber: 1,
        cols,
        rows,
        tiles: gridToTiles(grid, rows, cols),
        player: { x: pCol * 16, y: (startRow + 1) * 32, dir: side > 0 ? RIGHT : LEFT },
        hunter: level > 0.65 && rand() < 0.35 ? { x: minC * 16, y: rows * 32, dir: RIGHT } : null,
        enemies: level > 0.65 ? addRandomEnemies(grid, rows, cols, startRow, pCol, 1, rand, false) : [],
        orb: false
      }
    };
  }

  // 鍵＆空飛ぶシューズ特化パズル（lvl >= 0.30）
  function generateKeyShoePuzzle(level, rand) {
    const rows = pick([6, 8], rand);
    const cols = pick([16, 18, 20], rand);
    const minC = EDGE_SAFE_COLS;
    const maxC = cols - EDGE_SAFE_COLS - 1;
    const grid = createGrid(rows, cols);

    const flyRow = randInt(1, rows - 2, rand);
    const ladCol = minC + 1;
    for (let r = flyRow + 1; r < rows; r++) {
      grid[r][ladCol] = TILE.LADDER;
    }

    const gapStart = minC + 4;
    const gapLen = randInt(2, 3, rand);
    for (let dc = 0; dc < gapLen && gapStart + dc <= maxC - 2; dc++) {
      grid[flyRow][gapStart + dc] = TILE.HOLE;
    }

    const farCol = Math.min(maxC - 1, gapStart + gapLen);
    grid[flyRow][farCol] = level > 0.55 ? TILE.WALL_2 : TILE.WALL_1;
    if (farCol + 1 <= maxC) {
      grid[flyRow][farCol + 1] = TILE.DRUM;
    }

    grid[flyRow][minC + 2] = TILE.SHOE_POD;
    const keyCount = level < 0.45 ? 1 : randInt(1, 2, rand);
    for (let k = 0; k < keyCount; k++) {
      const kr = k === 0 ? rows - 1 : flyRow;
      const kc = k === 0 ? (minC + 3) : (minC + 3);
      if (grid[kr][kc] === TILE.EMPTY) {
        grid[kr][kc] = TILE.KEY;
      }
    }

    return {
      name: "gen:key_shoe",
      cfg: {
        stageNumber: 1,
        cols,
        rows,
        tiles: gridToTiles(grid, rows, cols),
        player: { x: minC * 16, y: rows * 32, dir: RIGHT },
        hunter: null,
        enemies: level > 0.55 ? addRandomEnemies(grid, rows, cols, rows - 1, minC, 1, rand, false) : [],
        orb: false
      }
    };
  }

  class CurriculumStageSampler {
    constructor(seed = 1) {
      this.rand = makeRng(seed);
      this.level = 0.0;
    }

    setCurriculumLevel(lvl) {
      this.level = Math.max(0.0, Math.min(1.0, Number(lvl) || 0));
    }

    sample() {
      const r = this.rand();
      const lvl = this.level;

      // 段階 1: 超初級（壁2〜4個、敵なし、14x6）
      if (lvl < 0.15) {
        return generateIntroPuzzle(lvl, this.rand);
      }

      // 段階 2: 実在ステージを段階的に混ぜる
      if (REAL_POOL.all.length > 0) {
        const realProb = lvl < 0.4 ? 0.18 : 0.35;
        if (r < realProb) {
          const pool = (lvl < 0.48 && REAL_POOL.easy.length > 0) ? REAL_POOL.easy : REAL_POOL.all;
          const picked = pick(pool, this.rand);
          return { name: picked.name, cfg: picked.cfg };
        }
      }

      // 段階 3: ギミック特化ステージを実力に応じて解放
      const specialRoll = this.rand();
      if (lvl >= 0.25 && specialRoll < 0.35) {
        if (lvl < 0.30) {
          return generatePillarPuzzle(lvl, this.rand);
        }
        if (lvl < 0.45) {
          return this.rand() < 0.5
            ? generatePillarPuzzle(lvl, this.rand)
            : generateKeyShoePuzzle(lvl, this.rand);
        }
        const sub = this.rand();
        if (sub < 0.35) return generatePillarPuzzle(lvl, this.rand);
        if (sub < 0.68) return generateKnockdownWarpPuzzle(lvl, this.rand);
        return generateKeyShoePuzzle(lvl, this.rand);
      }

      const basic = generateBasicPuzzle(lvl, this.rand);
      if (basic) return basic;
      return generateIntroPuzzle(lvl, this.rand);
    }
  }

  module.exports = {
    REAL_POOL,
    CurriculumStageSampler,
    generateIntroPuzzle,
    generateBasicPuzzle,
    generatePillarPuzzle,
    generateKnockdownWarpPuzzle,
    generateKeyShoePuzzle
  };
})(typeof globalThis !== "undefined" ? globalThis : window);
