import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { installVitePreloadErrorHandler } from "@/lib/chunkRecovery";
import { installGlobalErrorHandlers } from "@/lib/globalErrorHandlers";
import { App } from "./App";
import "./index.css";

installVitePreloadErrorHandler();
installGlobalErrorHandlers();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
