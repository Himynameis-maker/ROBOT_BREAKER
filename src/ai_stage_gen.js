(function (root) {
  "use strict";

  const G = (typeof module !== "undefined" && module.exports && !root.BreakerGame)
    ? require("./constants.js")
    : (root.BreakerGame || {});

  const RIGHT = G.RIGHT || 1;
  const LEFT = G.LEFT || 2;
  const EDGE_SAFE_COLS = G.EDGE_SAFE_COLS || 2;
  const TILE = G.TILE || {
    EMPTY: 0x00,
    LADDER: 0x01,
    SAND_LADDER: 0x02,
    DRUM: 0x08,
    HOLE: 0x09,
    KEY: 0x0e,
    SHOE_POD: 0x0f,
    WALL_1: 0xc1,
    WALL_2: 0x92,
    WALL_3: 0xa3,
    BOMB: 0xb1,
    TIMED_BOMB: 0xb2,
    BREAK_LADDER: 0xd1,
    DOOR: 0xe1,
    PILLAR: 0xf1
  };

  const isBreakableTile = G.isBreakableTile || function (t) {
    return (t & 0x80) !== 0 && t !== TILE.TIMED_BOMB;
  };
  const isClearTargetTile = G.isClearTargetTile || function (t) {
    if ((t & 0x80) === 0) return false;
    if (t === TILE.BOMB || t === TILE.TIMED_BOMB || t === TILE.PILLAR) return false;
    if ((t & 0xf0) === 0xe0) return false;
    return true;
  };
  const isLadderTile = G.isLadderTile || function (t) {
    return t === TILE.LADDER || t === TILE.BREAK_LADDER || t === TILE.SAND_LADDER;
  };
  const isSameLadderType = G.isSameLadderType || function (t1, t2) {
    return isLadderTile(t1) && t1 === t2;
  };
  const isEdgeSafeCol = G.isEdgeSafeCol || function (col, cols) {
    if (!cols || cols <= EDGE_SAFE_COLS * 2) return false;
    const wc = ((col % cols) + cols) % cols;
    return wc < EDGE_SAFE_COLS || wc >= cols - EDGE_SAFE_COLS;
  };

  function resolvePillarFallPayload(aboveTile) {
    if (typeof G.getPillarFallPayload === "function") {
      return G.getPillarFallPayload(aboveTile);
    }
    if (aboveTile === TILE.EMPTY ||
        aboveTile === TILE.LADDER ||
        aboveTile === TILE.BREAK_LADDER ||
        aboveTile === TILE.SAND_LADDER ||
        aboveTile === TILE.KEY ||
        aboveTile === TILE.SHOE_POD ||
        aboveTile === TILE.DRUM ||
        aboveTile === TILE.BOMB ||
        aboveTile === TILE.TIMED_BOMB ||
        aboveTile === TILE.WALL_1 ||
        aboveTile === TILE.WALL_2 || aboveTile === 0x91 ||
        aboveTile === TILE.WALL_3 || aboveTile === 0xa2 || aboveTile === 0xa1) {
      return aboveTile;
    }
    if (aboveTile >= 0x10 && aboveTile <= 0x5f) return TILE.EMPTY;
    return null;
  }

  const AI_CONFIG_STORAGE_KEY = "breaker_ai_stage_config_v1";

  const MODEL_PRESETS = [
    { id: "gemini-3.8-flash", label: "Gemini 3.8 Flash（高速・無料枠あり）", isGemma: false, supportsThinking: true },
    { id: "gemma-4-31b-it", label: "Gemma 4 31B IT（無料枠多・オープン）", isGemma: true, supportsThinking: false },
    { id: "gemini-4-hydrogen", label: "Gemini 4 Hydrogen（最新・高思考）", isGemma: false, supportsThinking: true },
    { id: "gemma-4-26b-a4b-it", label: "Gemma 4 26B A4B（軽量高速）", isGemma: true, supportsThinking: false },
    { id: "gemini-3.6-flash", label: "Gemini 3.6 Flash", isGemma: false, supportsThinking: true },
    { id: "custom", label: "カスタムモデルIDを指定...", isGemma: false, supportsThinking: true }
  ];

  const THEME_PRESETS = [
    { id: "balanced", label: "バランス標準", text: "ハシゴと穴と爆弾のバランスが良い王道ステージ。序盤〜中盤くらいの楽しい難易度。" },
    { id: "bomb", label: "爆弾連鎖パズル", text: "爆弾（X）の左右連鎖で硬い壁や鉄柱を一気に吹き飛ばす爽快なパズル構造。" },
    { id: "pillar", label: "鉄柱ギミック", text: "鉄柱（I）を叩いて上の段の壁や爆弾を落とすギミックを活かした知的なステージ。" },
    { id: "shoes", label: "空飛ぶ靴＆鍵", text: "水色の鍵（K）を1〜3個集めて空飛ぶ靴の筒（F）を開き、大きな穴を越えて壁を壊すステージ。" },
    { id: "athletic", label: "空中アスレチック", text: "穴（H）が多めの立体構造で、壊せるハシゴ（B）や端の左右ループを活用して登り降りするステージ。" },
    { id: "hunter", label: "追尾ロボ対決", text: "追尾ロボ（U）や自動ドア（G）を配置し、敵の動きやドアの出入りを意識するスリリングなステージ。" }
  ];

  const CHAR_TO_TILE = {
    ".": TILE.EMPTY, " ": TILE.EMPTY, "_": TILE.EMPTY, "0": TILE.EMPTY,
    "1": TILE.WALL_1, "2": TILE.WALL_2, "3": TILE.WALL_3,
    "L": TILE.LADDER, "B": TILE.BREAK_LADDER, "S": TILE.SAND_LADDER,
    "D": TILE.DRUM, "H": TILE.HOLE,
    "X": TILE.BOMB, "T": TILE.TIMED_BOMB,
    "G": TILE.DOOR, "I": TILE.PILLAR,
    "K": TILE.KEY, "F": TILE.SHOE_POD
  };

  function loadStoredConfig() {
    const def = {
      apiKey: "",
      modelPreset: "gemini-3.8-flash",
      customModelId: "",
      thinkingLevel: "auto",
      theme: THEME_PRESETS[0].text,
      enemyMode: "auto",
      hunterMode: "auto",
      autoRetry: true,
      panelOpen: true
    };
    try {
      if (!root.localStorage) return def;
      const raw = root.localStorage.getItem(AI_CONFIG_STORAGE_KEY);
      if (!raw) return def;
      const parsed = JSON.parse(raw);
      return (parsed && typeof parsed === "object") ? Object.assign(def, parsed) : def;
    } catch (_) {
      return def;
    }
  }

  function saveStoredConfig(cfg) {
    try {
      if (!root.localStorage) return false;
      root.localStorage.setItem(AI_CONFIG_STORAGE_KEY, JSON.stringify(cfg));
      return true;
    } catch (_) {
      return false;
    }
  }

  function resolveModelId(modelPreset, customModelId) {
    return modelPreset === "custom"
      ? String(customModelId || "").trim()
      : String(modelPreset || "gemini-3.8-flash").trim();
  }

  function buildPrompt(options, feedbackError) {
    const cols = options.cols || 16;
    const rows = options.rows || 8;
    const theme = String(options.theme || "バランス良い楽しいステージ").trim();
    const enemyMode = options.enemyMode || "auto";
    const hunterMode = options.hunterMode || "auto";

    let enemyRule = "ザコ敵（E, Q, C）は 1〜4体 程度、主人公のすぐ近く（同段の左右2マス以内）を避けて配置してください。";
    if (enemyMode === "none") enemyRule = "ザコ敵（E, Q, C）は一切配置しないでください（0体）。";
    else if (enemyMode === "few") enemyRule = "ザコ敵（E, Q, C）は 1〜2体 だけ配置してください。";
    else if (enemyMode === "many") enemyRule = "ザコ敵（E, Q, C）は 3〜5体 配置して手応えを出してください。";

    let hunterRule = "追尾ロボ（U）は 0体 または 1体（任意）です。";
    if (hunterMode === "none") hunterRule = "追尾ロボ（U）は配置しないでください。";
    else if (hunterMode === "yes") hunterRule = "追尾ロボ（U）を必ず 1体 配置してください（主人公から離れた位置）。";

    const emptyRow = ".".repeat(cols);
    const sample16x6 = [
      "................",
      "..1.2X1..L..1...",
      "....HHHH.L.H.H..",
      "..L..1.2.L..B...",
      "..L.DD...L..B.E.",
      "..P......L..1..."
    ];

    const lines = [
      "あなたはSFアクションゲーム「Robot Breaker」のステージ設計AIです。",
      "以下の仕様を厳守し、指定サイズで必ずクリアでき遊んで面白いステージを1つ設計し、JSON形式のみで出力してください。",
      "",
      "【サイズと絶対制約】",
      "- 横列数 cols = " + cols + "、縦段数 rows = " + rows + "。",
      "- grid は必ず長さ " + rows + " の文字列配列にし、各文字列は必ず厳密に " + cols + " 文字にしてください。",
      "- 各行の両端2文字ずつ（列 0, 1 と 列 " + (cols - 2) + ", " + (cols - 1) + "）は左右ループ通路専用のため全行必ず '.' にしてください（物もキャラも絶対配置禁止）。",
      "- 配置可能範囲は 列 2 〜 列 " + (cols - 3) + " です。",
      "",
      "【ゲーム構造の最重要ルール（誤解厳禁）】",
      "- 全 " + rows + " 段に最初から「床（足場）」が敷かれた多層ビルです。'.' には床があり歩いて通れます。",
      "- 各段の左端と右端は端2列 '.' を通ってループ接続しています（同じ段の右端から左端へ抜けられます）。",
      "- 下の段へ降りるには「穴 H」または「ハシゴ L / B」を使います。上の段へ登るには「ハシゴ L / B」を使います。",
      "- 横通行を塞ぐ壁は「ドラム缶 D」だけです！壊せる壁(1,2,3)・爆弾(X)・時限爆弾(T)・ドア(G)・鉄柱(I)・鍵(K)・靴筒(F)は手前を素通りでき足場もあります。",
      "- 1マス1文字：キャラ（P, U, E, Q, C）のマスは床とし、タイルを重ねないでください。",
      "",
      "【文字コード（半角1文字）】",
      "'.':床 / '1':1回壁★ / '2':2回壁★ / '3':3回壁★ / 'L':通常ハシゴ / 'B':壊せるハシゴ★",
      "'S':砂嵐ハシゴ(敵専用・主人公落下) / 'D':ドラム缶(通行不可・天板乗可) / 'H':穴(最下段row=" + (rows - 1) + "不可)",
      "'X':爆弾(左右連鎖破壊・ドア全開) / 'T':時限爆弾 / 'G':自動ドア / 'I':鉄柱(真上1マス落下・最上段不可・縦2連続不可)",
      "'K':水色の鍵(最大5・Fと併用) / 'F':空飛ぶ靴の筒(最大1・全K取得で開放しHの上を飛行)",
      "'P':主人公(必須1つ) / 'U':追尾ロボ(0〜1) / 'E':黄ロボ / 'Q':赤高速ロボ / 'C':緑四つ足ロボ",
      "",
      "【クリア可能性の厳守ルール】",
      "1. ★クリア対象（'1', '2', '3', 'B'）を合計 8〜24個 程度配置すること（0個は即クリアでNG）。",
      "2. 主人公 'P' からハシゴ（L / B）・穴（H）・左右ループ（・F取得後の飛行）で全★クリア対象へ必ず到達できること。",
      "3. ハシゴ（L / B）の真上のマス（row - 1）には 'H'（穴）や 'D'（ドラム缶）を置かないでください。",
      "4. 'B'（壊せるハシゴ）で上段へ登る構造にする場合は、上を壊した後に戻って 'B' の最下段を壊せるようにしてください。",
      "5. 'H'（穴）の真下に 'D'（ドラム缶）を置くと降りられず詰みやすいため、H の真下に D を置かないでください。",
      "6. " + enemyRule,
      "7. " + hunterRule,
      "8. 主人公 'P' の真下や同段の左右2マス以内に敵・穴・時限爆弾を密着させないでください。",
      "",
      "【出力サンプル（16列×6段）】",
      JSON.stringify({
        name: "テスト工場1",
        designNote: "中央Lで上段へ登り、爆弾Xで壁を連鎖破壊し、右端のBで上段へ行き降りて1とBを壊す",
        cols: 16,
        rows: 6,
        orbMode: "normal",
        timedBombSec: 30,
        grid: sample16x6
      }),
      "",
      "【今回のお題】",
      theme
    ];

    if (feedbackError) {
      lines.push("", "【重要：前回の問題点を必ずすべて修正して再出力してください】", feedbackError);
    }

    lines.push(
      "",
      "【出力JSON形式（説明文やMarkdown不要、JSON1つのみ出力）】",
      '{"name":"ステージ名","designNote":"攻略メモ","cols":' + cols + ',"rows":' + rows + ',"orbMode":"normal","timedBombSec":30,"grid":["' + emptyRow + '",...]}'
    );
    return lines.join("\n");
  }

  function extractJsonObject(text) {
    const raw = String(text || "").trim();
    if (!raw) throw new Error("AIからの応答が空でした");

    const cleaned = raw.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();
    try {
      const direct = JSON.parse(cleaned);
      if (direct && typeof direct === "object") return direct;
    } catch (_) {}

    const start = cleaned.indexOf("{");
    if (start < 0) throw new Error("応答からJSONを見つけられませんでした");

    let depth = 0;
    let inStr = false;
    let escaped = false;
    for (let i = start; i < cleaned.length; i++) {
      const ch = cleaned[i];
      if (inStr) {
        if (escaped) escaped = false;
        else if (ch === "\\") escaped = true;
        else if (ch === '"') inStr = false;
      } else {
        if (ch === '"') inStr = true;
        else if (ch === "{") depth += 1;
        else if (ch === "}") {
          depth -= 1;
          if (depth === 0) return JSON.parse(cleaned.slice(start, i + 1));
        }
      }
    }
    throw new Error("JSONの閉じ括弧が途中で途切れています");
  }

  function parseAIResponseToRawStage(obj, targetCols, targetRows) {
    if (!obj || typeof obj !== "object") throw new Error("JSONオブジェクトではありません");

    const cols = targetCols || Number(obj.cols) || 16;
    const rows = targetRows || Number(obj.rows) || 8;
    const parseNotes = [];

    if (!Array.isArray(obj.grid) && Array.isArray(obj.tiles)) {
      return {
        raw: {
          name: obj.name || "AI生成ステージ",
          enabled: true,
          cols,
          rows,
          tiles: obj.tiles,
          timedBombs: obj.timedBombs || [],
          timedBombSec: obj.timedBombSec || 30,
          player: obj.player || { row: rows - 1, col: 3, dir: RIGHT },
          hunter: obj.hunter || null,
          enemies: obj.enemies || [],
          orbMode: obj.orbMode || "normal"
        },
        designNote: String(obj.designNote || ""),
        parseNotes,
        missingPlayer: !obj.player
      };
    }

    if (!Array.isArray(obj.grid) || obj.grid.length === 0) {
      throw new Error("grid 配列が見つかりませんでした");
    }

    let gridLines = obj.grid.map(line => String(line == null ? "" : line));
    if (gridLines.length < rows) {
      parseNotes.push("行数が" + gridLines.length + "行だったため上部へ空床を補いました");
      while (gridLines.length < rows) gridLines.unshift(".".repeat(cols));
    } else if (gridLines.length > rows) {
      parseNotes.push("行数が" + gridLines.length + "行だったため" + rows + "行へ調整しました");
      gridLines = gridLines.slice(gridLines.length - rows);
    }

    const tiles = [];
    const timedBombs = [];
    const defaultTbSec = (obj.timedBombSec === 15 || obj.timedBombSec === 45 || obj.timedBombSec === 60)
      ? obj.timedBombSec : 30;

    let playerPos = null;
    let hunterPos = null;
    const enemies = [];
    const tileGrid = Array.from({ length: rows }, () => new Uint8Array(cols));

    for (let r = 0; r < rows; r++) {
      let line = gridLines[r];
      if (line.length === cols - EDGE_SAFE_COLS * 2) {
        line = ".".repeat(EDGE_SAFE_COLS) + line + ".".repeat(EDGE_SAFE_COLS);
      } else if (line.length < cols) {
        line = line + ".".repeat(cols - line.length);
      } else if (line.length > cols) {
        line = line.slice(0, cols);
      }

      for (let c = 0; c < cols; c++) {
        if (isEdgeSafeCol(c, cols)) continue;
        const ch = line[c].toUpperCase();
        if (ch === "P") {
          if (!playerPos) playerPos = { row: r, col: c, dir: c < Math.floor(cols / 2) ? RIGHT : LEFT };
          else parseNotes.push("Pが複数あったため最初の1つを採用しました");
          continue;
        }
        if (ch === "U") {
          if (!hunterPos) hunterPos = { row: r, col: c, dir: c < Math.floor(cols / 2) ? RIGHT : LEFT };
          continue;
        }
        if (ch === "E" || ch === "Q" || ch === "C") {
          enemies.push({
            enemyType: ch === "C" ? "crawler" : (ch === "Q" ? "droneFast" : "drone"),
            row: r,
            col: c,
            dir: c < Math.floor(cols / 2) ? RIGHT : LEFT
          });
          continue;
        }

        const t = CHAR_TO_TILE[ch];
        if (t === undefined) {
          if (ch !== ".") parseNotes.push("未定義文字 '" + line[c] + "' を床にしました");
          continue;
        }
        if (t === TILE.EMPTY) continue;
        if (t === TILE.HOLE && r >= rows - 1) {
          parseNotes.push("最下段の穴(" + (r + 1) + "段" + (c + 1) + "列)を床に修正しました");
          continue;
        }
        if (t === TILE.PILLAR && r === 0) {
          parseNotes.push("最上段の鉄柱(1段" + (c + 1) + "列)を除去しました");
          continue;
        }
        tileGrid[r][c] = t;
      }
    }

    for (let r = rows - 2; r >= 0; r--) {
      for (let c = 0; c < cols; c++) {
        if (tileGrid[r][c] === TILE.PILLAR && tileGrid[r + 1][c] === TILE.PILLAR) {
          tileGrid[r][c] = TILE.EMPTY;
          parseNotes.push("鉄柱の縦2連続(" + (r + 1) + "段" + (c + 1) + "列)を除去しました");
        }
      }
    }

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const t = tileGrid[r][c];
        if (t !== TILE.EMPTY) {
          tiles.push({ row: r, col: c, tile: t });
          if (t === TILE.TIMED_BOMB) timedBombs.push({ row: r, col: c, sec: defaultTbSec });
        }
      }
    }

    let missingPlayer = false;
    if (!playerPos) {
      if (obj.player && typeof obj.player === "object") {
        playerPos = obj.player;
      } else {
        missingPlayer = true;
        parseNotes.push("主人公Pが見つからなかったため下段へ自動配置しました");
        playerPos = { row: rows - 1, col: Math.min(3, cols - 3), dir: RIGHT };
      }
    }
    if (!hunterPos && obj.hunter && typeof obj.hunter === "object") hunterPos = obj.hunter;

    return {
      raw: {
        name: String(obj.name || "AI生成ステージ"),
        enabled: true,
        cols,
        rows,
        tiles,
        timedBombs,
        timedBombSec: defaultTbSec,
        player: playerPos,
        hunter: hunterPos,
        enemies,
        orbMode: (obj.orbMode === "off" || obj.orbMode === "fast") ? obj.orbMode : "normal"
      },
      designNote: String(obj.designNote || ""),
      parseNotes,
      missingPlayer
    };
  }

  function validateStageData(data) {
    const cols = data.cols;
    const rows = data.rows;
    const baseGrid = Array.from({ length: rows }, () => new Uint8Array(cols));
    const simGrid = Array.from({ length: rows }, () => new Uint8Array(cols));
    const baseOriginGrid = Array.from({ length: rows }, (_, r) =>
      Array.from({ length: cols }, (__, c) => r + "," + c)
    );
    const originGrid = Array.from({ length: rows }, (_, r) =>
      Array.from({ length: cols }, (__, c) => r + "," + c)
    );

    for (let i = 0; i < data.tiles.length; i++) {
      const t = data.tiles[i];
      if (t.row >= 0 && t.row < rows && t.col >= 0 && t.col < cols) {
        baseGrid[t.row][t.col] = t.tile;
        simGrid[t.row][t.col] = t.tile;
      }
    }

    const issues = [];
    const warnings = [];
    let clearTargets = 0;
    let totalKeys = 0;
    let shoePods = 0;

    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const t = baseGrid[r][c];
        if (isClearTargetTile(t)) clearTargets += 1;
        if (t === TILE.KEY) totalKeys += 1;
        if (t === TILE.SHOE_POD) shoePods += 1;
      }
    }

    if (clearTargets === 0) issues.push("クリア対象（壁1/2/3・壊せるハシゴB）が1個もありません");
    if (totalKeys > 0 && shoePods === 0) warnings.push("鍵(K)がありますが空飛ぶ靴筒(F)がありません");

    const isClimbable = (t) => t === TILE.LADDER || t === TILE.BREAK_LADDER;
    const stateKey = (st) => (st.r * cols + st.c) * 2 + (st.onDrum ? 1 : 0);

    function settle(g, r, c) {
      const seen = new Set();
      let curR = r;
      while (true) {
        const key = curR * cols + c;
        if (seen.has(key)) return { r: curR, c, onDrum: false };
        seen.add(key);
        if (curR >= rows - 1) return { r: rows - 1, c, onDrum: false };
        const t = g[curR][c];
        const below = g[curR + 1][c];
        const isHoleLike = (t === TILE.HOLE) || (t === TILE.SAND_LADDER && below === TILE.SAND_LADDER);
        if (!isHoleLike) return { r: curR, c, onDrum: false };
        if (below === TILE.DRUM) return { r: curR, c, onDrum: true };
        curR += 1;
      }
    }

    function computeReach(g, seeds, hasShoes) {
      const visited = new Set();
      const cells = [];
      const queue = [];

      const pushState = (st) => {
        const k = stateKey(st);
        if (!visited.has(k)) {
          visited.add(k);
          queue.push(st);
          cells.push(st);
        }
      };

      for (let i = 0; i < seeds.length; i++) {
        const seed = seeds[i];
        if (g[seed.r][seed.c] === TILE.DRUM) continue;
        pushState(settle(g, seed.r, seed.c));
      }

      while (queue.length > 0) {
        const cur = queue.shift();
        const r = cur.r;
        const c = cur.c;
        const drum = cur.onDrum;
        const t = g[r][c];
        const below = r < rows - 1 ? g[r + 1][c] : TILE.EMPTY;

        const dcs = [-1, 1];
        for (let di = 0; di < dcs.length; di++) {
          const dc = dcs[di];
          if (hasShoes && !drum) {
            let nc = (c + dc + cols) % cols;
            for (let steps = 0; steps < cols; steps++) {
              const nt = g[r][nc];
              const nb = r < rows - 1 ? g[r + 1][nc] : TILE.EMPTY;
              if (nt === TILE.DRUM) break;
              const isContSand = (nt === TILE.SAND_LADDER && nb === TILE.SAND_LADDER);
              pushState(settle(g, r, nc));
              if (nt !== TILE.HOLE && !isContSand) break;
              nc = (nc + dc + cols) % cols;
            }
            continue;
          }

          const nc = (c + dc + cols) % cols;
          const nt = g[r][nc];
          if (nt === TILE.DRUM) continue;

          if (drum) {
            const nb = r < rows - 1 ? g[r + 1][nc] : TILE.EMPTY;
            const isContLad = isLadderTile(nt) && r < rows - 1 && isSameLadderType(nt, nb);
            if (nt === TILE.HOLE || isContLad) {
              if (isContLad) {
                let dr = r + 1;
                while (dr < rows - 1 && isSameLadderType(g[dr][nc], g[dr + 1][nc])) dr += 1;
                pushState(settle(g, dr, nc));
              } else {
                pushState(settle(g, r, nc));
              }
            }
          } else {
            pushState(settle(g, r, nc));
          }
        }

        if (!drum && isClimbable(t) && r > 0) {
          const above = g[r - 1][c];
          if (above !== TILE.DRUM && above !== TILE.HOLE) pushState(settle(g, r - 1, c));
        }
        if (!drum && r < rows - 1 && isClimbable(below)) {
          pushState(settle(g, r + 1, c));
        }
      }
      return cells;
    }

    let hasShoes = false;
    const collectedKeys = new Set();
    const destroyed = new Set();
    const triggeredBombs = new Set();
    const triggeredPillars = new Set();
    const accumStates = new Map();

    function inspectReach(g, oGrid, cells) {
      let changed = false;
      for (let i = 0; i < cells.length; i++) {
        const { r, c } = cells[i];
        const t = g[r][c];
        const orig = oGrid[r][c];

        if (t === TILE.KEY && !collectedKeys.has(orig)) {
          collectedKeys.add(orig);
          changed = true;
        }
        if (isClearTargetTile(t)) {
          if (t === TILE.BREAK_LADDER) {
            const isContBelow = r < rows - 1 && g[r + 1][c] === TILE.BREAK_LADDER;
            if (!isContBelow) {
              let ur = r;
              while (ur >= 0 && g[ur][c] === TILE.BREAK_LADDER) {
                destroyed.add(oGrid[ur][c]);
                ur -= 1;
              }
            }
          } else {
            destroyed.add(orig);
          }
        }
        if (t === TILE.BOMB) {
          const bombKey = r + "," + c;
          if (!triggeredBombs.has(bombKey)) {
            triggeredBombs.add(bombKey);
            changed = true;
            const dirs = [-1, 1];
            for (let di = 0; di < dirs.length; di++) {
              const dc = dirs[di];
              let cur = (c + dc + cols) % cols;
              for (let s = 0; s < cols - 1; s++) {
                const bt = g[r][cur];
                if (bt === TILE.DOOR || bt === TILE.TIMED_BOMB) {
                  cur = (cur + dc + cols) % cols;
                  continue;
                }
                if (!isBreakableTile(bt)) break;
                if (isClearTargetTile(bt)) {
                  destroyed.add(oGrid[r][cur]);
                  if (bt === TILE.BREAK_LADDER) {
                    let ur = r - 1;
                    while (ur >= 0 && g[ur][cur] === TILE.BREAK_LADDER) {
                      destroyed.add(oGrid[ur][cur]);
                      ur -= 1;
                    }
                    let dr = r + 1;
                    while (dr < rows && g[dr][cur] === TILE.BREAK_LADDER) {
                      destroyed.add(oGrid[dr][cur]);
                      dr += 1;
                    }
                  }
                }
                cur = (cur + dc + cols) % cols;
              }
            }
          }
        }
        if (t === TILE.SHOE_POD && collectedKeys.size >= totalKeys && !hasShoes) {
          hasShoes = true;
          changed = true;
        }
        if (t === TILE.PILLAR && r > 0) {
          const pilKey = r + "," + c;
          if (!triggeredPillars.has(pilKey)) {
            triggeredPillars.add(pilKey);
            const above = simGrid[r - 1][c];
            const payload = resolvePillarFallPayload(above);
            if (payload !== null) {
              simGrid[r][c] = payload;
              originGrid[r][c] = originGrid[r - 1][c];
              simGrid[r - 1][c] = TILE.HOLE;
              originGrid[r - 1][c] = (r - 1) + "," + c;
            } else {
              simGrid[r][c] = TILE.EMPTY;
              originGrid[r][c] = r + "," + c;
            }
            changed = true;
          }
        }
      }
      return changed;
    }

    const startSeed = [{ r: data.player.row, c: data.player.col, onDrum: false }];
    for (let pass = 0; pass < 10; pass++) {
      let changed = false;

      const baseReach = computeReach(baseGrid, startSeed, hasShoes);
      for (let i = 0; i < baseReach.length; i++) {
        const st = baseReach[i];
        const sk = stateKey(st);
        if (!accumStates.has(sk)) accumStates.set(sk, st);
      }
      if (inspectReach(baseGrid, baseOriginGrid, baseReach)) changed = true;

      if (triggeredPillars.size > 0) {
        const simReach = computeReach(simGrid, Array.from(accumStates.values()), hasShoes);
        for (let i = 0; i < simReach.length; i++) {
          const st = simReach[i];
          const sk = stateKey(st);
          if (!accumStates.has(sk)) {
            accumStates.set(sk, st);
            changed = true;
          }
        }
        if (inspectReach(simGrid, originGrid, simReach)) changed = true;
      }

      if (!changed) break;
    }

    const allReachCells = Array.from(accumStates.values());
    const unreachableTargets = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if (isClearTargetTile(baseGrid[r][c]) && !destroyed.has(r + "," + c)) {
          unreachableTargets.push({ row: r, col: c, tile: baseGrid[r][c] });
        }
      }
    }

    if (unreachableTargets.length > 0) {
      const sample = unreachableTargets.slice(0, 4).map(u => "(" + (u.row + 1) + "段" + (u.col + 1) + "列)").join(", ");
      issues.push("到達できないクリア対象が " + unreachableTargets.length + "個 あります: " + sample + (unreachableTargets.length > 4 ? " など" : ""));
    }
    if (totalKeys > 0 && collectedKeys.size < totalKeys) {
      issues.push("取れない鍵があります（取得可能 " + collectedKeys.size + "/" + totalKeys + "）");
    }

    for (let i = 0; i < allReachCells.length; i++) {
      const cell = allReachCells[i];
      if (!cell.onDrum) continue;
      const lc = (cell.c - 1 + cols) % cols;
      const rc = (cell.c + 1) % cols;
      const leftExit = baseGrid[cell.r][lc] === TILE.HOLE || (isLadderTile(baseGrid[cell.r][lc]) && cell.r < rows - 1 && isSameLadderType(baseGrid[cell.r][lc], baseGrid[cell.r + 1][lc]));
      const rightExit = baseGrid[cell.r][rc] === TILE.HOLE || (isLadderTile(baseGrid[cell.r][rc]) && cell.r < rows - 1 && isSameLadderType(baseGrid[cell.r][rc], baseGrid[cell.r + 1][rc]));
      if (!leftExit && !rightExit) {
        warnings.push((cell.r + 1) + "段" + (cell.c + 1) + "列の穴から下のドラム缶に落ちると出られなくなる恐れがあります");
        break;
      }
    }

    for (let i = 0; i < data.enemies.length; i++) {
      const e = data.enemies[i];
      if (e.row === data.player.row && Math.abs(e.col - data.player.col) <= 2) {
        warnings.push("主人公のすぐ近く(" + (e.row + 1) + "段" + (e.col + 1) + "列)に敵がいます");
        break;
      }
    }

    let foundBlockedLadder = false;
    for (let r = 1; r < rows && !foundBlockedLadder; r++) {
      for (let c = 0; c < cols; c++) {
        if (isClimbable(baseGrid[r][c]) && (baseGrid[r - 1][c] === TILE.HOLE || baseGrid[r - 1][c] === TILE.DRUM)) {
          warnings.push((r + 1) + "段" + (c + 1) + "列のハシゴ真上が穴またはドラム缶です");
          foundBlockedLadder = true;
          break;
        }
      }
    }

    return {
      isValid: issues.length === 0,
      issues,
      warnings,
      clearTargets,
      unreachableTargets,
      reachableCount: allReachCells.length,
      collectedKeys: collectedKeys.size,
      totalKeys,
      hasShoes
    };
  }

  function translateApiError(status, bodyText) {
    let detail = "";
    try {
      const errObj = JSON.parse(bodyText);
      if (errObj && errObj.error && errObj.error.message) detail = errObj.error.message;
    } catch (_) {
      detail = String(bodyText || "").slice(0, 180);
    }
    if (status === 400) return "リクエスト設定エラー (400): " + detail;
    if (status === 401 || status === 403) return "APIキーが無効または権限がありません (" + status + "): " + detail;
    if (status === 404) return "モデルが見つかりません (404)。モデルIDを確認してください: " + detail;
    if (status === 429) return "利用回数上限 (429) に達しました。少し時間を置いてからお試しください。";
    if (status === 500 || status === 503) return "Google API サーバー混雑中 (" + status + ")。数秒後に再度お試しください。";
    return "APIエラー (" + status + "): " + detail;
  }

  async function callGeminiOnce(apiKey, modelId, promptText, opts = {}) {
    const url = "https://generativelanguage.googleapis.com/v1beta/models/" +
      encodeURIComponent(modelId) + ":generateContent";
    const isGemma = modelId.toLowerCase().startsWith("gemma-");
    const thinkingLevel = opts.thinkingLevel || "auto";

    const genConfig = {
      temperature: opts.temperature != null ? opts.temperature : 0.75,
      maxOutputTokens: 8192
    };
    if (opts.useJsonMime !== false) genConfig.responseMimeType = "application/json";
    if (!isGemma && opts.useThinking !== false &&
        (thinkingLevel === "LOW" || thinkingLevel === "MEDIUM" || thinkingLevel === "HIGH")) {
      genConfig.thinkingConfig = { thinkingLevel };
    }

    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey
      },
      body: JSON.stringify({
        contents: [{ role: "user", parts: [{ text: promptText }] }],
        generationConfig: genConfig
      })
    });

    const textBody = await res.text();
    if (!res.ok) {
      const err = new Error(translateApiError(res.status, textBody));
      err.status = res.status;
      err.rawBody = textBody;
      throw err;
    }

    const data = JSON.parse(textBody);
    const cand = data && Array.isArray(data.candidates) ? data.candidates[0] : null;
    const parts = cand && cand.content && Array.isArray(cand.content.parts) ? cand.content.parts : [];
    const outputChunks = [];
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];
      if (!p || p.thought) continue;
      if (typeof p.text === "string") outputChunks.push(p.text);
    }

    return {
      text: outputChunks.join("\n").trim(),
      usage: data.usageMetadata || null,
      finishReason: cand ? cand.finishReason : ""
    };
  }

  async function callGeminiWithFallback(apiKey, modelId, promptText, opts = {}) {
    try {
      return await callGeminiOnce(apiKey, modelId, promptText, opts);
    } catch (err) {
      if (err && err.status === 400 && (opts.useJsonMime !== false || opts.useThinking !== false)) {
        return await callGeminiOnce(apiKey, modelId, promptText, {
          temperature: opts.temperature,
          useJsonMime: false,
          useThinking: false
        });
      }
      if (err && err.status === 503) {
        await new Promise(r => setTimeout(r, 1200));
        return await callGeminiOnce(apiKey, modelId, promptText, opts);
      }
      throw err;
    }
  }

  async function generateStageWithGemini(options) {
    const apiKey = String(options.apiKey || "").trim();
    if (!apiKey) throw new Error("Gemini APIキーを入力してください");

    const modelId = resolveModelId(options.modelPreset, options.customModelId);
    if (!modelId) throw new Error("モデルIDを指定してください");

    const cols = options.cols || 16;
    const rows = options.rows || 8;
    const maxAttempts = options.autoRetry !== false ? 2 : 1;
    const onProgress = typeof options.onProgress === "function" ? options.onProgress : function () {};

    const startTime = Date.now();
    let feedbackError = "";
    let lastResult = null;
    let totalTokens = 0;

    for (let attempt = 1; attempt <= maxAttempts; attempt++) {
      onProgress("API呼び出し中 (" + modelId + " / 試行 " + attempt + "/" + maxAttempts + ")...");
      const prompt = buildPrompt(options, feedbackError);
      const res = await callGeminiWithFallback(apiKey, modelId, prompt, {
        thinkingLevel: options.thinkingLevel || "auto",
        temperature: attempt === 1 ? 0.75 : 0.45
      });
      if (res.usage && res.usage.totalTokenCount) totalTokens += res.usage.totalTokenCount;

      let parsedObj;
      let parsedStage;
      try {
        parsedObj = extractJsonObject(res.text);
        parsedStage = parseAIResponseToRawStage(parsedObj, cols, rows);
      } catch (parseErr) {
        feedbackError = "JSON出力またはgrid形式に誤りがありました: " + parseErr.message;
        if (attempt < maxAttempts) continue;
        throw parseErr;
      }

      const editorApi = root.BreakerEditor || {};
      const normalized = editorApi.normalizeStageData
        ? editorApi.normalizeStageData(parsedStage.raw, options.slotIdx || 0)
        : parsedStage.raw;
      normalized.enabled = true;

      const validation = validateStageData(normalized);
      lastResult = {
        stageData: normalized,
        designNote: parsedStage.designNote,
        parseNotes: parsedStage.parseNotes,
        validation,
        modelId,
        attempts: attempt,
        elapsedMs: Date.now() - startTime,
        totalTokens,
        rawText: res.text
      };

      if (validation.isValid && !parsedStage.missingPlayer) return lastResult;

      const errorReasons = [].concat(validation.issues);
      if (parsedStage.missingPlayer) errorReasons.push("grid内に主人公 'P' が含まれていませんでした");
      feedbackError = errorReasons.join(" / ");
    }

    return lastResult;
  }

  const api = {
    MODEL_PRESETS,
    THEME_PRESETS,
    loadStoredConfig,
    saveStoredConfig,
    resolveModelId,
    buildPrompt,
    extractJsonObject,
    parseAIResponseToRawStage,
    validateStageData,
    generateStageWithGemini
  };

  if (typeof module !== "undefined" && module.exports) {
    module.exports = api;
  } else {
    root.BreakerAIStage = Object.assign(root.BreakerAIStage || {}, api);
  }
})(typeof globalThis !== "undefined" ? globalThis : window);
