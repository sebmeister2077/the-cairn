/**
 * Build-time renderer for pages whose content depends neither on the API nor
 * on the visitor. plugins/seo.ts builds this module for SSR and writes its
 * output into the route's static index.html, so crawlers get the page text
 * without running JavaScript. The client still mounts with createRoot, which
 * replaces this markup.
 *
 * Only the page itself is rendered (in English, with default preferences),
 * not the app shell: the header and dialogs need browser state.
 */
import { configureStore } from "@reduxjs/toolkit";
import { renderToString } from "react-dom/server";
import { Provider } from "react-redux";
import { MemoryRouter, Route, Routes, matchRoutes, type RouteObject } from "react-router-dom";
import { DEFAULT_LOCALE, I18nProvider } from "@/lib/i18n";
import { BlogIndexPage } from "@/pages/blog/BlogIndexPage";
import { BlogPostPage } from "@/pages/blog/BlogPostPage";
import { GeneralPage } from "@/pages/other/GeneralPage";
import { PrivacyPage } from "@/pages/other/PrivacyPage";
import { TermsPage } from "@/pages/other/TermsPage";
import { dateFormatSlice, initialDateFormatState } from "@/store/slices/dateFormat";
import { i18nSlice } from "@/store/slices/i18n";

const ROUTES: RouteObject[] = [
  { path: "/general", element: <GeneralPage /> },
  { path: "/blog", element: <BlogIndexPage /> },
  { path: "/blog/:slug", element: <BlogPostPage /> },
  { path: "/privacy", element: <PrivacyPage /> },
  { path: "/terms", element: <TermsPage /> },
];

/** The page's HTML for #root, or null when the route isn't prerendered. */
export function renderPage(path: string): string | null {
  if (!matchRoutes(ROUTES, path)) return null;
  const store = configureStore({
    reducer: { i18n: i18nSlice.reducer, dateFormat: dateFormatSlice.reducer },
    preloadedState: { i18n: { locale: DEFAULT_LOCALE }, dateFormat: initialDateFormatState },
  });
  // Same wrapper classes as <AppContent>, so the content doesn't jump
  // sideways when the app replaces it.
  return renderToString(
    <Provider store={store}>
      <I18nProvider>
        <MemoryRouter initialEntries={[path]}>
          <div className="min-h-screen flex flex-col bg-background overflow-x-clip">
            <main
              id="main-content"
              className="container mx-auto px-4 py-6 max-w-6xl flex-1 w-full outline-none"
            >
              <Routes>
                {ROUTES.map(({ path, element }) => (
                  <Route key={path} path={path} element={element} />
                ))}
              </Routes>
            </main>
          </div>
        </MemoryRouter>
      </I18nProvider>
    </Provider>,
  );
}
