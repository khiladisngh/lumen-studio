import { MaterialProvider, ToastProvider } from "@lumen/design-system";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import { BrowserRouter, Navigate, Route, Routes } from "react-router-dom";

import { AuthProvider } from "./api/auth";
import {
  PublishPage,
} from "./pages/ConsolePages";
import { DailiesPage } from "./pages/DailiesPage";
import { DesignSystemGallery } from "./pages/DesignSystemGallery";
import { FarmPage } from "./pages/FarmPage";
import { HomePage } from "./pages/HomePage";
import { StudiosPage } from "./pages/StudiosPage";
import { AppShell } from "./shell/AppShell";

export function createConsoleQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        retry: 1,
        refetchOnWindowFocus: false,
      },
    },
  });
}

export interface AppProps {
  queryClient?: QueryClient;
}

export function App({ queryClient: injectedClient }: AppProps = {}) {
  const [defaultClient] = useState<QueryClient>(() => createConsoleQueryClient());
  const client = injectedClient ?? defaultClient;

  return (
    <QueryClientProvider client={client}>
      <MaterialProvider defaultPreset="obsidian">
        <ToastProvider timeout={5000}>
          <AuthProvider>
            <BrowserRouter>
              <Routes>
                <Route element={<AppShell />}>
                  <Route index element={<HomePage />} />
                  <Route path="/dailies" element={<DailiesPage />} />
                  <Route path="/studios" element={<StudiosPage />} />
                  <Route path="/farm" element={<FarmPage />} />
                  <Route path="/publish" element={<PublishPage />} />
                  <Route path="/design-system" element={<DesignSystemGallery />} />
                  <Route path="*" element={<Navigate to="/" replace />} />
                </Route>
              </Routes>
            </BrowserRouter>
          </AuthProvider>
        </ToastProvider>
      </MaterialProvider>
    </QueryClientProvider>
  );
}
