import { createBrowserRouter } from "react-router";

import RootLayout, { NotFoundComponent, RootErrorBoundary } from "./routes/__root";
import LandingPage from "./routes/index";
import DesktopLayout from "./routes/desktop";
import DesktopDashboard from "./routes/desktop.index";
import DesktopCharts from "./routes/desktop.charts";
import TerminalPage from "./routes/desktop.terminal";
import FnoIndiaPage from "./routes/desktop.fno-india";
import FnoUsaPage from "./routes/desktop.fno-usa";
import OptionChainPage from "./routes/desktop.option-chain";
import FundsPage from "./routes/desktop.funds";
import FundDetail from "./routes/desktop.fund.$code";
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
            path: "funds",
            element: <FundsPage />,
          },
          {
            path: "fund/:code",
            element: <FundDetail />,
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
