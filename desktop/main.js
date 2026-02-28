// desktop/main.js

const { app, BrowserWindow } = require("electron");
const path = require("path");
const { execFile, execSync } = require("child_process");

app.setAppUserModelId("com.chessanalyzer.mvp");

let backendProc = null;

function getBackendExePath() {
  // Packaged (installed) app: backend is copied into resources via electron-builder extraResources
  if (app.isPackaged) {
    return path.join(process.resourcesPath, "chess-analyzer-backend.exe");
  }
  // Dev: backend exe built by PyInstaller
  return path.join(__dirname, "..", "backend", "dist", "chess-analyzer-backend.exe");
}

function getStockfishPath() {
  // Packaged: stockfish copied into resources via extraResources
  if (app.isPackaged) {
    return path.join(process.resourcesPath, "stockfish.exe");
  }
  // Dev: stockfish in repo folder
  return path.join(__dirname, "..", "stockfish", "stockfish.exe");
}

function stopBackend() {
  // Kill the process we started (and its children)
  try {
    if (backendProc?.pid) {
      execSync(`taskkill /PID ${backendProc.pid} /T /F`, { stdio: "ignore" });
    }
  } catch {}

  // Safety net: kill any stray backend left running (prevents "works once" / port stuck)
  try {
    if(app.isPackaged) {
      execSync(`taskkill /IM chess-analyzer-backend.exe /T /F`, { stdio: "ignore" });
    }
  } catch {}

  backendProc = null;
}

function startBackend() {
  // Always clean up any leftover instance first
  stopBackend();

  const backendExe = getBackendExePath();
  const stockfishExe = getStockfishPath();

  backendProc = execFile(
    backendExe,
    [],
    {
      windowsHide: true, // hide any console window if it would appear
      stdio: "ignore",
      env: {
        ...process.env,
        STOCKFISH_PATH: stockfishExe,
      },
    },
    // Callback fires if process exits or errors
    (err, stdout, stderr) => {
      if (err) console.error("Backend exited/errored:", err);
      if (stdout) console.log("Backend stdout:", stdout);
      if (stderr) console.error("Backend stderr:", stderr);
    }
  );

  backendProc.on("exit", () => {
    backendProc = null;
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

  const isDev = !app.isPackaged;

  // Helpful debugging hooks (safe to keep)
  win.webContents.on("did-fail-load", (event, errorCode, errorDescription, validatedURL) => {
    console.error("did-fail-load", { errorCode, errorDescription, validatedURL });
  });
  win.webContents.on("render-process-gone", (event, details) => {
    console.error("render-process-gone", details);
  });

  if (isDev) {
    win.loadURL("http://localhost:5173");
  } else {
    // Packaged: load the built Vite files from dist/
    win.loadFile(path.join(app.getAppPath(), "dist", "index.html"));
  }
}

app.whenReady().then(() => {
  startBackend();
  createWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

// Make sure backend dies when the app is quitting
app.on("before-quit", () => {
  stopBackend();
});

// Also stop backend when all windows are closed
app.on("window-all-closed", () => {
  stopBackend();
  if (process.platform !== "darwin") app.quit();
});