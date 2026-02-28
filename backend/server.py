import os
import sys
import queue
import re
import subprocess
import threading
import time
from pathlib import Path
from typing import Any, Dict, List, Optional

import chess
from fastapi import FastAPI, HTTPException, Depends
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel


class StockfishUCI:
    def __init__(self, path: str):
        if not os.path.exists(path):
            raise FileNotFoundError(f"Stockfish not found at: {path}")

        creationflags = 0
        startupinfo = None

        if os.name == "nt":
            creationflags = subprocess.CREATE_NO_WINDOW
            startupinfo = subprocess.STARTUPINFO()
            startupinfo.dwFlags |= subprocess.STARTF_USESHOWWINDOW

        self.proc = subprocess.Popen(
            [path],
            stdin=subprocess.PIPE,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            bufsize=1,
            creationflags=creationflags,
            startupinfo=startupinfo,
        )

        self._q: "queue.Queue[str]" = queue.Queue()
        self._reader_thread = threading.Thread(target=self._reader, daemon=True)
        self._reader_thread.start()

        self._send("uci")
        self._wait_for("uciok", timeout=5)
        self._send("isready")
        self._wait_for("readyok", timeout=5)

        self.set_option("Ponder", "false")

    def _reader(self):
        assert self.proc.stdout is not None
        for line in self.proc.stdout:
            self._q.put(line.rstrip("\n"))

    def _send(self, cmd: str):
        if self.proc.stdin is None:
            raise RuntimeError("Stockfish stdin closed")
        self.proc.stdin.write(cmd + "\n")
        self.proc.stdin.flush()

    def _wait_for(self, token: str, timeout: float = 2.0) -> List[str]:
        lines = []
        start = time.time()
        while time.time() - start < timeout:
            try:
                line = self._q.get(timeout=timeout)
                lines.append(line)
                if token in line:
                    return lines
            except queue.Empty:
                break
        raise TimeoutError(f"Timed out waiting for {token}")

    def set_option(self, name: str, value: str):
        self._send(f"setoption name {name} value {value}")

    def analyze(self, fen: str, multipv: int = 3, movetime_ms: int = 800) -> Dict[str, Any]:
        self._send("stop")
        self.set_option("MultiPV", str(multipv))
        self._send(f"position fen {fen}")
        self._send(f"go movetime {movetime_ms}")

        info_lines: List[str] = []
        bestmove_line = None

        start = time.time()
        timeout = max(2.0, movetime_ms / 1000.0 + 2.0)
        while time.time() - start < timeout:
            try:
                line = self._q.get(timeout=timeout)
            except queue.Empty:
                break

            if line.startswith("info "):
                info_lines.append(line)
            elif line.startswith("bestmove "):
                bestmove_line = line
                break

        if not bestmove_line:
            raise RuntimeError("No bestmove returned from Stockfish.")

        multipv_map: Dict[int, Dict[str, Any]] = {}

        mp_re = re.compile(r"\bmultipv\s+(\d+)\b")
        score_re = re.compile(r"\bscore\s+(cp|mate)\s+(-?\d+)\b")
        pv_re = re.compile(r"\bpv\s+(.+)$")

        for line in info_lines:
            mp_m = mp_re.search(line)
            if not mp_m:
                continue
            mp = int(mp_m.group(1))

            score_m = score_re.search(line)
            pv_m = pv_re.search(line)

            if not score_m or not pv_m:
                continue

            score_type = score_m.group(1)
            score_val = int(score_m.group(2))
            pv_moves = pv_m.group(1).strip().split()

            multipv_map[mp] = {
                "multipv": mp,
                "scoreType": score_type,
                "scoreValue": score_val,
                "pv": pv_moves,
            }

        lines_out = [multipv_map[k] for k in sorted(multipv_map.keys())][:multipv]
        bestmove = bestmove_line.split()[1]
        primary = multipv_map.get(1)

        # Convert bestmove to SAN if possible
        bestmove_san = None
        try:
            b = chess.Board(fen)
            mv = chess.Move.from_uci(bestmove)
            if mv in b.legal_moves:
                bestmove_san = b.san(mv)
        except (ValueError, chess.InvalidMoveError):
            bestmove_san = None

        # Convert each PV to SAN
        for ln in lines_out:
            pv = ln.get("pv", [])
            ln["pv_san"] = uci_line_to_san(fen, pv)

        return {
            "bestmove": bestmove,
            "bestmove_san": bestmove_san,
            "lines": lines_out,
            "primary": primary,
        }


def uci_line_to_san(fen: str, uci_moves: List[str]) -> List[str]:
    board = chess.Board(fen)
    san_moves: List[str] = []
    for u in uci_moves:
        if not u or u in ("(none)", "0000"):
            break
        try:
            mv = chess.Move.from_uci(u)
            if mv not in board.legal_moves:
                break
            san_moves.append(board.san(mv))
            board.push(mv)
        except (ValueError, chess.InvalidMoveError):
            break
    return san_moves


class AnalyzeRequest(BaseModel):
    fen: str
    multipv: int = 3
    movetime_ms: int = 800


class AnalyzeResponse(BaseModel):
    bestmove: str
    bestmove_san: Optional[str] = None
    lines: List[Dict[str, Any]]
    primary: Optional[Dict[str, Any]] = None


def resolve_stockfish_path() -> str:
    # 1) Env var wins (Electron sets this)
    p = (os.environ.get("STOCKFISH_PATH") or "").strip()
    if p and os.path.isfile(p):
        return p

    # 2) Packaged (PyInstaller): look next to the backend exe
    # sys.executable points to chess-analyzer-backend.exe when frozen
    if getattr(sys, "frozen", False):
        exe_dir = Path(sys.executable).resolve().parent
        candidate = exe_dir / "stockfish.exe"
        if candidate.is_file():
            return str(candidate)

    # 3) Dev fallback: repo_root/stockfish/stockfish.exe
    here = Path(__file__).resolve()
    candidate = here.parent.parent / "stockfish" / "stockfish.exe"
    if candidate.is_file():
        return str(candidate)

    return ""


app = FastAPI()

app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
_engine: Optional[StockfishUCI] = None


@app.on_event("startup")
def startup():
    stockfish_path = resolve_stockfish_path()

    if not stockfish_path:
        raise RuntimeError(
            "Stockfish not found. Either set STOCKFISH_PATH, or place stockfish.exe "
            "next to chess-analyzer-backend.exe."
        )

    engine = StockfishUCI(stockfish_path)
    app.state.engine = engine


def get_engine() -> StockfishUCI:
    if not hasattr(app.state, "engine") or app.state.engine is None:
        raise HTTPException(status_code=500, detail="Engine not initialized.")
    return app.state.engine


@app.post("/analyze", response_model=AnalyzeResponse)
def analyze(req: AnalyzeRequest, engine: StockfishUCI = Depends(get_engine)):
    try:
        return engine.analyze(req.fen, req.multipv, req.movetime_ms)
    except Exception as e:
        raise HTTPException(status_code=500, detail=str(e)) from e


if __name__ == "__main__":
    import uvicorn

    # Optional: fail fast with a clear message
    if not resolve_stockfish_path():
        raise RuntimeError(
            "Stockfish not found. Set STOCKFISH_PATH or put stockfish.exe next to the backend exe."
        )

    uvicorn.run(app, host="127.0.0.1", port=8000, log_level="info")
