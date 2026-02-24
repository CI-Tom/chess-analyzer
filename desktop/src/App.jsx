import React, { useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { Chess } from "chess.js";
import { Chessboard } from "react-chessboard";
import { analyzePosition } from "./api.js";

const SAMPLE_PGN = `
[Event "Live Chess"]
[Site "Chess.com"]
[Date "2024.01.01"]
[White "WhitePlayer"]
[Black "BlackPlayer"]
[Result "*"]

1. e4 e5 2. Nf3 Nc6 3. Bb5 a6 4. Ba4 Nf6 *
`.trim();

function clamp(x, lo, hi) {
  return Math.max(lo, Math.min(hi, x));
}

function getResponsiveBoardSize() {
  if (typeof window === "undefined") return 520;
  const w = window.innerWidth;
  const h = window.innerHeight;

  // leave room for right panel + app padding/gaps
  const byWidth = Math.floor((w - 520) * 0.6);
  const byHeight = Math.floor(h - 250);

  return clamp(Math.min(byWidth, byHeight), 360, 760);
}

function scoreToHuman(line) {
  if (!line) return "";
  const { scoreType, scoreValue } = line;
  if (scoreType === "mate") return `Mate in ${scoreValue}`;
  return (scoreValue / 100).toFixed(2);
}

function uciToSquares(uci) {
  if (!uci || uci.length < 4) return null;
  return { from: uci.slice(0, 2), to: uci.slice(2, 4) };
}

function getPgnHeader(pgnText, headerName) {
  const re = new RegExp(`\\[${headerName}\\s+"([^"]*)"\\]`, "i");
  const m = pgnText.match(re);
  return m ? m[1].trim() : "";
}

function sanitizePgn(pgnText) {
  return pgnText
    .replace(/\{[^}]*\}/g, " ")
    .replace(/\([^)]*\)/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function evalFromPrimary(primary) {
  if (!primary) return null;

  if (primary.scoreType === "mate") {
    const m = Number(primary.scoreValue);
    if (!Number.isFinite(m)) return null;
    // compressed to avoid grading spikes
    if (m > 0) return 8;
    if (m < 0) return -8;
    return 0;
  }

  if (primary.scoreType === "cp") {
    const cp = Number(primary.scoreValue);
    if (!Number.isFinite(cp)) return null;
    return cp / 100;
  }

  return null;
}

function lossForMover(evalBefore, evalAfter, moverColor) {
  if (evalBefore == null || evalAfter == null) return null;
  if (moverColor === "w") return Math.max(0, evalBefore - evalAfter);
  return Math.max(0, evalAfter - evalBefore);
}

function gradeFromLoss(loss) {
  if (loss == null) return "";
  if (loss < 0.3) return "Best/OK";
  if (loss < 0.9) return "Inaccuracy";
  if (loss < 2.2) return "Mistake";
  return "Blunder";
}

function computeGradesFromEvals(evalsByPly, moveCount) {
  const out = {};
  for (let ply = 1; ply <= moveCount; ply++) {
    const before = evalsByPly[ply - 1];
    const after = evalsByPly[ply];
    const moverColor = ply % 2 === 1 ? "w" : "b";
    const loss = lossForMover(before, after, moverColor);
    out[ply] = { loss, label: gradeFromLoss(loss) };
  }
  return out;
}

function analysisToArrows(analysis) {
  if (!analysis?.lines?.length) return [];
  const out = [];
  for (let i = 0; i < Math.min(3, analysis.lines.length); i++) {
    const firstMove = analysis.lines[i]?.pv?.[0];
    const sq = uciToSquares(firstMove);
    if (!sq) continue;
    out.push([sq.from, sq.to]);
  }
  return out;
}

function analysisToTopMoveMarkers(analysis) {
  if (!analysis?.lines?.length) return {};

  const stylesByRank = [
    {
      background:
        "radial-gradient(circle at 50% 50%, rgba(46,204,113,0.95) 0 45%, rgba(46,204,113,0.22) 46% 72%, rgba(46,204,113,0) 73%)",
      boxShadow: "inset 0 0 0 2px rgba(46,204,113,0.95)",
    },
    {
      background:
        "radial-gradient(circle at 50% 50%, rgba(102,255,178,0.85) 0 45%, rgba(102,255,178,0.20) 46% 72%, rgba(102,255,178,0) 73%)",
      boxShadow: "inset 0 0 0 2px rgba(102,255,178,0.75)",
    },
    {
      background:
        "radial-gradient(circle at 50% 50%, rgba(255,215,0,0.82) 0 45%, rgba(255,215,0,0.20) 46% 72%, rgba(255,215,0,0) 73%)",
      boxShadow: "inset 0 0 0 2px rgba(255,215,0,0.75)",
    },
  ];

  const out = {};
  for (let i = 0; i < Math.min(3, analysis.lines.length); i++) {
    const firstMove = analysis.lines[i]?.pv?.[0];
    const sq = uciToSquares(firstMove);
    if (!sq) continue;
    out[sq.to] = {
      background: stylesByRank[i].background,
      boxShadow: stylesByRank[i].boxShadow,
    };
  }
  return out;
}

function gradeBadgeStyle(label) {
  switch (label) {
    case "Best/OK":
      return {
        bg: "#e8f7ea",
        fg: "#1f7a2e",
        border: "#b7e4bf",
        iconFill: "#34c759",
        iconStroke: "#1f7a2e",
        iconText: "#ffffff",
      };
    case "Inaccuracy":
      return {
        bg: "#fff8db",
        fg: "#8a6d00",
        border: "#f0df9a",
        iconFill: "#f4c542",
        iconStroke: "#8a6d00",
        iconText: "#3a2d00",
      };
    case "Mistake":
      return {
        bg: "#fff0e3",
        fg: "#b35a00",
        border: "#f3c79d",
        iconFill: "#ff9f43",
        iconStroke: "#b35a00",
        iconText: "#ffffff",
      };
    case "Blunder":
      return {
        bg: "#ffe7e7",
        fg: "#b00020",
        border: "#f3a9a9",
        iconFill: "#ff4d4f",
        iconStroke: "#b00020",
        iconText: "#ffffff",
      };
    default:
      return {
        bg: "#f5f5f5",
        fg: "#666",
        border: "#ddd",
        iconFill: "#bbb",
        iconStroke: "#777",
        iconText: "#fff",
      };
  }
}

function gradeIconText(label) {
  switch (label) {
    case "Best/OK":
      return "!";
    case "Inaccuracy":
      return "?!";
    case "Mistake":
      return "?";
    case "Blunder":
      return "??";
    default:
      return "";
  }
}

function CartoonGradeIcon({ label }) {
  if (!label) return null;
  const s = gradeBadgeStyle(label);
  const txt = gradeIconText(label);
  const isBlunder = label === "Blunder";
  const isInaccuracy = label === "Inaccuracy";

  return (
    <svg
      width={isBlunder ? 24 : isInaccuracy ? 22 : 18}
      height={18}
      viewBox="0 0 24 18"
      aria-hidden="true"
      style={{
        display: "inline-block",
        transform: isBlunder
          ? "rotate(-8deg)"
          : isInaccuracy
          ? "rotate(6deg)"
          : "rotate(-3deg)",
        filter: "drop-shadow(0 1px 0 rgba(0,0,0,0.08))",
        flexShrink: 0,
      }}
    >
      {isBlunder ? (
        <path
          d="M12 1.2 L14.3 3.1 L17.6 2.2 L18.2 5.2 L21.4 6.3 L19.8 9 L21.4 11.7 L18.2 12.8 L17.6 15.8 L14.3 14.9 L12 16.8 L9.7 14.9 L6.4 15.8 L5.8 12.8 L2.6 11.7 L4.2 9 L2.6 6.3 L5.8 5.2 L6.4 2.2 L9.7 3.1 Z"
          fill={s.iconFill}
          stroke={s.iconStroke}
          strokeWidth="1.1"
          strokeLinejoin="round"
        />
      ) : (
        <rect
          x="1.5"
          y="1.5"
          width="21"
          height="15"
          rx="7.5"
          ry="7.5"
          fill={s.iconFill}
          stroke={s.iconStroke}
          strokeWidth="1.1"
        />
      )}

      <ellipse
        cx="7"
        cy="5.2"
        rx="3.2"
        ry="1.6"
        fill="rgba(255,255,255,0.28)"
      />

      <text
        x="12"
        y="12"
        textAnchor="middle"
        fontSize={txt.length >= 2 ? "8.5" : "10.5"}
        fontWeight="900"
        fill={s.iconText}
        style={{ fontFamily: "Arial Black, Segoe UI, sans-serif" }}
      >
        {txt}
      </text>
    </svg>
  );
}

function MoveGradeBadge({ grade }) {
  const label = grade?.label || "";
  if (!label) return null;
  const s = gradeBadgeStyle(label);

  return (
    <span
      style={{
        marginLeft: 8,
        display: "inline-flex",
        alignItems: "center",
        gap: 5,
        fontSize: 11,
        fontWeight: 700,
        lineHeight: 1,
        padding: "3px 6px 3px 4px",
        borderRadius: 999,
        border: `1px solid ${s.border}`,
        background: s.bg,
        color: s.fg,
        boxShadow: "0 1px 0 rgba(0,0,0,0.03)",
        whiteSpace: "nowrap",
      }}
      title={label}
    >
      <CartoonGradeIcon label={label} />
      <span>{label}</span>
    </span>
  );
}

function App() {
  const [theme, setTheme] = useState(
    () => localStorage.getItem("theme") || "light"
  );
  const isDark = theme === "dark";

  useEffect(() => {
    localStorage.setItem("theme", theme);
  }, [theme]);

  const [boardSize, setBoardSize] = useState(() =>
    typeof window !== "undefined" ? getResponsiveBoardSize() : 520
  );

  useEffect(() => {
    function onResize() {
      setBoardSize(getResponsiveBoardSize());
    }
    window.addEventListener("resize", onResize);
    onResize();
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const ui = {
    appBg: isDark ? "#0f1115" : "#f6f7fb",
    panelBg: isDark ? "#171a21" : "#ffffff",
    panelAltBg: isDark ? "#1d212a" : "#fbfbfd",
    text: isDark ? "#e8ecf3" : "#16181d",
    subtext: isDark ? "#aeb7c6" : "#667085",
    border: isDark ? "#2a3140" : "#d9dee8",
    softBorder: isDark ? "#232a36" : "#e9edf3",
    inputBg: isDark ? "#11151c" : "#ffffff",
    inputBorder: isDark ? "#2c3443" : "#d5dbe6",
    buttonBg: isDark ? "#202633" : "#f3f5f9",
    buttonBorder: isDark ? "#313a4b" : "#d6ddea",
    buttonText: isDark ? "#e8ecf3" : "#20242c",
    selectedBg: isDark ? "#2a3447" : "#e9eef8",
    selectedBorder: isDark ? "#58a6ff" : "#2b6df6",
    error: isDark ? "#ff8f8f" : "#c1121f",
    shadowSm: isDark
      ? "0 2px 10px rgba(0,0,0,0.22)"
      : "0 2px 10px rgba(18,24,40,0.06)",
  };

  const [myName, setMyName] = useState("jlmmee");
  const [orientation, setOrientation] = useState("white");

  const [pgn, setPgn] = useState(SAMPLE_PGN);
  const [game] = useState(() => new Chess());
  const [movesSAN, setMovesSAN] = useState([]);
  const [selectedPly, setSelectedPly] = useState(0);
  const [fen, setFen] = useState(game.fen());

  const [analysis, setAnalysis] = useState(null);
  const [error, setError] = useState("");
  const [arrows, setArrows] = useState([]);
  const [topMoveMarkers, setTopMoveMarkers] = useState({});

  const [multipv, setMultipv] = useState(3);
  const [movetime, setMovetime] = useState(3000); // position analysis time per request

  const [isAnalyzing, setIsAnalyzing] = useState(false);

  const [fensByPly, setFensByPly] = useState([]);
  const [analysisByPly, setAnalysisByPly] = useState({});
  const [cacheByFen, setCacheByFen] = useState({});

  const [isAnalyzingGame, setIsAnalyzingGame] = useState(false);
  const [analyzedCount, setAnalyzedCount] = useState(0);
  const [totalToAnalyze, setTotalToAnalyze] = useState(0);
  const stopAnalyzeRef = useRef(false);

  const [evalByPly, setEvalByPly] = useState({});
  const [gradeByPly, setGradeByPly] = useState({});

  const moveListScrollRef = useRef(null);
  const selectedMoveButtonRef = useRef(null);

  const currentEval = evalByPly[selectedPly] ?? null;

  useEffect(() => {
    if (!selectedMoveButtonRef.current) return;
    try {
      selectedMoveButtonRef.current.scrollIntoView({
        block: "nearest",
        inline: "nearest",
        behavior: "smooth",
      });
    } catch {
      // ignore if not supported
    }
  }, [selectedPly]);

  function btnStyle(kind = "default", disabled = false) {
    let base;
    if (kind === "primary") {
      base = {
        border: "1px solid #2b6df6",
        background: "#2b6df6",
        color: "#fff",
        borderRadius: 8,
        padding: "7px 10px",
        cursor: "pointer",
        fontWeight: 700,
      };
    } else if (kind === "danger") {
      base = {
        border: `1px solid ${ui.border}`,
        background: isDark ? "#3a1f24" : "#fff1f2",
        color: isDark ? "#ffb3b8" : "#b42318",
        borderRadius: 8,
        padding: "7px 10px",
        cursor: "pointer",
        fontWeight: 600,
      };
    } else {
      base = {
        border: `1px solid ${ui.buttonBorder}`,
        background: ui.buttonBg,
        color: ui.buttonText,
        borderRadius: 8,
        padding: "7px 10px",
        cursor: "pointer",
        fontWeight: 600,
      };
    }
    return disabled ? { ...base, opacity: 0.55, cursor: "not-allowed" } : base;
  }

  function moveCellBg(ply) {
    const label = gradeByPly[ply]?.label;

    if (selectedPly === ply) {
      return isDark
        ? "linear-gradient(180deg, #31405c 0%, #2a3447 100%)"
        : "linear-gradient(180deg, #dfeaff 0%, #d6e4ff 100%)";
    }

    if (label === "Blunder") return isDark ? "#3a2025" : "#fff5f6";
    if (label === "Mistake") return isDark ? "#3a2a20" : "#fff8f2";
    if (label === "Inaccuracy") return isDark ? "#3a3520" : "#fffdf2";
    if (label === "Best/OK") return isDark ? "#1d3325" : "#f7fff8";
    return "transparent";
  }

  function loadPGN() {
    setError("");
    game.reset();

    const whiteName = getPgnHeader(pgn, "White");
    const blackName = getPgnHeader(pgn, "Black");

    if (myName.trim()) {
      const me = myName.trim().toLowerCase();
      if (whiteName.toLowerCase() === me) setOrientation("white");
      else if (blackName.toLowerCase() === me) setOrientation("black");
      else setOrientation("white");
    } else {
      setOrientation("white");
    }

    try {
      const cleaned = sanitizePgn(pgn);
      game.loadPgn(cleaned, { sloppy: true });
    } catch {
      setError("Failed to load PGN. Try a different PGN.");
      return;
    }

    const hist = game.history();
    setMovesSAN(hist);

    game.reset();
    const fens = [game.fen()];
    for (const san of hist) {
      const mv = game.move(san);
      if (!mv) break;
      fens.push(game.fen());
    }
    setFensByPly(fens);

    setAnalysisByPly({});
    setCacheByFen({});
    setEvalByPly({});
    setGradeByPly({});
    setAnalyzedCount(0);
    setTotalToAnalyze(0);
    setIsAnalyzingGame(false);
    stopAnalyzeRef.current = false;

    game.reset();
    setSelectedPly(0);
    setFen(game.fen());
    setAnalysis(null);
    setArrows([]);
    setTopMoveMarkers({});
  }

  function goToPly(ply) {
    setError("");
    game.reset();

    const hist = movesSAN.slice(0, ply);
    for (const san of hist) {
      const mv = game.move(san);
      if (!mv) break;
    }

    setSelectedPly(ply);
    setFen(game.fen());

    const cached = analysisByPly[ply];
    setAnalysis(cached || null);

    if (cached) {
      setArrows(analysisToArrows(cached));
      setTopMoveMarkers(analysisToTopMoveMarkers(cached));
    } else {
      setArrows([]);
      setTopMoveMarkers({});
    }
  }

  async function runAnalysis() {
    setError("");
    setIsAnalyzing(true);
    setAnalysis(null);
    setArrows([]);
    setTopMoveMarkers({});

    try {
      const res = await analyzePosition({
        fen,
        multipv: Number(multipv),
        movetime_ms: Number(movetime), // default 3000 per request
      });

      setAnalysis(res);
      setCacheByFen((prev) => ({ ...prev, [fen]: res }));
      setAnalysisByPly((prev) => ({ ...prev, [selectedPly]: res }));

      const ev = evalFromPrimary(res.primary);
      if (ev != null) {
        setEvalByPly((prev) => ({ ...prev, [selectedPly]: ev }));
      }

      setArrows(analysisToArrows(res));
      setTopMoveMarkers(analysisToTopMoveMarkers(res));
    } catch (e) {
      setError(String(e?.message || e));
    } finally {
      setIsAnalyzing(false);
    }
  }

  async function analyzeGame() {
    if (!fensByPly.length) {
      setError("Load a PGN first.");
      return;
    }

    setError("");
    setIsAnalyzingGame(true);
    stopAnalyzeRef.current = false;
    setAnalysis(null);
    setArrows([]);
    setTopMoveMarkers({});

    const total = fensByPly.length;
    setTotalToAnalyze(total);
    setAnalyzedCount(0);

    let localFenCache = { ...cacheByFen };
    let localByPly = { ...analysisByPly };
    let localEvalByPly = { ...evalByPly };

    try {
      for (let ply = 0; ply < total; ply++) {
        if (stopAnalyzeRef.current) break;

        const fenAtPly = fensByPly[ply];

        let res = localFenCache[fenAtPly];
        if (!res) {
          res = await analyzePosition({
            fen: fenAtPly,
            multipv: 3, // requested: in-game analysis MultiPV = 3
            movetime_ms: 1200, // requested: in-game analysis time = 200ms
          });
          localFenCache[fenAtPly] = res;
        }

        localByPly[ply] = res;

        const ev = evalFromPrimary(res.primary);
        if (ev != null) localEvalByPly[ply] = ev;

        setAnalyzedCount(ply + 1);

        if (ply === selectedPly) {
          setAnalysis(res);
          setArrows(analysisToArrows(res));
          setTopMoveMarkers(analysisToTopMoveMarkers(res));
        }
      }
    } catch (e) {
      setError(String(e?.message || e));
    } finally {
      setCacheByFen(localFenCache);
      setAnalysisByPly(localByPly);
      setEvalByPly(localEvalByPly);
      setGradeByPly(computeGradesFromEvals(localEvalByPly, movesSAN.length));
      setIsAnalyzingGame(false);
    }
  }

  function stopAnalyzeGame() {
    stopAnalyzeRef.current = true;
  }

  const moveList = useMemo(() => {
    const rows = [];
    for (let i = 0; i < movesSAN.length; i += 2) {
      rows.push({
        moveNo: i / 2 + 1,
        w: movesSAN[i] || "",
        b: movesSAN[i + 1] || "",
        wPly: i + 1,
        bPly: i + 2,
      });
    }
    return rows;
  }, [movesSAN]);

  return (
    <div
      style={{
        display: "flex",
        gap: 20,
        padding: 16,
        fontFamily: "Inter, Segoe UI, Roboto, sans-serif",
        background: ui.appBg,
        color: ui.text,
        height: "100vh",
        overflow: "hidden",
        boxSizing: "border-box",
        alignItems: "stretch",
      }}
    >
      {/* Left panel */}
      <div
        style={{
          width: boardSize + 52,
          background: ui.panelBg,
          border: `1px solid ${ui.softBorder}`,
          borderRadius: 12,
          padding: 12,
          boxShadow: ui.shadowSm,
          maxHeight: "calc(100vh - 32px)",
          overflow: "auto",
          flexShrink: 0,
        }}
      >
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            marginBottom: 10,
            gap: 10,
          }}
        >
          <h2 style={{ margin: 0, color: ui.text }}>Chess Analyzer (MVP)</h2>
          <button
            onClick={() => setTheme(isDark ? "light" : "dark")}
            style={btnStyle()}
            title="Toggle light/dark mode"
          >
            {isDark ? "☀️ Light" : "🌙 Dark"}
          </button>
        </div>

        <div style={{ display: "flex", gap: 10, alignItems: "flex-start" }}>
          {/* Eval bar */}
          <div
            style={{
              width: 26,
              height: boardSize,
              border: `1px solid ${isDark ? "#3a4353" : "#cfd7e3"}`,
              borderRadius: 10,
              overflow: "hidden",
              background: isDark ? "#11161f" : "#eef2f8",
              flexShrink: 0,
              position: "relative",
              boxShadow: isDark
                ? "inset 0 1px 0 rgba(255,255,255,0.05), inset 0 -1px 0 rgba(0,0,0,0.35), 0 2px 6px rgba(0,0,0,0.18)"
                : "inset 0 1px 0 rgba(255,255,255,0.9), inset 0 -1px 0 rgba(0,0,0,0.06), 0 2px 6px rgba(18,24,40,0.08)",
            }}
          >
            {(() => {
              const ev = currentEval ?? 0;
              const c = clamp(ev, -5, 5);
              const pctWhite = (c + 5) / 10;
              const whiteHeight = Math.round(pctWhite * boardSize);
              const blackHeight = boardSize - whiteHeight;

              return (
                <div
                  style={{
                    height: boardSize,
                    display: "flex",
                    flexDirection: "column",
                    position: "relative",
                  }}
                >
                  <div
                    style={{
                      height: blackHeight,
                      background: isDark
                        ? "linear-gradient(to right, #050608 0%, #0d1016 45%, #161b24 100%)"
                        : "linear-gradient(to right, #0f1218 0%, #181c24 45%, #262c36 100%)",
                      boxShadow:
                        blackHeight > 0
                          ? "inset 0 -1px 0 rgba(255,255,255,0.04)"
                          : "none",
                    }}
                  />

                  <div
                    style={{
                      height: whiteHeight,
                      background: isDark
                        ? "linear-gradient(to right, #d9dee8 0%, #eef2f8 48%, #ffffff 100%)"
                        : "linear-gradient(to right, #e7ebf3 0%, #f6f8fc 50%, #ffffff 100%)",
                      boxShadow:
                        whiteHeight > 0
                          ? "inset 0 1px 0 rgba(255,255,255,0.65)"
                          : "none",
                    }}
                  />

                  <div
                    style={{
                      position: "absolute",
                      top: 0,
                      bottom: 0,
                      left: 2,
                      width: 5,
                      background:
                        "linear-gradient(to right, rgba(255,255,255,0.18), rgba(255,255,255,0.02))",
                      pointerEvents: "none",
                    }}
                  />

                  <div
                    style={{
                      position: "absolute",
                      left: 0,
                      right: 0,
                      top: blackHeight - 1,
                      height: 2,
                      background: isDark
                        ? "rgba(255,255,255,0.14)"
                        : "rgba(0,0,0,0.10)",
                      pointerEvents: "none",
                    }}
                  />
                </div>
              );
            })()}
          </div>

          {/* Board + legend */}
          <div style={{ width: boardSize, flexShrink: 0 }}>
            <Chessboard
              id="main-board"
              position={fen}
              areArrowsAllowed={true}
              customArrows={arrows}
              customSquareStyles={topMoveMarkers}
              boardOrientation={orientation}
              boardWidth={boardSize}
            />

            <div
              style={{
                marginTop: 8,
                display: "flex",
                gap: 12,
                fontSize: 12,
                color: ui.subtext,
                flexWrap: "wrap",
              }}
            >
              <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <span
                  style={{
                    width: 10,
                    height: 10,
                    borderRadius: 999,
                    background: "rgba(46,204,113,0.95)",
                    display: "inline-block",
                  }}
                />
                #1 best
              </span>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <span
                  style={{
                    width: 10,
                    height: 10,
                    borderRadius: 999,
                    background: "rgba(102,255,178,0.85)",
                    display: "inline-block",
                  }}
                />
                #2
              </span>
              <span style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
                <span
                  style={{
                    width: 10,
                    height: 10,
                    borderRadius: 999,
                    background: "rgba(255,215,0,0.85)",
                    display: "inline-block",
                  }}
                />
                #3
              </span>
            </div>
          </div>
        </div>

        <div
          style={{
            marginTop: 12,
            display: "flex",
            gap: 8,
            alignItems: "center",
            flexWrap: "wrap",
          }}
        >
          <button
            onClick={runAnalysis}
            disabled={isAnalyzing || isAnalyzingGame}
            style={btnStyle("primary", isAnalyzing || isAnalyzingGame)}
          >
            {isAnalyzing ? "Analyzing..." : "Analyze position"}
          </button>

          <button
            onClick={analyzeGame}
            disabled={isAnalyzingGame || !movesSAN.length}
            style={btnStyle("primary", isAnalyzingGame || !movesSAN.length)}
            title="Analyzes all positions in the loaded game (fixed at MultiPV 3 / 200ms)"
          >
            {isAnalyzingGame ? "Analyzing game..." : "Analyze game"}
          </button>

          <button
            onClick={stopAnalyzeGame}
            disabled={!isAnalyzingGame}
            style={btnStyle("danger", !isAnalyzingGame)}
          >
            Stop
          </button>

          <label
            style={{
              display: "flex",
              alignItems: "center",
              gap: 6,
              color: ui.subtext,
            }}
            title="Used for Analyze position"
          >
            MultiPV
            <input
              type="number"
              min="1"
              max="6"
              value={multipv}
              onChange={(e) => setMultipv(e.target.value)}
              style={{
                width: 60,
                background: ui.inputBg,
                color: ui.text,
                border: `1px solid ${ui.inputBorder}`,
                borderRadius: 8,
                padding: "6px 8px",
              }}
              disabled={isAnalyzingGame}
            />
          </label>

          <label
            style={{
              display: "flex",
              alignItems: "center",
              gap: 6,
              color: ui.subtext,
            }}
            title="Used for Analyze position (default 3000ms)"
          >
            Time (ms)
            <input
              type="number"
              min="100"
              max="10000"
              step="100"
              value={movetime}
              onChange={(e) => setMovetime(e.target.value)}
              style={{
                width: 90,
                background: ui.inputBg,
                color: ui.text,
                border: `1px solid ${ui.inputBorder}`,
                borderRadius: 8,
                padding: "6px 8px",
              }}
              disabled={isAnalyzingGame}
            />
          </label>

          {totalToAnalyze > 0 && (
            <div style={{ marginLeft: "auto", color: ui.subtext }}>
              Analyzed: {analyzedCount}/{totalToAnalyze}
            </div>
          )}
        </div>

        {analysis && (
          <div
            style={{
              marginTop: 12,
              padding: 10,
              border: `1px solid ${ui.border}`,
              borderRadius: 10,
              background: ui.panelAltBg,
              color: ui.text,
            }}
          >
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                gap: 12,
                flexWrap: "wrap",
              }}
            >
              <div>
                <b>Best move:</b> {analysis.bestmove_san || analysis.bestmove}
                <span style={{ marginLeft: 8, opacity: 0.7 }}>
                  ({analysis.bestmove})
                </span>
              </div>
              <div>
                <b>Eval:</b> {scoreToHuman(analysis.primary)}
              </div>
            </div>

            <div style={{ marginTop: 8 }}>
              <b>Top lines:</b>
              <ol style={{ marginTop: 6, marginBottom: 0 }}>
                {analysis.lines?.map((ln) => {
                  const pvShown = (ln.pv_san?.length ? ln.pv_san : ln.pv) || [];
                  return (
                    <li key={ln.multipv}>
                      <b style={{ marginRight: 6 }}>#{ln.multipv}</b>
                      <b>{scoreToHuman(ln)}</b>{" "}
                      <span style={{ opacity: 0.8 }}>
                        PV: {pvShown.slice(0, 10).join(" ")}
                        {pvShown.length > 10 ? " ..." : ""}
                      </span>
                    </li>
                  );
                })}
              </ol>
            </div>
          </div>
        )}

        {error && (
          <div
            style={{
              marginTop: 12,
              color: ui.error,
              background: isDark
                ? "rgba(255,143,143,0.08)"
                : "rgba(193,18,31,0.05)",
              border: `1px solid ${isDark ? "#5a2d33" : "#f0c2c7"}`,
              borderRadius: 8,
              padding: "8px 10px",
            }}
          >
            <b>Error:</b> {error}
          </div>
        )}
      </div>

      {/* Right panel */}
      <div
        style={{
          flex: 1,
          minWidth: 420,
          background: ui.panelBg,
          border: `1px solid ${ui.softBorder}`,
          borderRadius: 12,
          padding: 12,
          boxShadow: ui.shadowSm,
          display: "flex",
          flexDirection: "column",
          height: "calc(100vh - 32px)",
          boxSizing: "border-box",
          overflow: "hidden",
          minHeight: 0,
        }}
      >
        <h3 style={{ marginTop: 0, marginBottom: 8, color: ui.text }}>PGN</h3>

        <input
          type="file"
          accept=".pgn,.txt"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (!file) return;
            const reader = new FileReader();
            reader.onload = () => setPgn(String(reader.result || ""));
            reader.readAsText(file);
          }}
          style={{ marginBottom: 8, color: ui.text }}
        />

        <div
          style={{
            marginBottom: 8,
            display: "flex",
            gap: 8,
            alignItems: "center",
          }}
        >
          <label style={{ fontSize: 14, color: ui.subtext }}>My username:</label>
          <input
            value={myName}
            onChange={(e) => setMyName(e.target.value)}
            placeholder="e.g. B0S5MAN"
            style={{
              flex: 1,
              padding: "6px 8px",
              background: ui.inputBg,
              color: ui.text,
              border: `1px solid ${ui.inputBorder}`,
              borderRadius: 8,
            }}
          />
        </div>

        <textarea
          value={pgn}
          onChange={(e) => setPgn(e.target.value)}
          rows={10}
          style={{
            width: "100%",
            minHeight: 180,
            fontFamily: "Consolas, Menlo, monospace",
            background: ui.inputBg,
            color: ui.text,
            border: `1px solid ${ui.inputBorder}`,
            borderRadius: 8,
            padding: 8,
            boxSizing: "border-box",
            resize: "vertical",
            marginBottom: 8,
          }}
        />

        <div
          style={{
            marginBottom: 8,
            display: "flex",
            gap: 8,
            alignItems: "center",
            flexWrap: "wrap",
          }}
        >
          <button onClick={loadPGN} style={btnStyle()}>
            Load PGN
          </button>

          <button
            onClick={() => goToPly(0)}
            disabled={movesSAN.length === 0}
            style={btnStyle("default", movesSAN.length === 0)}
          >
            Start
          </button>

          <button
            onClick={() => goToPly(Math.max(0, selectedPly - 1))}
            disabled={selectedPly === 0}
            style={btnStyle("default", selectedPly === 0)}
          >
            ◀
          </button>

          <button
            onClick={() => goToPly(Math.min(movesSAN.length, selectedPly + 1))}
            disabled={selectedPly >= movesSAN.length}
            style={btnStyle("default", selectedPly >= movesSAN.length)}
          >
            ▶
          </button>

          <div style={{ marginLeft: "auto", color: ui.subtext }}>
            Ply: {selectedPly}/{movesSAN.length}
          </div>
        </div>

        <h3 style={{ margin: "8px 0", color: ui.text }}>Move list</h3>

        <div
          ref={moveListScrollRef}
          style={{
            flex: 1,
            minHeight: 180,
            overflow: "auto",
            border: `1px solid ${ui.softBorder}`,
            borderRadius: 10,
            background: ui.panelAltBg,
          }}
        >
          <table
            style={{ width: "100%", borderCollapse: "collapse", color: ui.text }}
          >
            <thead style={{ position: "sticky", top: 0, zIndex: 1 }}>
              <tr
                style={{
                  textAlign: "left",
                  color: ui.subtext,
                  background: isDark ? "#1a1f28" : "#f8f9fc",
                }}
              >
                <th
                  style={{
                    padding: "8px 10px",
                    borderBottom: `1px solid ${ui.softBorder}`,
                    width: 48,
                  }}
                >
                  #
                </th>
                <th
                  style={{
                    padding: "8px 10px",
                    borderBottom: `1px solid ${ui.softBorder}`,
                  }}
                >
                  White
                </th>
                <th
                  style={{
                    padding: "8px 10px",
                    borderBottom: `1px solid ${ui.softBorder}`,
                  }}
                >
                  Black
                </th>
              </tr>
            </thead>

            <tbody>
              {moveList.map((r) => (
                <tr
                  key={r.moveNo}
                  style={{
                    borderTop: `1px solid ${isDark ? "#252d3a" : "#eef1f6"}`,
                  }}
                >
                  <td style={{ padding: "8px 10px", width: 50 }}>{r.moveNo}</td>

                  <td style={{ padding: "8px 10px" }}>
                    <button
                      ref={selectedPly === r.wPly ? selectedMoveButtonRef : null}
                      onClick={() => goToPly(r.wPly)}
                      style={{
                        width: "100%",
                        textAlign: "left",
                        background: moveCellBg(r.wPly),
                        border: "none",
                        padding: "6px 8px",
                        cursor: "pointer",
                        borderRadius: 8,
                        color: ui.text,
                        outline:
                          selectedPly === r.wPly
                            ? `2px solid ${ui.selectedBorder}`
                            : "none",
                        boxShadow:
                          selectedPly === r.wPly
                            ? isDark
                              ? "0 0 0 2px rgba(88,166,255,0.20)"
                              : "0 0 0 2px rgba(43,109,246,0.16)"
                            : "none",
                        fontWeight: selectedPly === r.wPly ? 700 : 500,
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                        flexWrap: "wrap",
                      }}
                      disabled={!r.w}
                      title="Go to after White's move"
                    >
                      <span>{r.w}</span>
                      <MoveGradeBadge grade={gradeByPly[r.wPly]} />
                    </button>
                  </td>

                  <td style={{ padding: "8px 10px" }}>
                    <button
                      ref={selectedPly === r.bPly ? selectedMoveButtonRef : null}
                      onClick={() => goToPly(r.bPly)}
                      style={{
                        width: "100%",
                        textAlign: "left",
                        background: moveCellBg(r.bPly),
                        border: "none",
                        padding: "6px 8px",
                        cursor: "pointer",
                        borderRadius: 8,
                        color: ui.text,
                        outline:
                          selectedPly === r.bPly
                            ? `2px solid ${ui.selectedBorder}`
                            : "none",
                        boxShadow:
                          selectedPly === r.bPly
                            ? isDark
                              ? "0 0 0 2px rgba(88,166,255,0.20)"
                              : "0 0 0 2px rgba(43,109,246,0.16)"
                            : "none",
                        fontWeight: selectedPly === r.bPly ? 700 : 500,
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "space-between",
                        gap: 8,
                        flexWrap: "wrap",
                      }}
                      disabled={!r.b}
                      title="Go to after Black's move"
                    >
                      <span>{r.b}</span>
                      <MoveGradeBadge grade={gradeByPly[r.bPly]} />
                    </button>
                  </td>
                </tr>
              ))}

              {moveList.length === 0 && (
                <tr>
                  <td colSpan="3" style={{ padding: 12, color: ui.subtext }}>
                    Load a PGN to see moves here.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        <div style={{ marginTop: 10, fontSize: 13, color: ui.subtext, flexShrink: 0 }}>
          Tip: <b>Analyze position</b> uses your controls (default 3000ms).{" "}
          <b>Analyze game</b> is fixed to MultiPV 3 / 1200ms.
        </div>
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")).render(<App />);
