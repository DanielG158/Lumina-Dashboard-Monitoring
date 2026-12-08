import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { autoStackTables } from "./tables";
import { trackForms } from "./unsaved";

autoStackTables();
trackForms();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary what="Lumina">
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
