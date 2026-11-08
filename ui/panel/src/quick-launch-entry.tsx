import { StrictMode } from "react"
import { createRoot } from "react-dom/client"

import "./index.css"
import { QuickLaunch } from "./components/quick-launch"
import { ThemeProvider } from "./components/theme-provider"

document.documentElement.classList.add("dark")
createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ThemeProvider>
      <QuickLaunch />
    </ThemeProvider>
  </StrictMode>
)
