import React from "react";
import ReactDOM from "react-dom/client";
import App from "./App";

// Follow the system until the saved setting has loaded, so a dark desktop
// does not get a white flash at startup.
document.documentElement.dataset.theme = window.matchMedia("(prefers-color-scheme: dark)").matches
  ? "dark"
  : "light";

async function start() {
  // Opened in a plain browser during development: use the in-memory backend.
  if (import.meta.env.DEV && !("__TAURI_INTERNALS__" in window)) {
    const { installMockBackend } = await import("./dev/mockBackend");
    installMockBackend();
  }
  ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
    <React.StrictMode>
      <App />
    </React.StrictMode>,
  );
}

void start();
