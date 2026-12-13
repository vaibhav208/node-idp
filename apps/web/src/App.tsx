import { Route, Routes } from 'react-router';

import { AuthProvider, RequireAuth, RequireRole } from './auth/AuthContext.tsx';
import { Shell } from './layout/Shell.tsx';
import { AppPage } from './pages/AppPage.tsx';
import { AppsPage } from './pages/AppsPage.tsx';
import { DashboardPage } from './pages/DashboardPage.tsx';
import { LoginPage } from './pages/LoginPage.tsx';
import { NewAppPage } from './pages/NewAppPage.tsx';
import { NotFoundPage } from './pages/NotFoundPage.tsx';
import { ServersPage } from './pages/ServersPage.tsx';
import { UsersPage } from './pages/UsersPage.tsx';

export function App() {
  return (
    <AuthProvider>
      <Routes>
        <Route path="login" element={<LoginPage />} />
        <Route element={<RequireAuth />}>
          <Route element={<Shell />}>
            <Route index element={<DashboardPage />} />
            <Route path="apps" element={<AppsPage />} />
            <Route
              path="apps/new"
              element={
                <RequireRole role="developer">
                  <NewAppPage />
                </RequireRole>
              }
            />
            <Route path="apps/:name" element={<AppPage />} />
            <Route path="servers" element={<ServersPage />} />
            <Route
              path="users"
              element={
                <RequireRole role="admin">
                  <UsersPage />
                </RequireRole>
              }
            />
            <Route path="*" element={<NotFoundPage />} />
          </Route>
        </Route>
      </Routes>
    </AuthProvider>
  );
}
