import { createBrowserRouter, Navigate } from "react-router";

import RootLayout, { NotFoundComponent, RootErrorBoundary } from "./routes/__root";
import LandingPage from "./routes/index";
import DesktopLayout from "./routes/desktop";
import DesktopDashboard from "./routes/desktop.index";
import DesktopCharts from "./routes/desktop.charts";
import TerminalPage from "./routes/desktop.terminal";
import FnoIndiaPage from "./routes/desktop.fno-india";
import FnoUsaPage from "./routes/desktop.fno-usa";
import OptionChainPage from "./routes/desktop.option-chain";
import EtfsPage from "./routes/desktop.etfs";
import EtfDetailPage, { RedirectToEtfDetailFromRoot } from "./routes/desktop.etfs.$isin";
import IPOTracker from "./routes/desktop.ipos";
import SectorPage from "./routes/desktop.sector.$name";
import AdminPanel from "./routes/desktop.admin";

export const router = createBrowserRouter([
  {
    path: "/",
    element: <RootLayout />,
    errorElement: <RootErrorBoundary />,
    children: [
      {
        index: true,
        element: <LandingPage />,
      },
      {
        path: "etfs",
        element: <Navigate to="/desktop/etfs" replace />,
      },
      {
        path: "etfs/:isin",
        element: <RedirectToEtfDetailFromRoot />,
      },
      {
        path: "desktop",
        element: <DesktopLayout />,
        children: [
          {
            index: true,
            element: <DesktopDashboard />,
          },
          {
            path: "charts",
            element: <DesktopCharts />,
          },
          {
            path: "terminal",
            element: <TerminalPage />,
          },
          {
            path: "fno-india",
            element: <FnoIndiaPage />,
          },
          {
            path: "fno-usa",
            element: <FnoUsaPage />,
          },
          {
            path: "option-chain",
            element: <OptionChainPage />,
          },
          {
            path: "etfs",
            element: <EtfsPage />,
          },
          {
            path: "etfs/:isin",
            element: <EtfDetailPage />,
          },
          {
            path: "funds",
            element: <Navigate to="/desktop/etfs" replace />,
          },
          {
            path: "fund/:code",
            element: <NotFoundComponent />,
          },
          {
            path: "ipos",
            element: <IPOTracker />,
          },
          {
            path: "sector/:name",
            element: <SectorPage />,
          },
          {
            path: "admin",
            element: <AdminPanel />,
          },
          {
            path: "*",
            element: <NotFoundComponent />,
          },
        ],
      },
      {
        path: "*",
        element: <NotFoundComponent />,
      },
    ],
  },
]);
