/* eslint-disable react-refresh/only-export-components */
import { lazy, Suspense, type ComponentType, type ReactNode } from "react";
import { createBrowserRouter, Navigate, useLocation, useParams, type RouteObject } from "react-router-dom";
import { Skeleton } from "@/components/ui/skeleton";

const AppShell = lazy(() => import("@/features/shell"));
const SetupPage = lazy(() => import("@/features/setup"));
const ProjectsPage = lazy(() => import("@/features/studio/ProjectsPage"));
const ActionInboxPage = lazy(() => import("@/features/studio/ActionInboxPage"));
const DataOrganizerPage = lazy(() => import("@/features/studio/DataOrganizerPage"));
const FilesCommentsPage = lazy(() => import("@/features/studio/FilesCommentsPage"));
const PipelineGatesPage = lazy(() => import("@/features/studio/PipelineGatesPage"));
const LiteraturePage = lazy(() => import("@/features/studio/LiteraturePage"));
const ProjectMemoryPage = lazy(() => import("@/features/studio/ProjectMemoryPage"));
const SubmissionPage = lazy(() => import("@/features/studio/SubmissionPage"));
const HubPage = lazy(() => import("@/features/studio/HubPage"));
const DashboardPage = lazy(() => import("@/features/dashboard"));
const ServersPage = lazy(() => import("@/features/servers"));
const ClientsPage = lazy(() => import("@/features/clients"));
const SnippetsPage = lazy(() => import("@/components/snippets"));
const LogsPage = lazy(() => import("@/features/logs"));
const SettingsPage = lazy(() => import("@/features/settings"));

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
  },
  {
    path: "/",
    element: withSuspense(AppShell),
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
  {
    path: "*",
    element: <Navigate to="/" replace />,
  },
];

export const router = createBrowserRouter(routes);
