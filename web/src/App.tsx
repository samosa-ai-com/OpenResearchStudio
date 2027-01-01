import {
  MutationCache,
  QueryCache,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { RouterProvider } from "react-router-dom";
import { AskViewport } from "@/components/ui/ask";
import { AppErrorBoundary } from "@/components/ui/RouteErrorBoundary";
import { ToastViewport } from "@/components/ui/toast";
import { isNetworkError } from "@/lib/errorFormatting";
import { notifyErrorToast } from "@/lib/globalErrorHandlers";
import { router } from "@/router";

const queryClient = new QueryClient({
  queryCache: new QueryCache({
    onError: (error, query) => {
      // Avoid double-toasting initial load failures already rendered inline;
      // surface background refetch failures and offline network drops cleanly.
      if (query.state.data !== undefined || isNetworkError(error)) {
        notifyErrorToast(error);
      }
    },
  }),
  mutationCache: new MutationCache({
    onError: (error, _variables, _context, mutation) => {
      if (!mutation.options.onError) {
        notifyErrorToast(error);
      }
    },
  }),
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
