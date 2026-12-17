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

  function buildRealStagePools() {
    const easy = [];
    const mid = [];
    const hard = [];

    const EASY_TEST = new Set(["hammerDemo", "doorDemo", "pillarDemo"]);
    const EASY_NORMAL = new Set(["1", "4"]);
    const HARD_NORMAL = new Set(["5", "6", "7", "8", "9", "11"]);

    for (const key of Object.keys(TEST_STAGES)) {
      const cfg = TEST_STAGES[key];
      if (countClearTargetsInConfig(cfg) <= 0) continue;
      const item = { name: "test:" + key, cfg };
      if (EASY_TEST.has(key)) easy.push(item);
      else mid.push(item);
    }

    for (const key of Object.keys(NORMAL_STAGES)) {
      const cfg = NORMAL_STAGES[key];
      if (countClearTargetsInConfig(cfg) <= 0) continue;
      const item = { name: "normal:" + key, cfg };
      if (EASY_NORMAL.has(key)) easy.push(item);
      else if (HARD_NORMAL.has(key)) hard.push(item);
      else mid.push(item);
    }

    return {
      easy,
      easyMid: easy.concat(mid),
      all: easy.concat(mid, hard)
    };
  }

  const REAL_POOLS = buildRealStagePools();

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

  function checkClearable(grid, rows, cols, startRow, startCol) {
    const minC = EDGE_SAFE_COLS;
    const maxC = cols - EDGE_SAFE_COLS - 1;
    const visited = new Set();
    const keyOf = (r, c) => r * cols + c;
    const queue = [[startRow, startCol]];
    visited.add(keyOf(startRow, startCol));

    const canStand = (r, c) => {
      const t = grid[r][c];
      if (t === TILE.DRUM) return false;
      if (r === rows - 1) return true;
      const b = grid[r + 1][c];
      if (isHoleTile(t)) return false;
      if (t === TILE.LADDER && b === TILE.LADDER) return false;
      if (t === TILE.BREAK_LADDER && b === TILE.BREAK_LADDER) return false;
      if (t === TILE.SAND_LADDER && b === TILE.SAND_LADDER) return false;
      return true;
    };

    while (queue.length > 0) {
      const [r, c] = queue.shift();
      const t = grid[r][c];
      const below = r < rows - 1 ? grid[r + 1][c] : TILE.EMPTY;

      const onPlayerLadder = (t === TILE.LADDER || t === TILE.BREAK_LADDER);
      if (canStand(r, c) || onPlayerLadder) {
        for (const dc of [-1, 1]) {
          const nc = (c + dc + cols) % cols;
          const nt = grid[r][nc];
          if (nt === TILE.DRUM) continue;
          const nk = keyOf(r, nc);
          if (!visited.has(nk)) {
            if (canStand(r, nc) ||
                (r < rows - 1 && (nt === TILE.LADDER || nt === TILE.BREAK_LADDER) && grid[r + 1][nc] === nt) ||
                isHoleTile(nt)) {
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

      if (r > 0 && (t === TILE.LADDER || t === TILE.BREAK_LADDER) && grid[r - 1][c] !== TILE.DRUM) {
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

  // 超初級（lvl < 0.15）：14x6、敵なし、通常ハシゴ、壁1を2〜4個
  function generateIntroPuzzle(level, rand) {
    const rows = 6;
    const cols = 14;
    const minC = EDGE_SAFE_COLS;
    const maxC = cols - EDGE_SAFE_COLS - 1;
    const grid = createGrid(rows, cols);

    const minRow = level < 0.06 ? 4 : (level < 0.11 ? 2 : 0);
    for (let r = Math.max(1, minRow + 1); r < rows; r++) {
      const c1 = randInt(minC, minC + 3, rand);
      const c2 = randInt(maxC - 3, maxC, rand);
      grid[r][c1] = TILE.LADDER;
      if (Math.abs(c2 - c1) >= 2) grid[r][c2] = TILE.LADDER;
    }

    const startRow = rand() < 0.55 ? rows - 1 : randInt(minRow, rows - 1, rand);
    const freeStart = [];
    for (let c = minC; c <= maxC; c++) {
      if (grid[startRow][c] === TILE.EMPTY) freeStart.push(c);
    }
    const pCol = pick(freeStart, rand);

    const wallCount = level < 0.06 ? 2 : randInt(3, 4, rand);
    const cand = [];
    for (let r = minRow; r < rows; r++) {
      for (let c = minC; c <= maxC; c++) {
        if (grid[r][c] === TILE.EMPTY && !(r === startRow && c === pCol)) {
          cand.push([r, c]);
        }
      }
    }
    shuffle(cand, rand);
    for (let i = 0; i < Math.min(wallCount, cand.length); i++) {
      grid[cand[i][0]][cand[i][1]] = TILE.WALL_1;
    }

    return {
      name: "gen:intro",
      isReal: false,
      category: "intro",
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

  // 壊せるハシゴを登り切って上段を壊してから下に崩すパズル（Stage 2, 6 対策）
  function generateBreakLadderClimbPuzzle(level, rand) {
    const rows = 6;
    const cols = pick([14, 16], rand);
    const minC = EDGE_SAFE_COLS;
    const maxC = cols - EDGE_SAFE_COLS - 1;
    const grid = createGrid(rows, cols);

    const midC = randInt(minC + 3, maxC - 3, rand);
    // 1段目にドラム缶で囲った孤立部屋を作り、2..5段の壊せるハシゴでしか登れないようにする
    grid[1][midC - 2] = TILE.DRUM;
    grid[1][midC + 2] = TILE.DRUM;
    grid[1][midC - 1] = level > 0.5 ? TILE.WALL_2 : TILE.WALL_1;
    grid[1][midC + 1] = TILE.WALL_1;

    for (let r = 2; r < rows; r++) {
      grid[r][midC] = TILE.BREAK_LADDER;
    }

    // 周囲の別の段にも少し壁や通常ハシゴ・穴を置く
    const otherLad = midC <= Math.floor(cols / 2) ? maxC : minC;
    for (let r = 3; r < rows; r++) grid[r][otherLad] = TILE.LADDER;
    grid[rows - 1][otherLad === maxC ? minC + 1 : maxC - 1] = TILE.WALL_1;

    const pCol = minC;
    const enemyCnt = level > 0.45 ? randInt(1, 2, rand) : 0;
    return {
      name: "gen:break_climb",
      isReal: false,
      category: "gadget",
      cfg: {
        stageNumber: 1,
        cols,
        rows,
        tiles: gridToTiles(grid, rows, cols),
        player: { x: pCol * 16, y: rows * 32, dir: RIGHT },
        hunter: null,
        enemies: addRandomEnemies(grid, rows, cols, rows - 1, pCol, enemyCnt, rand, false),
        orb: false
      }
    };
  }

  // ドラム缶隔壁・端ループ・穴落ち迂回パズル（Stage 1, 7, 10 対策）
  function generateLoopDrumPuzzle(level, rand) {
    const rows = pick([6, 8], rand);
    const cols = pick([14, 16, 18], rand);
    const minC = EDGE_SAFE_COLS;
    const maxC = cols - EDGE_SAFE_COLS - 1;
    const grid = createGrid(rows, cols);

    const wallCol = Math.floor(cols / 2);
    // 下3段にドラム缶の隔壁を立てて、端ループまたは上からの穴落ちで反対側へ行く構造
    for (let r = rows - 3; r < rows; r++) {
      grid[r][wallCol] = TILE.DRUM;
    }

    const leftLad = randInt(minC, wallCol - 2, rand);
    const rightLad = randInt(wallCol + 2, maxC, rand);
    for (let r = 1; r < rows; r++) {
      if (r >= rows - 2 || rand() < 0.7) grid[r][leftLad] = TILE.LADDER;
      if (r >= rows - 3 || rand() < 0.7) grid[r][rightLad] = TILE.LADDER;
    }

    // 穴を作って上から落ちて中段へ降りられるルートも作る
    const holeCol = rand() < 0.5 ? wallCol - 1 : wallCol + 1;
    if (grid[rows - 3][holeCol] === TILE.EMPTY) {
      grid[rows - 3][holeCol] = TILE.HOLE;
    }

    const wallChoices = level > 0.5 ? [TILE.WALL_1, TILE.WALL_2] : [TILE.WALL_1];
    grid[rows - 1][wallCol + 1] = pick(wallChoices, rand);
    grid[rows - 2][wallCol - 1] = pick(wallChoices, rand);
    grid[rows - 1][maxC] = TILE.WALL_1;
    if (grid[rows - 3][wallCol + 2] === TILE.EMPTY) grid[rows - 3][wallCol + 2] = TILE.WALL_1;

    const pCol = minC;
    if (!checkClearable(grid, rows, cols, rows - 1, pCol)) {
      return generateIntroPuzzle(level, rand);
    }

    return {
      name: "gen:loop_drum",
      isReal: false,
      category: "gadget",
      cfg: {
        stageNumber: 1,
        cols,
        rows,
        tiles: gridToTiles(grid, rows, cols),
        player: { x: pCol * 16, y: rows * 32, dir: RIGHT },
        hunter: level > 0.55 && rand() < 0.35 ? { x: rightLad * 16, y: 64, dir: LEFT } : null,
        enemies: addRandomEnemies(grid, rows, cols, rows - 1, pCol, level > 0.4 ? randInt(1, 2, rand) : 1, rand, level > 0.5),
        orb: false
      }
    };
  }

  // 崖をなくした滑らかな連続難易度の汎用パズル（lvl >= 0.15）
  function generateBasicPuzzle(level, rand) {
    const rows = level < 0.45 ? 6 : (level < 0.72 ? pick([6, 8], rand) : pick([6, 8, 10], rand));
    const cols = level < 0.35
      ? pick([14, 16], rand)
      : (level < 0.70 ? pick([14, 16, 18], rand) : pick([16, 18, 20, 24], rand));
    const minC = EDGE_SAFE_COLS;
    const maxC = cols - EDGE_SAFE_COLS - 1;

    for (let attempt = 0; attempt < 25; attempt++) {
      const grid = createGrid(rows, cols);

      for (let r = 1; r < rows; r++) {
        const cnt = cols >= 20 ? randInt(2, 3, rand) : (rand() < 0.35 ? 1 : 2);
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

      const minTargets = Math.max(3, Math.round(2 + level * 5));
      const maxTargets = Math.max(minTargets + 1, Math.round(4 + level * 9));
      const targetNum = randInt(minTargets, maxTargets, rand);

      const freeAll = [];
      for (let r = 0; r < rows; r++) {
        for (let c = minC; c <= maxC; c++) {
          if (grid[r][c] === TILE.EMPTY && !(r === startRow && c === pCol)) {
            freeAll.push([r, c]);
          }
        }
      }
      shuffle(freeAll, rand);

      let wallChoices = [TILE.WALL_1, TILE.WALL_1, TILE.WALL_2];
      if (level >= 0.35 && level < 0.60) wallChoices = [TILE.WALL_1, TILE.WALL_2, TILE.WALL_2, TILE.WALL_3];
      else if (level >= 0.60) wallChoices = [TILE.WALL_1, TILE.WALL_2, TILE.WALL_3];

      const placedWalls = [];
      let placedTargets = 0;
      for (let i = 0; i < freeAll.length && placedTargets < targetNum; i++) {
        const [r, c] = freeAll[i];
        if (level >= 0.25 && r >= 1 && rand() < 0.16 && grid[r - 1][c] === TILE.EMPTY) {
          grid[r][c] = TILE.BREAK_LADDER;
        } else {
          grid[r][c] = pick(wallChoices, rand);
          placedWalls.push([r, c]);
        }
        placedTargets += 1;
      }

      const freeRemain = freeAll.slice(placedTargets);
      const drumCnt = randInt(level < 0.3 ? 0 : 1, Math.min(4, Math.round(1 + level * 3.5)), rand);
      const holeCnt = randInt(0, Math.round(level * 3), rand);
      const bombCnt = randInt(1, level < 0.4 ? 2 : 3, rand);
      const doorCnt = level < 0.40 ? 0 : randInt(0, 2, rand);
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

      // 爆弾は50%で壁の隣に置いて連鎖破壊パズルを作る
      let bombsPlaced = 0;
      for (let i = 0; i < placedWalls.length && bombsPlaced < bombCnt; i++) {
        if (rand() >= 0.5) continue;
        const [wr, wc] = placedWalls[i];
        const sideC = rand() < 0.5 ? wc - 1 : wc + 1;
        if (sideC >= minC && sideC <= maxC && grid[wr][sideC] === TILE.EMPTY && !(wr === startRow && sideC === pCol)) {
          grid[wr][sideC] = TILE.BOMB;
          bombsPlaced += 1;
        }
      }
      for (; bombsPlaced < bombCnt && ptr < freeRemain.length; ptr++) {
        const [r, c] = freeRemain[ptr];
        if (grid[r][c] !== TILE.EMPTY) continue;
        if (level >= 0.55 && rand() < 0.25 && timedBombs.length === 0) {
          grid[r][c] = TILE.TIMED_BOMB;
          timedBombs.push({ row: r, col: c, sec: pick([15, 30, 45], rand) });
        } else {
          grid[r][c] = TILE.BOMB;
        }
        bombsPlaced += 1;
      }

      for (let i = 0; i < doorCnt && ptr < freeRemain.length; i++, ptr++) {
        const [r, c] = freeRemain[ptr];
        if (grid[r][c] === TILE.EMPTY) grid[r][c] = TILE.DOOR;
      }
      if (level >= 0.50 && ptr < freeRemain.length && rand() < 0.15) {
        const [r, c] = freeRemain[ptr++];
        if (r >= 1 && grid[r][c] === TILE.EMPTY && grid[r - 1][c] === TILE.EMPTY) {
          grid[r][c] = TILE.SAND_LADDER;
        }
      }

      if (!checkClearable(grid, rows, cols, startRow, pCol)) continue;

      let enemyCnt = 0;
      if (level >= 0.15 && level < 0.35) enemyCnt = rand() < 0.7 ? 1 : 0;
      else if (level >= 0.35 && level < 0.60) enemyCnt = randInt(1, 2, rand);
      else if (level >= 0.60 && level < 0.80) enemyCnt = randInt(1, 3, rand);
      else if (level >= 0.80) enemyCnt = randInt(2, 4, rand);

      const enemies = addRandomEnemies(grid, rows, cols, startRow, pCol, enemyCnt, rand, level >= 0.45);

      let hunter = null;
      const hunterProb = level >= 0.40 ? (0.15 + 0.25 * Math.min(1, (level - 0.40) / 0.60)) : 0;
      if (rand() < hunterProb) {
        const hRow = randInt(0, rows - 1, rand);
        const hCol = randInt(minC, maxC, rand);
        if (!(hRow === startRow && hCol === pCol) && grid[hRow][hCol] !== TILE.DRUM) {
          hunter = { x: hCol * 16, y: (hRow + 1) * 32, dir: rand() < 0.5 ? LEFT : RIGHT };
        }
      }

      const orbProb = level >= 0.62 ? (0.15 + 0.25 * Math.min(1, (level - 0.62) / 0.38)) : 0;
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
        orb: rand() < orbProb,
        orbFast: level >= 0.82 && rand() < 0.2
      };
      if (countClearTargetsInConfig(cfg) > 0) {
        return { name: "gen:basic", isReal: false, category: "basic", cfg };
      }
    }
    return null;
  }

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
    for (let r = 2; r < rows; r++) grid[r][ladCol] = TILE.LADDER;

    const baseRow = randInt(2, rows - 1, rand);
    for (let i = 0; i < 3 && pCols.length > 0; i++) {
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
    grid[rows - 2][guCol] = level > 0.55 ? TILE.WALL_2 : TILE.WALL_1;

    let pCol = minC;
    for (let c = minC; c <= maxC; c++) {
      if (grid[rows - 1][c] === TILE.EMPTY) { pCol = c; break; }
    }

    const enemyCnt = level > 0.55 ? randInt(1, 2, rand) : 0;
    return {
      name: "gen:pillar",
      isReal: false,
      category: "gadget",
      cfg: {
        stageNumber: 1,
        cols,
        rows,
        tiles: gridToTiles(grid, rows, cols),
        player: { x: pCol * 16, y: rows * 32, dir: RIGHT },
        hunter: null,
        enemies: addRandomEnemies(grid, rows, cols, rows - 1, pCol, enemyCnt, rand, false),
        orb: false
      }
    };
  }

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
    grid[startRow][bombCol + side] = TILE.WALL_1;

    const bottomTargets = randInt(1, 3, rand);
    for (let i = 0; i < bottomTargets; i++) {
      const bc = minC + 1 + i * 2;
      if (bc <= maxC) grid[rows - 1][bc] = level > 0.7 ? TILE.WALL_2 : TILE.WALL_1;
    }

    return {
      name: "gen:knockdown_warp",
      isReal: false,
      category: "gadget",
      cfg: {
        stageNumber: 1,
        cols,
        rows,
        tiles: gridToTiles(grid, rows, cols),
        player: { x: pCol * 16, y: (startRow + 1) * 32, dir: side > 0 ? RIGHT : LEFT },
        hunter: level > 0.7 && rand() < 0.3 ? { x: minC * 16, y: rows * 32, dir: RIGHT } : null,
        enemies: level > 0.7 ? addRandomEnemies(grid, rows, cols, startRow, pCol, 1, rand, false) : [],
        orb: false
      }
    };
  }

  function generateKeyShoePuzzle(level, rand) {
    const rows = pick([6, 8], rand);
    const cols = pick([16, 18, 20], rand);
    const minC = EDGE_SAFE_COLS;
    const maxC = cols - EDGE_SAFE_COLS - 1;
    const grid = createGrid(rows, cols);

    const flyRow = randInt(1, rows - 2, rand);
    const ladCol = minC + 1;
    for (let r = flyRow + 1; r < rows; r++) grid[r][ladCol] = TILE.LADDER;

    const gapStart = minC + 4;
    const gapLen = randInt(2, 3, rand);
    for (let dc = 0; dc < gapLen && gapStart + dc <= maxC - 2; dc++) {
      grid[flyRow][gapStart + dc] = TILE.HOLE;
    }

    const farCol = Math.min(maxC - 1, gapStart + gapLen);
    grid[flyRow][farCol] = level > 0.6 ? TILE.WALL_2 : TILE.WALL_1;
    if (farCol + 1 <= maxC) grid[flyRow][farCol + 1] = TILE.DRUM;

    grid[flyRow][minC + 2] = TILE.SHOE_POD;
    const keyCount = level < 0.45 ? 1 : randInt(1, 2, rand);
    for (let k = 0; k < keyCount; k++) {
      const kr = k === 0 ? rows - 1 : flyRow;
      const kc = minC + 3;
      if (grid[kr][kc] === TILE.EMPTY) grid[kr][kc] = TILE.KEY;
    }

    return {
      name: "gen:key_shoe",
      isReal: false,
      category: "gadget",
      cfg: {
        stageNumber: 1,
        cols,
        rows,
        tiles: gridToTiles(grid, rows, cols),
        player: { x: minC * 16, y: rows * 32, dir: RIGHT },
        hunter: null,
        enemies: level > 0.6 ? addRandomEnemies(grid, rows, cols, rows - 1, minC, 1, rand, false) : [],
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
      // 破壊的忘却防止：curr >= 0.25 以降は 22% の確率で過去の難易度を復習
      let lvl = this.level;
      if (lvl >= 0.25 && this.rand() < 0.22) {
        lvl = this.rand() * lvl;
      }

      if (lvl < 0.15) {
        return generateIntroPuzzle(lvl, this.rand);
      }

      // 既存ステージの段階解放（比率を従来より高め、本番スキルをしっかり育てる）
      const realProb = lvl < 0.35 ? 0.32 : (lvl < 0.60 ? 0.40 : 0.48);
      if (REAL_POOLS.all.length > 0 && this.rand() < realProb) {
        let pool = REAL_POOLS.easy;
        if (lvl >= 0.35 && lvl < 0.60 && REAL_POOLS.easyMid.length > 0) pool = REAL_POOLS.easyMid;
        else if (lvl >= 0.60) pool = REAL_POOLS.all;
        const picked = pick(pool, this.rand);
        return { name: picked.name, isReal: true, category: "real", cfg: picked.cfg };
      }

      // ギミック＆パズル特化（壊せるハシゴ崩し・ループドラム缶・鉄柱・靴・落下ワープ）
      if (lvl >= 0.25 && this.rand() < 0.35) {
        const sub = this.rand();
        if (lvl < 0.35) {
          return sub < 0.5
            ? generateBreakLadderClimbPuzzle(lvl, this.rand)
            : generatePillarPuzzle(lvl, this.rand);
        }
        if (lvl < 0.50) {
          if (sub < 0.34) return generateBreakLadderClimbPuzzle(lvl, this.rand);
          if (sub < 0.68) return generateLoopDrumPuzzle(lvl, this.rand);
          return this.rand() < 0.5 ? generatePillarPuzzle(lvl, this.rand) : generateKeyShoePuzzle(lvl, this.rand);
        }
        if (sub < 0.24) return generateBreakLadderClimbPuzzle(lvl, this.rand);
        if (sub < 0.48) return generateLoopDrumPuzzle(lvl, this.rand);
        if (sub < 0.68) return generatePillarPuzzle(lvl, this.rand);
        if (sub < 0.85) return generateKeyShoePuzzle(lvl, this.rand);
        return generateKnockdownWarpPuzzle(lvl, this.rand);
      }

      const basic = generateBasicPuzzle(lvl, this.rand);
      if (basic) return basic;
      return generateIntroPuzzle(lvl, this.rand);
    }
  }

  module.exports = {
    REAL_POOLS,
    CurriculumStageSampler,
    generateIntroPuzzle,
    generateBreakLadderClimbPuzzle,
    generateLoopDrumPuzzle,
    generateBasicPuzzle,
    generatePillarPuzzle,
    generateKnockdownWarpPuzzle,
    generateKeyShoePuzzle
  };
})(typeof globalThis !== "undefined" ? globalThis : window);
