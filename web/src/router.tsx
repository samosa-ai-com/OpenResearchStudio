/* eslint-disable react-refresh/only-export-components */
import { Suspense, type ComponentType, type ReactNode } from "react";
import { createBrowserRouter, Navigate, useLocation, useParams, type RouteObject } from "react-router-dom";
import { RouteErrorBoundary } from "@/components/ui/RouteErrorBoundary";
import { Skeleton } from "@/components/ui/skeleton";
import { lazyWithRetry } from "@/lib/chunkRecovery";

const AppShell = lazyWithRetry(() => import("@/features/shell"));
const SetupPage = lazyWithRetry(() => import("@/features/setup"));
const ProjectsPage = lazyWithRetry(() => import("@/features/studio/ProjectsPage"));
const ActionInboxPage = lazyWithRetry(() => import("@/features/studio/ActionInboxPage"));
const DataOrganizerPage = lazyWithRetry(() => import("@/features/studio/DataOrganizerPage"));
const FilesCommentsPage = lazyWithRetry(() => import("@/features/studio/FilesCommentsPage"));
const PipelineGatesPage = lazyWithRetry(() => import("@/features/studio/PipelineGatesPage"));
const LiteraturePage = lazyWithRetry(() => import("@/features/studio/LiteraturePage"));
const ProjectMemoryPage = lazyWithRetry(() => import("@/features/studio/ProjectMemoryPage"));
const SubmissionPage = lazyWithRetry(() => import("@/features/studio/SubmissionPage"));
const HubPage = lazyWithRetry(() => import("@/features/studio/HubPage"));
const DashboardPage = lazyWithRetry(() => import("@/features/dashboard"));
const ServersPage = lazyWithRetry(() => import("@/features/servers"));
const ClientsPage = lazyWithRetry(() => import("@/features/clients"));
const SnippetsPage = lazyWithRetry(() => import("@/components/snippets"));
const LogsPage = lazyWithRetry(() => import("@/features/logs"));
const SettingsPage = lazyWithRetry(() => import("@/features/settings"));

function RouteFallback() {
  return (
    <div className="space-y-4 p-6">
      <Skeleton className="h-7 w-48" />
      <Skeleton className="h-32 w-full" />
    </div>
  );
}

function withSuspense(Component: ComponentType): ReactNode {
  return (
    <Suspense fallback={<RouteFallback />}>
      <Component />
    </Suspense>
  );
}

function ProjectRedirect() {
  const { slug } = useParams<{ slug: string }>();
  return <Navigate to={`/projects/${encodeURIComponent(slug ?? "")}/pipeline`} replace />;
}

function ServersTabRedirect({ tab }: { tab: "playground" | "import" }) {
  const { search, hash } = useLocation();
  const next = new URLSearchParams(search);
  next.set("tab", tab);
  return <Navigate to={`/servers?${next.toString()}${hash}`} replace />;
}

export const routes: RouteObject[] = [
  {
    path: "/setup",
    element: withSuspense(SetupPage),
    errorElement: <RouteErrorBoundary />,
  },
  {
    path: "/",
    element: withSuspense(AppShell),
    errorElement: <RouteErrorBoundary />,
    children: [
      {
        errorElement: <RouteErrorBoundary compact />,
        children: [
          { index: true, element: withSuspense(ProjectsPage) },
          { path: "inbox", element: withSuspense(ActionInboxPage) },
          { path: "data", element: withSuspense(DataOrganizerPage) },
          { path: "projects/:slug", element: <ProjectRedirect /> },
          { path: "projects/:slug/data", element: withSuspense(DataOrganizerPage) },
          { path: "projects/:slug/files", element: withSuspense(FilesCommentsPage) },
          { path: "projects/:slug/pipeline", element: withSuspense(PipelineGatesPage) },
          { path: "projects/:slug/literature", element: withSuspense(LiteraturePage) },
          { path: "projects/:slug/memory", element: withSuspense(ProjectMemoryPage) },
          { path: "projects/:slug/submission", element: withSuspense(SubmissionPage) },
          { path: "hub", element: withSuspense(HubPage) },
          { path: "gateway", element: withSuspense(DashboardPage) },
          { path: "servers", element: withSuspense(ServersPage) },
          { path: "import", element: <ServersTabRedirect tab="import" /> },
          { path: "tools", element: <ServersTabRedirect tab="playground" /> },
          { path: "clients", element: withSuspense(ClientsPage) },
          { path: "snippets", element: withSuspense(SnippetsPage) },
          { path: "logs", element: withSuspense(LogsPage) },
          { path: "settings", element: withSuspense(SettingsPage) },
        ],
      },
    ],
  },
  {
    path: "*",
    element: <Navigate to="/" replace />,
    errorElement: <RouteErrorBoundary />,
  },
];

export const router = createBrowserRouter(routes);
