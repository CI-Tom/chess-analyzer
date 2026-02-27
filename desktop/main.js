const { app, BrowserWindow } = require("electron");
const path = require("path");
const { execFile } = require("child_process");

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
    return path.join(process.resourcesPath, "stockfish.exe");
  }
  // Dev path (local stockfish folder)
  return path.join(__dirname, "..", "stockfish", "stockfish.exe");
}

function startBackend() {
  const backendExe = getBackendExePath();
  const stockfishExe = getStockfishPath();

  backendProc = execFile(
    backendExe,
    [],
    {
      windowsHide: true,
      env: {
        ...process.env,
        STOCKFISH_PATH: stockfishExe
      },
    },
    (err, stdout, stderr) => {
      // This callback only fires if the process exits or errors.
      // Helpful for debugging when analysis "Failed to fetch".
      if (err) {
        console.error("Backend failed:", err);
      }
      if (stdout) console.log("Backend stdout:", stdout);
      if (stderr) console.error("Backend stderr:", stderr);
    }
  );

  backendProc.on("exit", (code) => {
    backendProc = null;
    console.log("Backend exited with code:", code);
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

function stopBackend() {
  try {
    if (backendProc && !backendProc.killed) {
      backendProc.kill();
    }
  } catch {}
  backendProc = null;
}

app.on("before-quit", () => {
  stopBackend();
});

app.on("window-all-closed", () => {
  stopBackend();
  if (process.platform !== "darwin") app.quit();
});