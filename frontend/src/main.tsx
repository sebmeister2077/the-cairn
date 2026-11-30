import { createRoot } from "react-dom/client";
import { Provider } from "react-redux";
import "./index.css";
import App from "./App.tsx";
import { I18nProvider } from "./lib/i18n";
import { ThemeProvider } from "./components/prefferences/ThemeProvider.tsx";
import { Toaster } from "./components/ui/toast.tsx";
import { setPrototypes } from "./lib/helpers/prototypes.ts";
import { prewarmFingerprint } from "./lib/fingerprint";
import { store } from "./store";

setPrototypes();
// Compute the (in-memory only) fingerprint off the critical path so API
// requests rarely have to wait for it. Whether it's *sent* is decided per
// request in lib/helpers/http.ts.
if ("requestIdleCallback" in window) {
  window.requestIdleCallback(() => prewarmFingerprint(), { timeout: 2000 });
} else {
  setTimeout(prewarmFingerprint, 500);
}
createRoot(document.getElementById("root")!).render(
  // <StrictMode>
  // Redux Provider must wrap ThemeProvider because ThemeProvider now reads
  // its preference via useAppSelector against this store.
  <Provider store={store}>
    <I18nProvider>
      <ThemeProvider>
        <App />
        <Toaster />
      </ThemeProvider>
    </I18nProvider>
  </Provider>,
  // </StrictMode >
);
