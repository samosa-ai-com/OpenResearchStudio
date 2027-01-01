import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { installVitePreloadErrorHandler } from "@/lib/chunkRecovery";
import { App } from "./App";
import "./index.css";

installVitePreloadErrorHandler();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
