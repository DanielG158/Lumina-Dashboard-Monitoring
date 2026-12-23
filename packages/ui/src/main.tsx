import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { startDevice } from "./device";
import { autoStackTables } from "./tables";
import { trackForms } from "./unsaved";

autoStackTables();
trackForms();
startDevice();

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary what="Lumina">
      <App />
    </ErrorBoundary>
  </StrictMode>,
);
