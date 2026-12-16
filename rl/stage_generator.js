(function (root) {
  "use strict";

  const path = require("path");
  const C = require(path.join(__dirname, "../src/constants.js"));
  const {
    RIGHT,
    LEFT,
    EDGE_SAFE_COLS = 2,
    TILE,
    isBreakableTile,
    isClearTargetTile,
    isLadderTile,
    isHoleTile
  } = C;

  // 既存テストステージ＆制作済み通常ステージを安全に読み込む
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
      const t = cfg.tiles[i][2];
      if (isClearTargetTile(t)) cnt += 1;
    }
    return cnt;
  }

  function buildRealStagePool() {
    const easy = [];
    const hard = [];

    for (const key of Object.keys(TEST_STAGES)) {
      const cfg = TEST_STAGES[key];
      const cnt = countClearTargetsInConfig(cfg);
      if (cnt <= 0) continue; // standard8 / wide10 / compact6 / u6 など破壊対象0は除外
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

  // 通常モード用（左右端ループ・穴落下・鉄柱落とし・爆弾連鎖・靴あり）簡易クリア可能性探索
  function checkClearable(grid, rows, cols, startRow, startCol, options = {}) {
    const minC = EDGE_SAFE_COLS;
    const maxC = cols - EDGE_SAFE_COLS - 1;
    const allowShoes = !!options.hasShoesAccess;

    // 鉄柱を叩くと上のタイルが落ちてくる点を考慮しつつ到達セルを広げる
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

      // 横移動（左右端ループ対応）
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

      // 穴落ち（または連続砂嵐ハシゴ落下）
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

      // ハシゴ昇降（砂嵐ハシゴはプレイヤー不可）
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

      // 鉄柱の下に到達できたら、上のタイルが落ちる展開も許可
      if (t === TILE.PILLAR && r > 0 && work[r - 1][c] !== TILE.DRUM) {
        const uk = keyOf(r - 1, c);
        if (!visited.has(uk)) {
          visited.add(uk);
        }
      }
    }

    // すべての破壊目標に直接または真下の鉄柱、もしくは横の爆弾で届くか判定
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
        if (r === playerRow && Math.abs(c - playerCol) <= 2) continue;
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
        isBack: includeBack && rand() < 0.35,
        x: sp.c * 16,
        y: (sp.r + 1) * 32,
        dir: rand() < 0.5 ? LEFT : RIGHT
      });
    }
    return enemies;
  }

  // Type A: 汎用パズル（壁・壊せるハシゴ・爆弾・鉄柱・ドア・穴・ドラム缶・時限爆弾）
  function generateBasicPuzzle(level, rand) {
    const rows = level < 0.25 ? pick([6, 8], rand) : pick([6, 8, 10], rand);
    const cols = level < 0.25 ? pick([14, 16], rand) : pick([14, 16, 18, 20, 24], rand);
    const minC = EDGE_SAFE_COLS;
    const maxC = cols - EDGE_SAFE_COLS - 1;

    for (let attempt = 0; attempt < 25; attempt++) {
      const grid = createGrid(rows, cols);

      // 各段に1〜3本のハシゴを設置（一部壊せるハシゴ・砂嵐ハシゴを含む）
      for (let r = 1; r < rows; r++) {
        const cnt = cols >= 20 ? randInt(2, 3, rand) : randInt(1, 2, rand);
        const colsPool = [];
        for (let c = minC; c <= maxC; c++) colsPool.push(c);
        shuffle(colsPool, rand);
        const chosen = [];
        for (const c of colsPool) {
          if (chosen.some(pc => Math.abs(pc - c) <= 1)) continue;
          let lTile = TILE.LADDER;
          if (level > 0.2 && rand() < 0.2) lTile = TILE.BREAK_LADDER;
          else if (level > 0.35 && rand() < 0.08) lTile = TILE.SAND_LADDER;
          grid[r][c] = lTile;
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

      // 壁1/2/3の個数は難易度に応じてスケール
      const targetNum = level < 0.2 ? randInt(2, 5, rand) : (level < 0.5 ? randInt(4, 9, rand) : randInt(5, 14, rand));
      const freeAll = [];
      for (let r = 0; r < rows; r++) {
        for (let c = minC; c <= maxC; c++) {
          if (grid[r][c] === TILE.EMPTY && !(r === startRow && c === pCol)) {
            freeAll.push([r, c]);
          }
        }
      }
      shuffle(freeAll, rand);

      const wallChoices = level < 0.2
        ? [TILE.WALL_1]
        : (level < 0.5 ? [TILE.WALL_1, TILE.WALL_2] : [TILE.WALL_1, TILE.WALL_2, TILE.WALL_3]);

      let placedTargets = 0;
      for (let i = 0; i < freeAll.length && placedTargets < targetNum; i++) {
        const [r, c] = freeAll[i];
        grid[r][c] = pick(wallChoices, rand);
        placedTargets += 1;
      }

      // 爆弾・鉄柱・穴・ドラム缶・ドアを段階的に配置
      const freeRemain = freeAll.slice(placedTargets);
      const drumCnt = level < 0.15 ? 0 : randInt(1, Math.min(4, Math.floor(rows * 0.6)), rand);
      const holeCnt = level < 0.15 ? 0 : randInt(0, 3, rand);
      const bombCnt = level < 0.2 ? (rand() < 0.4 ? 1 : 0) : randInt(1, 3, rand);
      const doorCnt = level < 0.3 ? 0 : randInt(0, 2, rand);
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
        if (level > 0.45 && rand() < 0.25 && timedBombs.length === 0) {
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

      if (level >= 0.2 && ptr < freeRemain.length && rand() < 0.6) {
        const [r, c] = freeRemain[ptr++];
        if (r >= 1 && grid[r - 1][c] !== TILE.LADDER && grid[r - 1][c] !== TILE.HOLE) {
          grid[r][c] = TILE.PILLAR;
        }
      }

      if (!checkClearable(grid, rows, cols, startRow, pCol)) continue;

      const enemyMax = level < 0.15 ? 0 : (level < 0.4 ? 2 : 4);
      const enemyCnt = enemyMax > 0 ? randInt(0, enemyMax, rand) : 0;
      const enemies = addRandomEnemies(grid, rows, cols, startRow, pCol, enemyCnt, rand, level >= 0.3);

      let hunter = null;
      if (level >= 0.35 && rand() < 0.35) {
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
        orb: level >= 0.45 && rand() < 0.35,
        orbFast: level >= 0.7 && rand() < 0.2
      };
      if (countClearTargetsInConfig(cfg) > 0) {
        return { name: "gen:basic", cfg };
      }
    }
    return null;
  }

  // Type B: 鉄柱落とし特化パズル（上段に孤立した壁・爆弾・鍵を鉄柱で下へ落として解く）
  function generatePillarPuzzle(level, rand) {
    const rows = pick([6, 8], rand);
    const cols = pick([14, 16, 18], rand);
    const minC = EDGE_SAFE_COLS;
    const maxC = cols - EDGE_SAFE_COLS - 1;
    const grid = createGrid(rows, cols);

    // 2〜3組の鉄柱落としギミックを中〜上段に仕込む（上段へ直接行くハシゴをわざと少なくする）
    const pCols = [];
    for (let c = minC + 1; c <= maxC - 1; c++) pCols.push(c);
    shuffle(pCols, rand);

    const gadgetCount = randInt(2, 3, rand);
    const ladCol = pCols.pop();
    for (let r = 2; r < rows; r++) {
      grid[r][ladCol] = TILE.LADDER;
    }

    const baseRow = randInt(2, rows - 1, rand);
    for (let i = 0; i < gadgetCount && pCols.length > 0; i++) {
      const c = pCols.pop();
      const r = Math.max(1, Math.min(rows - 1, baseRow - (i % 2)));
      grid[r][c] = TILE.PILLAR;
      const abovePayload = pick([TILE.WALL_1, TILE.WALL_2, TILE.BOMB, TILE.DRUM], rand);
      grid[r - 1][c] = abovePayload;
      // 上がドラム缶なら隣の段に壁を置いて敵を閉じ込めたり足場にする
      if (abovePayload === TILE.DRUM && c + 1 <= maxC && grid[r][c + 1] === TILE.EMPTY) {
        grid[r][c + 1] = TILE.WALL_1;
      }
      // 鉄柱を落とさないと辿り着けない上段の壁も混ぜる
      if (r - 1 > 0 && grid[r - 1][ladCol] === TILE.EMPTY) {
        grid[r - 1][ladCol] = TILE.WALL_1;
      }
    }

    // 必ず最低1つの破壊対象を鉄柱の真上に保証
    const guCol = pCols.pop() || (minC + 1);
    grid[rows - 1][guCol] = TILE.PILLAR;
    grid[rows - 2][guCol] = pick([TILE.WALL_1, TILE.WALL_2], rand);

    // 地面のプレイヤー
    let pCol = minC;
    for (let c = minC; c <= maxC; c++) {
      if (grid[rows - 1][c] === TILE.EMPTY) {
        pCol = c;
        break;
      }
    }

    const enemies = addRandomEnemies(grid, rows, cols, rows - 1, pCol, level > 0.35 ? randInt(1, 2, rand) : 0, rand, false);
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

  // Type C: 「あえて落とされる（State 10 被弾跳ね落下）」ワープ特化ステージ
  // 上段の閉じた足場にプレイヤー＋壁＋爆弾があり、降りるハシゴや穴が無い → 爆風21-25Fで下に落ちて最下段の壁を壊す！
  function generateKnockdownWarpPuzzle(level, rand) {
    const rows = pick([6, 8], rand);
    const cols = pick([14, 16], rand);
    const minC = EDGE_SAFE_COLS;
    const maxC = cols - EDGE_SAFE_COLS - 1;
    const grid = createGrid(rows, cols);

    // 上段（row 1 or 2）からスタート。降りるハシゴを一切置かない（下段から上へ戻るハシゴだけ別位置にあっても良い）
    const startRow = randInt(1, Math.min(3, rows - 2), rand);
    const islandCenter = randInt(minC + 2, maxC - 2, rand);

    // 上段の島：プレイヤーの左右をドラム缶で囲い、途中に爆弾と壁を配置（ループ端へ逃げられなくして爆弾ワープ必須にする）
    grid[startRow][minC] = TILE.DRUM;
    grid[startRow][maxC] = TILE.DRUM;
    const bombCol = islandCenter;
    grid[startRow][bombCol] = TILE.BOMB;

    const pCol = bombCol + (rand() < 0.5 ? -1 : 1);
    const wallCol = bombCol + (pCol < bombCol ? 2 : -2);
    if (wallCol > minC && wallCol < maxC) {
      grid[startRow][wallCol] = TILE.WALL_1;
    }

    // 最下段（State 10 で落ちる先）に必ずクリア対象の壁を置く
    const bottomTargets = randInt(1, 3, rand);
    for (let i = 0; i < bottomTargets; i++) {
      const bc = minC + 1 + i * 2;
      if (bc <= maxC) {
        grid[rows - 1][bc] = level > 0.5 ? TILE.WALL_2 : TILE.WALL_1;
      }
    }

    // 万一のために時限爆弾版またはハンター落下版も混ぜる
    let hunter = null;
    if (level > 0.4 && rand() < 0.35) {
      hunter = { x: minC * 16, y: rows * 32, dir: RIGHT };
    }

    return {
      name: "gen:knockdown_warp",
      cfg: {
        stageNumber: 1,
        cols,
        rows,
        tiles: gridToTiles(grid, rows, cols),
        player: { x: pCol * 16, y: (startRow + 1) * 32, dir: RIGHT },
        hunter,
        enemies: level > 0.5 ? addRandomEnemies(grid, rows, cols, startRow, pCol, 1, rand, false) : [],
        orb: false
      }
    };
  }

  // Type D: 鍵＆空飛ぶシューズ特化ステージ
  function generateKeyShoePuzzle(level, rand) {
    const rows = pick([6, 8], rand);
    const cols = pick([16, 18, 20], rand);
    const minC = EDGE_SAFE_COLS;
    const maxC = cols - EDGE_SAFE_COLS - 1;
    const grid = createGrid(rows, cols);

    // 中〜上段に 2〜4マスの穴の谷を作り、手前に靴筒と鍵、向こう岸に壁を配置
    const flyRow = randInt(1, rows - 2, rand);
    const ladCol = minC + 1;
    for (let r = flyRow + 1; r < rows; r++) {
      grid[r][ladCol] = TILE.LADDER;
    }

    const gapStart = minC + 4;
    const gapLen = randInt(2, 4, rand);
    for (let dc = 0; dc < gapLen && gapStart + dc <= maxC - 2; dc++) {
      grid[flyRow][gapStart + dc] = TILE.HOLE;
    }

    const farCol = Math.min(maxC - 1, gapStart + gapLen);
    grid[flyRow][farCol] = level > 0.4 ? TILE.WALL_2 : TILE.WALL_1;
    if (farCol + 1 <= maxC) {
      grid[flyRow][farCol + 1] = TILE.DRUM; // 右端ループからの回り込みを防ぐ
    }

    grid[flyRow][minC + 2] = TILE.SHOE_POD;
    const keyCount = randInt(1, 3, rand);
    for (let k = 0; k < keyCount; k++) {
      const kr = k === 0 ? rows - 1 : flyRow;
      const kc = k === 0 ? (minC + 3 + k) : (minC + 3);
      if (kc < gapStart && grid[kr][kc] === TILE.EMPTY) {
        grid[kr][kc] = TILE.KEY;
      }
    }
    if (grid[rows - 1][minC + 5] === TILE.EMPTY) {
      grid[rows - 1][minC + 5] = TILE.WALL_1;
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
        enemies: level > 0.4 ? addRandomEnemies(grid, rows, cols, rows - 1, minC, 1, rand, false) : [],
        orb: false
      }
    };
  }

  class CurriculumStageSampler {
    constructor(seed = 1) {
      this.rand = makeRng(seed);
      this.level = 0.0; // 0.0 (超易しい) -> 1.0 (フル本番)
    }

    setCurriculumLevel(lvl) {
      this.level = Math.max(0.0, Math.min(1.0, Number(lvl) || 0));
    }

    sample() {
      const r = this.rand();
      const lvl = this.level;

      // 実在ステージを適度に混ぜる
      if (REAL_POOL.all.length > 0 && r < (lvl < 0.25 ? 0.22 : 0.35)) {
        const pool = (lvl < 0.35 && REAL_POOL.easy.length > 0) ? REAL_POOL.easy : REAL_POOL.all;
        const picked = pick(pool, this.rand);
        return { name: picked.name, cfg: picked.cfg };
      }

      // 特殊ギミック特化ステージ（鉄柱・あえて落とされる・鍵＆靴）
      if (lvl >= 0.1 && r < 0.45) {
        const sub = this.rand();
        if (sub < 0.36) {
          return generatePillarPuzzle(lvl, this.rand);
        }
        if (sub < 0.70) {
          return generateKnockdownWarpPuzzle(lvl, this.rand);
        }
        return generateKeyShoePuzzle(lvl, this.rand);
      }

      // 基本の汎用ランダムパズル
      const basic = generateBasicPuzzle(lvl, this.rand);
      if (basic) return basic;

      // フォールバック
      if (REAL_POOL.easy.length > 0) {
        const p = pick(REAL_POOL.easy, this.rand);
        return { name: p.name, cfg: p.cfg };
      }
      return generatePillarPuzzle(lvl, this.rand);
    }
  }

  module.exports = {
    REAL_POOL,
    CurriculumStageSampler,
    generateBasicPuzzle,
    generatePillarPuzzle,
    generateKnockdownWarpPuzzle,
    generateKeyShoePuzzle
  };
})(typeof globalThis !== "undefined" ? globalThis : window);
