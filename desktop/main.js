const { app, BrowserWindow } = require("electron");
const path = require("path");
const { spawn } = require("child_process");

// IMPORTANT: must match package.json build.appId exactly
app.setAppUserModelId("com.chessanalyzer.mvp");

let backendProc = null;

function getBackendExePath() {
  if (app.isPackaged) {
    // from extraResources -> resources/
    return path.join(process.resourcesPath, "chess-analyzer-backend.exe");
  }
  // dev: built backend exe
  return path.join(__dirname, "..", "backend", "dist", "chess-analyzer-backend.exe");
}

function getStockfishPath() {
  if (app.isPackaged) {
    // If you are NOT packaging stockfish, this will not exist.
    // In that case you should prompt user / config later.
    return path.join(process.resourcesPath, "stockfish.exe");
  }
  // dev path
  return path.join(__dirname, "..", "stockfish", "stockfish.exe");
}

function startBackend() {
  const backendExe = getBackendExePath();
  const stockfishExe = getStockfishPath();

  backendProc = spawn(backendExe, [], {
    env: {
      ...process.env,
      STOCKFISH_PATH: stockfishExe,
    },
    windowsHide: true,
    stdio: "ignore",
  });

  backendProc.on("exit", (code) => {
    backendProc = null;
    console.log("Backend exited with code:", code);
  });

  backendProc.on("error", (err) => {
    console.error("Failed to start backend:", err);
  });
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1100,
    height: 750,
    webPreferences: {
      nodeIntegration: true,
      contextIsolation: false,
    },
  });

  // Helps Windows shell correctly associate icon/identity for the window
  win.setAppDetails({ appId: "com.chessanalyzer.mvp" });

  // Debug hooks
  win.webContents.on("did-fail-load", (event, errorCode, errorDescription, validatedURL) => {
    console.error("did-fail-load", { errorCode, errorDescription, validatedURL });
  });
  win.webContents.on("render-process-gone", (event, details) => {
    console.error("render-process-gone", details);
  });

  const isDev = !app.isPackaged;

  if (isDev) {
    win.loadURL("http://localhost:5173");
  } else {
    // packaged app path
    win.loadFile(path.join(app.getAppPath(), "dist", "index.html"));
    // win.webContents.openDevTools({ mode: "detach" });
  }
}

app.whenReady().then(() => {
  startBackend();
  createWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on("before-quit", () => {
  try {
    backendProc?.kill();
  } catch {}
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
});