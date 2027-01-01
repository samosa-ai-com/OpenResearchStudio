import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "react-router-dom";
import { AskViewport } from "@/components/ui/ask";
import { AppErrorBoundary } from "@/components/ui/RouteErrorBoundary";
import { ToastViewport } from "@/components/ui/toast";
import { router } from "@/router";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 10_000,
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});

export function App() {
  return (
    <QueryClientProvider client={queryClient}>
      <AppErrorBoundary>
        <RouterProvider router={router} />
      </AppErrorBoundary>
      <ToastViewport />
      <AskViewport />
    </QueryClientProvider>
  );
}

export default App;
