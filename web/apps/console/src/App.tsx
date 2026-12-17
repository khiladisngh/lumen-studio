import { MaterialProvider, ToastProvider } from "@lumen/design-system";
import { useEffect } from "react";

import { DesignSystemGallery } from "./pages/DesignSystemGallery";

export function App() {
  useEffect(() => {
    if (typeof window !== "undefined" && window.location.pathname === "/") {
      window.history.replaceState(null, "", "/design-system");
    }
  }, []);

  return (
    <MaterialProvider defaultPreset="obsidian">
      <ToastProvider timeout={5000}>
        <DesignSystemGallery />
      </ToastProvider>
    </MaterialProvider>
  );
}
