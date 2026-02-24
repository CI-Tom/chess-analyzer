export async function analyzePosition({ fen, multipv = 3, movetime_ms = 800 }) {
  const resp = await fetch("http://127.0.0.1:8000/analyze", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ fen, multipv, movetime_ms })
  });

  if (!resp.ok) {
    const txt = await resp.text();
    throw new Error(txt);
  }
  return resp.json();
}