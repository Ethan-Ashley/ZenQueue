import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.tsx";
import { takeTokenFromAddress } from "./api.ts";
import "./style.css";

takeTokenFromAddress();
// Pasting the token link into a tab that already shows the page changes only the fragment,
// which does not reload the page.
window.addEventListener("hashchange", () => {
  takeTokenFromAddress();
  location.reload();
});
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
