import { StrictMode } from "react"
import { CSPProvider } from "@base-ui/react/csp-provider"
import { QueryClientProvider } from "@tanstack/react-query"
import { RouterProvider } from "@tanstack/react-router"
import { createRoot } from "react-dom/client"
import { router } from "@/app/router"
import { client } from "@/data/operations"
import { start } from "@/data/session"
import "./index.css"

const page = document.getElementById("root")

if (page) {
  createRoot(page).render(
    <StrictMode>
      <CSPProvider disableStyleElements>
        <QueryClientProvider client={client}>
          <RouterProvider router={router} />
        </QueryClientProvider>
      </CSPProvider>
    </StrictMode>,
  )
  start()
}
