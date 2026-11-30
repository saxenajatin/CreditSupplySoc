import { useEffect, type ReactNode } from 'react';
import { Navigate, Route, Routes, useLocation } from 'react-router-dom';
import { useTranslation } from 'react-i18next';
import { useAuth } from './stores/auth';
import { useSetupStatus } from './lib/hooks';
import { storedLanguage } from './lib/i18n';
import { Spinner, Toaster } from './components/ui';
import { AppShell } from './layout/AppShell';
import { LoginPage } from './pages/auth/LoginPage';
import { ChangePasswordPage } from './pages/auth/ChangePasswordPage';
import { ProfilePage } from './pages/auth/ProfilePage';
import { SetupPage } from './pages/society/SetupPage';
import { DashboardPage } from './pages/DashboardPage';
import { SocietyProfilePage } from './pages/society/SocietyProfilePage';
import { LanguageSettingsPage } from './pages/society/LanguageSettingsPage';
import { BranchesPage } from './pages/society/BranchesPage';
import { FinancialYearsPage } from './pages/society/FinancialYearsPage';
import { PoliciesPage } from './pages/society/PoliciesPage';
import { NumberSeriesPage } from './pages/society/NumberSeriesPage';
import { HolidaysPage } from './pages/society/HolidaysPage';
import { UsersPage } from './pages/users/UsersPage';
import { RolesPage } from './pages/users/RolesPage';
import { LoginHistoryPage, ActivityLogPage } from './pages/users/AuditPages';
import { ApprovalsPage } from './pages/approvals/ApprovalsPage';
import { ApprovalDetailPage } from './pages/approvals/ApprovalDetailPage';
import { AccountsPage } from './pages/accounting/AccountsPage';
import { MappingsPage } from './pages/accounting/MappingsPage';
import { BankAccountsPage } from './pages/accounting/BankAccountsPage';
import { VouchersPage, VoucherDetailPage } from './pages/accounting/VouchersPage';
import { MembersPage } from './pages/members/MembersPage';
import { MemberRegisterPage } from './pages/members/MemberRegisterPage';
import { MemberDetailPage } from './pages/members/MemberDetailPage';
import { ExpiringDocumentsPage } from './pages/members/ExpiringDocumentsPage';

function Guard({ permission, children }: { permission?: string; children: ReactNode }) {
  const can = useAuth((s) => s.can);
  if (permission && !can(permission)) return <Navigate to="/" replace />;
  return <>{children}</>;
}

export function App() {
  const { status, me, restore } = useAuth();
  const { i18n } = useTranslation();
  const setup = useSetupStatus();
  const location = useLocation();

  useEffect(() => {
    void restore();
  }, [restore]);

  // First visit on this device: use the society's default language (user choice always wins).
  useEffect(() => {
    const d = setup.data?.society?.defaultLanguage;
    if (d && !storedLanguage() && i18n.language !== d) void i18n.changeLanguage(d);
  }, [setup.data, i18n]);

  // Signed-in users get their saved profile language on a device without a local choice.
  useEffect(() => {
    const pref = me?.user.preferredLanguage;
    if (pref && !storedLanguage() && i18n.language !== pref) void i18n.changeLanguage(pref);
  }, [me, i18n]);

  if (status === 'loading' || setup.isLoading) return <Spinner />;

  if (status !== 'authenticated') {
    return (
      <>
        <Routes>
          <Route path="/login" element={<LoginPage />} />
          <Route path="*" element={<Navigate to="/login" replace state={{ from: location.pathname }} />} />
        </Routes>
        <Toaster />
      </>
    );
  }
  if (me?.user.mustChangePassword) {
    return (
      <>
        <ChangePasswordPage forced />
        <Toaster />
      </>
    );
  }
  if (setup.data && !setup.data.configured) {
    return (
      <>
        <SetupPage />
        <Toaster />
      </>
    );
  }

  return (
    <>
      <Routes>
        <Route element={<AppShell />}>
          <Route index element={<Guard permission="dashboard.view"><DashboardPage /></Guard>} />
          <Route path="profile" element={<ProfilePage />} />
          <Route path="members" element={<Guard permission="members.view"><MembersPage /></Guard>} />
          <Route path="members/new" element={<Guard permission="members.create"><MemberRegisterPage /></Guard>} />
          <Route path="members/expiring" element={<Guard permission="members.view"><ExpiringDocumentsPage /></Guard>} />
          <Route path="members/:id" element={<Guard permission="members.view"><MemberDetailPage /></Guard>} />
          <Route path="approvals" element={<Guard permission="approvals.view"><ApprovalsPage /></Guard>} />
          <Route path="approvals/:id" element={<Guard permission="approvals.view"><ApprovalDetailPage /></Guard>} />
          <Route path="accounting/accounts" element={<Guard permission="accounting.coa.view"><AccountsPage /></Guard>} />
          <Route path="accounting/mappings" element={<Guard permission="accounting.coa.view"><MappingsPage /></Guard>} />
          <Route path="accounting/bank-accounts" element={<Guard permission="members.view"><BankAccountsPage /></Guard>} />
          <Route path="accounting/vouchers" element={<Guard permission="accounting.vouchers.view"><VouchersPage /></Guard>} />
          <Route path="accounting/vouchers/:id" element={<Guard permission="accounting.vouchers.view"><VoucherDetailPage /></Guard>} />
          <Route path="admin/society" element={<Guard permission="society.view"><SocietyProfilePage /></Guard>} />
          <Route path="admin/languages" element={<Guard permission="society.view"><LanguageSettingsPage /></Guard>} />
          <Route path="admin/branches" element={<Guard permission="branches.view"><BranchesPage /></Guard>} />
          <Route path="admin/financial-years" element={<Guard permission="financialYears.view"><FinancialYearsPage /></Guard>} />
          <Route path="admin/policies" element={<Guard permission="settings.view"><PoliciesPage /></Guard>} />
          <Route path="admin/number-series" element={<Guard permission="settings.view"><NumberSeriesPage /></Guard>} />
          <Route path="admin/holidays" element={<Guard permission="settings.view"><HolidaysPage /></Guard>} />
          <Route path="admin/users" element={<Guard permission="users.view"><UsersPage /></Guard>} />
          <Route path="admin/roles" element={<Guard permission="roles.view"><RolesPage /></Guard>} />
          <Route path="admin/login-history" element={<Guard permission="audit.view"><LoginHistoryPage /></Guard>} />
          <Route path="admin/activity" element={<Guard permission="audit.view"><ActivityLogPage /></Guard>} />
          <Route path="login" element={<Navigate to="/" replace />} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
      <Toaster />
    </>
  );
}
